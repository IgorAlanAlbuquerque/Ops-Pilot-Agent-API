import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { OpsStore } from "./models/ops-store.ts";
import { InMemoryOpsStore } from "./models/in-memory-ops-store.ts";
import { primarySeed } from "./services/seed-data.ts";
import { createPlanAndExecuteStrategy } from "./agents/plan-and-execute.ts";
import { createReactStrategy } from "./agents/react.ts";
import { withReflection } from "./agents/reflection.ts";
import type {
  ReasoningInput,
  ReasoningResult,
  ReasoningStrategy,
} from "./agents/types.ts";
import { z } from "zod";

const defaultStrategyNames = ["react", "plan-and-execute"] as const;
const strategyNames = [
  "react",
  "plan-and-execute",
  "reflect:react",
  "reflect:plan-and-execute",
] as const;
const arenaOptionsSchema = z.object({
  input: z.string().trim().min(1),
  strategies: z
    .array(z.enum(strategyNames))
    .min(1)
    .default([...defaultStrategyNames]),
  maxIterations: z.number().int().positive().default(10),
});

export type ArenaStrategyName = (typeof strategyNames)[number];
export type ArenaOptions = z.infer<typeof arenaOptionsSchema>;
export type ArenaStrategyFactory = (
  name: ArenaStrategyName,
  store: OpsStore,
) => ReasoningStrategy;

export interface ArenaRunResult {
  strategy: string;
  result: ReasoningResult;
}

function formatTraceEvent(
  event: ReasoningResult["trace"][number],
  index: number,
): string {
  const prefix = `${index}.`;
  switch (event.type) {
    case "thought":
      return `${prefix} [Pensamento] ${event.content}`;
    case "action": {
      const args = JSON.stringify(event.args, null, 2).split("\n");
      return [
        `${prefix} [Ação] Ferramenta: ${event.tool}`,
        `   Argumentos: ${args[0] ?? "{}"}`,
        ...args.slice(1).map((line) => `   ${line}`),
      ].join("\n");
    }
    case "observation":
      return `${prefix} [Observação] ${event.content}`;
    case "handoff":
      return `${prefix} [Transferência] ${event.from} -> ${event.to}: ${event.brief}`;
    case "plan":
      return [
        `${prefix} [Plano]`,
        ...(event.steps.length > 0
          ? event.steps.map((step, stepIndex) => `   ${stepIndex + 1}. ${step}`)
          : ["   Sem etapas."]),
      ].join("\n");
    case "critique":
      return event.source === "replanner"
        ? [
            `${prefix} [Crítica]`,
            "   Fonte: replanejador",
            `   Decisão: ${event.decision}`,
            `   Conteúdo: ${event.content}`,
            "   Etapas restantes:",
            ...(event.remainingSteps.length > 0
              ? event.remainingSteps.map((step) => `   - ${step}`)
              : ["   Nenhuma"]),
          ].join("\n")
        : [
            `${prefix} [Crítica]`,
            "   Fonte: reflexão",
            `   Aprovada: ${event.approved ? "Sim" : "Não"}`,
            `   Reflexão: ${event.reflection}`,
            `   Conteúdo: ${event.content}`,
            `   Feedback: ${event.feedback}`,
          ].join("\n");
    case "answer":
      return event.approved === undefined
        ? `${prefix} [Resposta] ${event.content}`
        : `${prefix} [Resposta] ${event.content}\n   Aprovada: ${event.approved ? "Sim" : "Não"}`;
  }
}

export function formatArenaReport(results: readonly ArenaRunResult[]): string {
  const blocks = results.map(({ strategy, result }) =>
    [
      `=== Estratégia: ${strategy} ===`,
      "",
      "Resposta",
      result.answer,
      "",
      "Métricas",
      `- Chamadas de LLM: ${result.metrics.llmCalls}`,
      `- Latência: ${result.metrics.latencyMs} ms`,
      "",
      "Trace",
      result.trace.length > 0
        ? result.trace.map(formatTraceEvent).join("\n")
        : "Nenhum evento de trace registrado.",
    ].join("\n"),
  );
  return ["Resultados da Arena", ...blocks].join("\n\n");
}

function validationError(error: z.ZodError): Error {
  const details = error.issues
    .map((issue) => `${issue.path.join(".") || "arguments"}: ${issue.message}`)
    .join("; ");
  return new Error(`Invalid arena options: ${details}`);
}

export function parseArenaArgs(args: string[]): ArenaOptions {
  const values = new Map<string, string>();
  const recognized = new Set(["--input", "--strategies", "--max-iterations"]);

  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    const equalsIndex = token.indexOf("=");
    const flag = equalsIndex < 0 ? token : token.slice(0, equalsIndex);
    if (!recognized.has(flag)) {
      throw new Error(`Unknown arena option: ${flag}.`);
    }
    if (values.has(flag)) {
      throw new Error(`Arena option ${flag} may only be provided once.`);
    }

    const inlineValue = equalsIndex < 0 ? undefined : token.slice(equalsIndex + 1);
    const value = inlineValue ?? args[index + 1];
    if (!value || (inlineValue === undefined && value.startsWith("--"))) {
      throw new Error(`Arena option ${flag} requires a value.`);
    }
    if (inlineValue === undefined) {
      index += 1;
    }
    values.set(flag, value);
  }

  const rawStrategies = values.get("--strategies");
  let strategies: string[] | undefined;
  if (rawStrategies !== undefined) {
    strategies = rawStrategies.split(",").map((strategy) => strategy.trim());
  }

  try {
    return arenaOptionsSchema.parse({
      input: values.get("--input"),
      strategies,
      maxIterations:
        values.has("--max-iterations")
          ? Number(values.get("--max-iterations"))
          : undefined,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw validationError(error);
    }
    throw error;
  }
}

function defaultStrategyFactory(
  name: ArenaStrategyName,
  store: OpsStore,
): ReasoningStrategy {
  switch (name) {
    case "react":
      return createReactStrategy({ store });
    case "plan-and-execute":
      return createPlanAndExecuteStrategy({ store });
    case "reflect:react":
      return withReflection(createReactStrategy({ store }));
    case "reflect:plan-and-execute":
      return withReflection(createPlanAndExecuteStrategy({ store }));
  }
}

export async function runArena(
  options: ArenaOptions,
  strategyFactory: ArenaStrategyFactory = defaultStrategyFactory,
): Promise<ArenaRunResult[]> {
  const validatedOptions = arenaOptionsSchema.parse(options);
  const results: ArenaRunResult[] = [];

  for (const name of validatedOptions.strategies) {
    const store = new InMemoryOpsStore(primarySeed);
    const strategy = strategyFactory(name, store);
    const input: ReasoningInput = {
      input: validatedOptions.input,
      maxIterations: validatedOptions.maxIterations,
    };
    results.push({
      strategy: strategy.name,
      result: await strategy.run(input),
    });
  }

  return results;
}

async function main(): Promise<void> {
  const options = parseArenaArgs(process.argv.slice(2));
  const results = await runArena(options);
  console.log(formatArenaReport(results));
}

function isMainModule(): boolean {
  const entryPoint = process.argv[1];
  return (
    entryPoint !== undefined &&
    import.meta.url === pathToFileURL(resolve(entryPoint)).href
  );
}

if (isMainModule()) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
