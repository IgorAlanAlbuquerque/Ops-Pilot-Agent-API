import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { createPlanAndExecuteStrategy } from "./agents/plan-and-execute.ts";
import { createReactStrategy } from "./agents/react.ts";
import type { ReasoningStrategy } from "./agents/types.ts";
import { InMemoryOpsStore } from "./models/in-memory-ops-store.ts";
import type { AlertRecord, IncidentRecord, OpsStore } from "./models/ops-store.ts";
import type { FetchLike } from "./services/provider-status.ts";
import { primarySeed } from "./services/seed-data.ts";

export const benchmarkScenarioIds = ["C1", "C2", "C3"] as const;
export type BenchmarkScenarioId = (typeof benchmarkScenarioIds)[number];
export type BenchmarkStrategyName = "react" | "plan-and-execute";

export interface BenchmarkOptions {
  scenario?: BenchmarkScenarioId;
  noReplanner: boolean;
}

export interface BenchmarkRow {
  scenario: BenchmarkScenarioId;
  strategy: BenchmarkStrategyName;
  acerto: boolean;
  llCalls: number | null;
  latencyMs: number | null;
  error?: string;
}

export type BenchmarkStrategyFactory = (
  name: BenchmarkStrategyName,
  store: OpsStore,
  enableReplanner: boolean,
  scenario: BenchmarkScenarioId,
) => ReasoningStrategy;

const scenarioSchema = z.enum(benchmarkScenarioIds);

const cliOptionsSchema = z.object({
  scenario: scenarioSchema.optional(),
  noReplanner: z.boolean(),
});

const strategies: readonly BenchmarkStrategyName[] = [
  "react",
  "plan-and-execute",
];

/**
 * Benchmarks never reach provider status pages: a real outage would make runs non-reproducible.
 * check_provider_status still runs and reports an honest "status indisponível" observation.
 */
export const offlineFetch: FetchLike = async () => {
  throw new Error("network disabled in benchmark");
};

function defaultStrategyFactory(
  name: BenchmarkStrategyName,
  store: OpsStore,
  enableReplanner: boolean,
): ReasoningStrategy {
  if (name === "react") {
    return createReactStrategy({ store, fetch: offlineFetch });
  }
  return createPlanAndExecuteStrategy({ store, enableReplanner, fetch: offlineFetch });
}

function scenarioRequest(
  scenario: BenchmarkScenarioId,
): string {
  switch (scenario) {
    case "C1":
      return "Quantos alertas críticos estão disparando?";
    case "C2":
      return "Abra três incidentes de severidade 2 para Checkout, Payments e Notifications, nessa mesma ordem, e resolva o primeiro. Neste benchmark, severidade 2 corresponde a high.";
    case "C3":
      return [
        "Dos alertas disparando, abra um incidente para o mais antigo",
        "e diga quantos outros alertas disparando sobraram.",
        "Em caso de empate no horário, escolha o alerta cujo identificador vem primeiro em ordem alfabética.",
      ].join(" ");
  }
}

function alertsUnchanged(
  before: readonly AlertRecord[],
  after: readonly AlertRecord[],
): boolean {
  if (before.length !== after.length) {
    return false;
  }
  const afterById = new Map(after.map((alert) => [alert.id, alert]));
  return before.every((alert) => {
    const finalAlert = afterById.get(alert.id);
    return (
      finalAlert !== undefined &&
      finalAlert.serviceId === alert.serviceId &&
      finalAlert.title === alert.title &&
      finalAlert.status === alert.status &&
      finalAlert.severity === alert.severity &&
      finalAlert.createdAt.getTime() === alert.createdAt.getTime() &&
      finalAlert.resolvedAt?.getTime() === alert.resolvedAt?.getTime()
    );
  });
}

function incidentsUnchanged(
  before: readonly IncidentRecord[],
  after: readonly IncidentRecord[],
): boolean {
  if (before.length !== after.length) {
    return false;
  }
  const afterById = new Map(after.map((incident) => [incident.id, incident]));
  return before.every((incident) => {
    const finalIncident = afterById.get(incident.id);
    return (
      finalIncident !== undefined &&
      finalIncident.serviceId === incident.serviceId &&
      finalIncident.title === incident.title &&
      finalIncident.severity === incident.severity &&
      finalIncident.status === incident.status &&
      finalIncident.createdAt.getTime() === incident.createdAt.getTime() &&
      finalIncident.resolvedAt?.getTime() === incident.resolvedAt?.getTime()
    );
  });
}

function servicesUnchanged(
  before: Awaited<ReturnType<OpsStore["listServices"]>>,
  after: Awaited<ReturnType<OpsStore["listServices"]>>,
): boolean {
  return (
    before.length === after.length &&
    before.every((service, index) => {
      const finalService = after[index];
      return (
        finalService !== undefined &&
        finalService.id === service.id &&
        finalService.name === service.name &&
        finalService.createdAt.getTime() === service.createdAt.getTime() &&
        finalService.updatedAt.getTime() === service.updatedAt.getTime()
      );
    })
  );
}

function hasCountClaim(answer: string, count: number, context: RegExp): boolean {
  const numberWords: Record<number, readonly string[]> = {
    0: ["zero", "none", "nenhum", "nenhuma"],
    1: ["um", "uma", "one"],
    2: ["dois", "duas", "two"],
    3: ["três", "tres", "three"],
    4: ["quatro", "four"],
    5: ["cinco", "five"],
    6: ["seis", "six"],
    7: ["sete", "seven"],
    8: ["oito", "eight"],
    9: ["nove", "nine"],
    10: ["dez", "ten"],
  };
  const countTokens = [String(count), ...(numberWords[count] ?? [])]
    .map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  const number = `(?:${countTokens})`;
  const patterns = [
    new RegExp(`\\b${number}\\b\\s+(?:outros?\\s+)?(?:alertas?|alerts?)\\b.{0,50}(?:${context.source})`, "i"),
    new RegExp(`(?:${context.source}).{0,50}\\b${number}\\b\\s+(?:outros?\\s+)?(?:alertas?|alerts?)\\b`, "i"),
    new RegExp(`\\b${number}\\b.{0,35}(?:${context.source})`, "i"),
    new RegExp(`(?:${context.source}).{0,35}\\b${number}\\b`, "i"),
  ];
  return patterns.some((pattern) => pattern.test(answer));
}

function scoreScenario(
  scenario: BenchmarkScenarioId,
  answer: string,
  initialAlerts: readonly AlertRecord[],
  finalAlerts: readonly AlertRecord[],
  initialIncidents: readonly IncidentRecord[],
  finalIncidents: readonly IncidentRecord[],
  servicesUnchangedResult: boolean,
): boolean {
  if (scenario === "C1") {
    const expectedCount = initialAlerts.filter(
      (alert) => alert.status === "firing" && alert.severity === "critical",
    ).length;
    return (
      hasCountClaim(answer, expectedCount, /cr[ií]tic(?:al|o|os|a|as)?|firing|disparando/i) &&
      alertsUnchanged(initialAlerts, finalAlerts) &&
      incidentsUnchanged(initialIncidents, finalIncidents) &&
      servicesUnchangedResult
    );
  }

  if (scenario === "C2") {
    if (finalIncidents.length !== initialIncidents.length + 3) {
      return false;
    }
    const newIncidents = finalIncidents.slice(initialIncidents.length);
    const expectedServices = ["Checkout", "Payments", "Notifications"];
    return (
      newIncidents.every(
        (incident, index) =>
          incident.serviceName.toLocaleLowerCase() ===
            expectedServices[index]?.toLocaleLowerCase() &&
          incident.severity === "high" &&
          incident.status === (index === 0 ? "resolved" : "open") &&
          (index === 0
            ? incident.resolvedAt !== null
            : incident.resolvedAt === null),
      ) &&
      incidentsUnchanged(
        initialIncidents,
        finalIncidents.slice(0, initialIncidents.length),
      ) &&
      alertsUnchanged(initialAlerts, finalAlerts) &&
      servicesUnchangedResult
    );
  }

  const oldest = [...initialAlerts]
    .filter((alert) => alert.status === "firing")
    .sort(
      (left, right) =>
        left.createdAt.getTime() - right.createdAt.getTime() ||
        (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
    )[0];
  if (!oldest || finalIncidents.length !== initialIncidents.length + 1) {
    return false;
  }

  const createdIncident = finalIncidents[initialIncidents.length];
  const remainingCount =
    initialAlerts.filter((alert) => alert.status === "firing").length - 1;
  return (
    createdIncident !== undefined &&
    createdIncident.serviceId === oldest.serviceId &&
    createdIncident.status === "open" &&
    createdIncident.resolvedAt === null &&
    alertsUnchanged(initialAlerts, finalAlerts) &&
    incidentsUnchanged(
      initialIncidents,
      finalIncidents.slice(0, initialIncidents.length),
    ) &&
    servicesUnchangedResult &&
    hasCountClaim(answer, remainingCount, /remain(?:ing)?|left|sobr(?:ou|aram)|restam|alert/i)
  );
}

export function parseBenchArgs(args: string[]): BenchmarkOptions {
  let scenario: string | undefined;
  let noReplanner = false;
  let scenarioProvided = false;

  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === "--no-replanner") {
      if (noReplanner) {
        throw new Error("Option --no-replanner may only be provided once.");
      }
      noReplanner = true;
      continue;
    }

    if (token === "--scenario" || token.startsWith("--scenario=")) {
      if (scenarioProvided) {
        throw new Error("Option --scenario may only be provided once.");
      }
      scenarioProvided = true;
      const inlineValue = token.startsWith("--scenario=")
        ? token.slice("--scenario=".length)
        : undefined;
      const value = inlineValue ?? args[index + 1];
      if (!value || (inlineValue === undefined && value.startsWith("--"))) {
        throw new Error("Option --scenario requires a value.");
      }
      if (inlineValue === undefined) {
        index += 1;
      }
      scenario = value.toUpperCase();
      continue;
    }

    throw new Error(`Unknown benchmark option: ${token}.`);
  }

  const parsed = cliOptionsSchema.safeParse({
    scenario,
    noReplanner,
  });
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "arguments"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid benchmark options: ${details}`, {
      cause: parsed.error,
    });
  }
  return parsed.data.scenario
    ? {
        scenario: parsed.data.scenario,
        noReplanner: parsed.data.noReplanner,
      }
    : { noReplanner: parsed.data.noReplanner };
}

export async function runBenchmark(
  options: BenchmarkOptions,
  strategyFactory: BenchmarkStrategyFactory = defaultStrategyFactory,
): Promise<BenchmarkRow[]> {
  const parsed = cliOptionsSchema.safeParse(options);
  if (!parsed.success) {
    throw new Error(`Invalid benchmark options: ${parsed.error.message}`, {
      cause: parsed.error,
    });
  }

  const selectedScenarios = parsed.data.scenario
    ? [parsed.data.scenario]
    : benchmarkScenarioIds;
  const rows: BenchmarkRow[] = [];

  for (const scenario of selectedScenarios) {
    for (const strategyName of strategies) {
      const store = new InMemoryOpsStore(primarySeed);
      const [initialServices, initialAlerts, initialIncidents] = await Promise.all([
        store.listServices(),
        store.listAlerts("all"),
        store.listIncidents("all"),
      ]);

      try {
        const strategy = strategyFactory(
          strategyName,
          store,
          strategyName === "plan-and-execute"
            ? !parsed.data.noReplanner
            : true,
          scenario,
        );
        const result = await strategy.run({
          input: scenarioRequest(scenario),
          maxIterations: 10,
        });
        const [finalServices, finalAlerts, finalIncidents] = await Promise.all([
          store.listServices(),
          store.listAlerts("all"),
          store.listIncidents("all"),
        ]);
        rows.push({
          scenario,
          strategy: strategyName,
          acerto: scoreScenario(
            scenario,
            result.answer,
            initialAlerts,
            finalAlerts,
            initialIncidents,
            finalIncidents,
            servicesUnchanged(initialServices, finalServices),
          ),
          llCalls: result.metrics.llmCalls,
          latencyMs: result.metrics.latencyMs,
        });
      } catch (error) {
        rows.push({
          scenario,
          strategy: strategyName,
          acerto: false,
          llCalls: null,
          latencyMs: null,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  return rows;
}

export function formatBenchmarkTable(rows: readonly BenchmarkRow[]): string {
  const headers = [
    "Cenário",
    "Estratégia",
    "Acerto",
    "Chamadas de LLM",
    "Latência (ms)",
  ];
  const values = rows.map((row) => [
    row.scenario,
    row.strategy,
    row.error !== undefined ? "Erro" : row.acerto ? "Sim" : "Não",
    row.llCalls === null ? "—" : String(row.llCalls),
    row.latencyMs === null ? "—" : String(row.latencyMs),
  ]);
  const widths = headers.map((header, index) =>
    Math.max(
      header.length,
      ...values.map((row) => row[index]?.length ?? 0),
    ),
  );
  const renderRow = (cells: readonly string[]) =>
    cells
      .map((cell, index) => cell.padEnd(widths[index] ?? cell.length))
      .join(" | ");
  const separator = widths.map((width) => "-".repeat(width)).join("-+-");

  return [
    "Resultado do benchmark",
    "",
    renderRow(headers),
    separator,
    ...values.map(renderRow),
  ].join("\n");
}

async function main(): Promise<void> {
  const options = parseBenchArgs(process.argv.slice(2));
  const rows = await runBenchmark(options);
  for (const row of rows) {
    if (row.error) {
      console.error(`${row.scenario}/${row.strategy}: ${row.error}`);
    }
  }
  console.log(formatBenchmarkTable(rows));
  if (rows.some((row) => row.error !== undefined)) {
    process.exitCode = 1;
  }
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
