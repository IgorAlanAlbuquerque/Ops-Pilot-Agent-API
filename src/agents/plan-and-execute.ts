import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { z } from "zod";
import { InMemoryOpsStore } from "../models/in-memory-ops-store.ts";
import type { OpsStore } from "../models/ops-store.ts";
import { primarySeed } from "../services/seed-data.ts";
import { createModel } from "./model.ts";
import { invokeStructuredOutput } from "./structured-output.ts";
import type { FetchLike } from "../services/provider-status.ts";
import { createOpsTools, invokeOpsTool } from "./tools.ts";
import { STRUCTURED_ANSWER_STYLE } from "./answer-style.ts";
import { estimateTokens, FirstCallUsageRecorder } from "../context/tokens.ts";

/** The plan schema sent as the planner's structured-output function definition. */
function planSchemaDefinition(): string {
  return JSON.stringify(z.toJSONSchema(planSchema));
}
import {
  reasoningInputSchema,
  type OperationalToolName,
  type ReasoningStrategy,
  type ReasoningTraceEvent,
} from "./types.ts";

export const planSchema = z.object({
  steps: z.array(z.string().trim().min(1)).max(8)
    .describe("Short, ordered steps that can be executed with the available tools."),
});

/** Pure: the planner's system prompt (the first call); also estimated in the context breakdown. */
export function plannerInstructionsFor(extraToolNames: readonly string[]): string {
  const extraToolSuffix = extraToolNames.length > 0
    ? `, or one of these additional tools: ${extraToolNames.join(", ")}`
    : "";
  return `Create short, ordered operational steps for the request. Each step must be executable using list_alerts, list_incidents, open_incident, resolve_incident, consult_runbook, or check_provider_status (use it when an external provider such as GitHub or Cloudflare may be the cause)${extraToolSuffix}. Return at most eight steps.`;
}

const BASE_TOOL_NAMES = [
  "list_alerts",
  "list_incidents",
  "open_incident",
  "resolve_incident",
  "consult_runbook",
  "check_provider_status",
] as const satisfies readonly OperationalToolName[];

const executorArgsSchema = z.record(z.string(), z.unknown());

/** Built per run: the base operational tools plus any generic per-run extra tools. */
function executorSchemaFor(extraToolNames: readonly string[]) {
  return z.object({
    tool: z.enum([...BASE_TOOL_NAMES, ...extraToolNames] as [string, ...string[]]),
    args: executorArgsSchema,
  });
}

const replannerSchema = z.object({
  decision: z.enum(["follow", "adjust", "end"]),
  remainingSteps: z.array(z.string().trim().min(1)).max(8),
  answer: z.string().default(""),
});

interface PlanOutput extends Record<string, unknown> {
  steps: string[];
}

interface ExecutorOutput extends Record<string, unknown> {
  tool: string;
  args: Record<string, unknown>;
}

interface ReplannerOutput extends Record<string, unknown> {
  decision: "follow" | "adjust" | "end";
  remainingSteps: string[];
  answer: string;
}

function unsupportedRequestedSeverity(input: string): string | undefined {
  return /\bsev\s*\d+\b/i.exec(input)?.[0];
}

const PlanExecuteState = Annotation.Root({
  input: Annotation<string>(),
  maxIterations: Annotation<number>(),
  plan: Annotation<string[]>({
    value: (_previous, next) => next,
  }),
  done: Annotation<[string, string][]>({
    value: (previous, next) => previous.concat(next),
    default: () => [],
  }),
  trace: Annotation<ReasoningTraceEvent[]>({
    value: (_previous, next) => next,
  }),
  llmCalls: Annotation<number>({
    value: (_previous, next) => next,
  }),
  answer: Annotation<string>({
    value: (_previous, next) => next,
  }),
  finished: Annotation<boolean>({
    value: (_previous, next) => next,
  }),
  limitReached: Annotation<boolean>({
    value: (_previous, next) => next,
  }),
});

export interface PlanAndExecuteDependencies {
  store: OpsStore;
  modelFactory?: () => BaseChatModel;
  enableReplanner?: boolean;
  /** Network access for check_provider_status; defaults to the global fetch. */
  fetch?: FetchLike;
}

export function createPlanAndExecuteStrategy(
  dependencies: PlanAndExecuteDependencies,
): ReasoningStrategy {
  return {
    name: "plan-and-execute",
    async run(input, context) {
      const {
        input: request,
        maxIterations,
        responseStyle,
      } = reasoningInputSchema.parse(input);
      const startedAt = Date.now();
      const model = (dependencies.modelFactory ?? createModel)();
      const tools = createOpsTools(dependencies.store, { fetch: dependencies.fetch });
      const enableReplanner = dependencies.enableReplanner ?? true;
      // Generic per-run tools: offered to the planner/executor and dispatched by name.
      const extraTools = new Map((context?.extraTools ?? []).map((extra) => [extra.name, extra]));
      const executorSchema = executorSchemaFor([...extraTools.keys()]);
      const plannerInstructions = plannerInstructionsFor([...extraTools.keys()]);
      const extraToolHints = [...extraTools.values()].map((extra) => ({
        name: extra.name,
        description: extra.description,
      }));

      const planner = async (state: typeof PlanExecuteState.State) => {
        const result = await invokeStructuredOutput<PlanOutput>(
          model,
          planSchema,
          [
            {
              role: "system",
              content: plannerInstructions,
            },
            { role: "user", content: state.input },
          ],
          "Plan-and-Execute planner",
        );
        const output = result.output;
        return {
          plan: output.steps.slice(0, 8),
          trace: [
            ...state.trace,
            { type: "plan" as const, steps: output.steps.slice(0, 8) },
          ],
          llmCalls: state.llmCalls + result.llmCalls,
        };
      };

      const executor = async (state: typeof PlanExecuteState.State) => {
        const step = state.plan[0];
        if (!step) {
          throw new Error("Executor received an empty plan.");
        }

        const [services, alerts, incidents] = await Promise.all([
          dependencies.store.listServices(),
          dependencies.store.listAlerts("all"),
          dependencies.store.listIncidents(),
        ]);
        const result = await invokeStructuredOutput<ExecutorOutput>(
          model,
          executorSchema,
          [
            {
              role: "system",
              content:
                "Execute exactly the requested plan step using one available operational tool. Choose valid tool arguments grounded in the current data. Do not invent identifiers.",
            },
            {
              role: "user",
              content: JSON.stringify({
                request: state.input,
                step,
                availableTools: [
                  { name: "list_alerts", arguments: { status: "firing|resolved|all" } },
                  { name: "list_incidents", arguments: { status: "open|resolved|all" } },
                  {
                    name: "open_incident",
                    arguments: {
                      title: "non-empty string",
                      service: "existing service id or name",
                      severity: "low|medium|high|critical",
                    },
                  },
                  { name: "resolve_incident", arguments: { id: "existing incident id" } },
                  { name: "consult_runbook", arguments: { service: "existing service id or name" } },
                  { name: "check_provider_status", arguments: { provider: "github|cloudflare" } },
                  ...extraToolHints,
                ],
                currentData: { services, alerts, incidents },
                completedSteps: state.done,
              }),
            },
          ],
          "Plan-and-Execute executor",
        );
        // Re-validate: not every model wrapper enforces the schema, and the tool set must stay
        // closed (base tools + this run's extra tools) — an unknown tool name is an error.
        const output = executorSchema.parse(result.output);
        const requestedSeverity = unsupportedRequestedSeverity(state.input);
        if (output.tool === "open_incident" && requestedSeverity) {
          throw new Error(
            `Requested severity "${requestedSeverity}" is unsupported; use low, medium, high, or critical.`,
          );
        }
        const args = executorArgsSchema.parse(output.args);
        const extra = extraTools.get(output.tool);
        const observation = extra
          ? String(await extra.invoke(args))
          : await invokeOpsTool(tools, output.tool as OperationalToolName, args);
        const done: [string, string] = [step, observation];

        return {
          plan: state.plan.slice(1),
          done: [done],
          trace: [
            ...state.trace,
            { type: "thought" as const, content: step },
            { type: "action" as const, tool: output.tool, args },
            { type: "observation" as const, content: observation },
          ],
          llmCalls: state.llmCalls + result.llmCalls,
        };
      };

      const replanner = async (state: typeof PlanExecuteState.State) => {
        const result = await invokeStructuredOutput<ReplannerOutput>(
          model,
          replannerSchema,
          [
            {
              role: "system",
              content: [
                "Review the completed steps and remaining plan. Choose follow to keep the current remaining plan, adjust to replace it with a revised remainingSteps list, or end to stop and provide a final answer. Follow is appropriate only when the current remaining plan is still valid.",
                ...(responseStyle === "structured"
                  ? [STRUCTURED_ANSWER_STYLE]
                  : []),
              ].join(" "),
            },
            {
              role: "user",
              content: JSON.stringify({
                request: state.input,
                done: [...state.done],
                remainingPlan: state.plan,
              }),
            },
          ],
          "Plan-and-Execute replanner",
        );
        const output = result.output;

        const stepsLeftInBudget = Math.max(0, 8 - state.done.length);
        const adjustedSteps = output.remainingSteps.slice(0, stepsLeftInBudget);
        const plan =
          output.decision === "adjust"
            ? adjustedSteps
            : output.decision === "follow"
              ? state.plan
              : [];
        const limitReached =
          output.decision !== "end" &&
          state.done.length >= Math.min(state.maxIterations, 8) &&
          (plan.length > 0 ||
            (output.decision === "adjust" && output.remainingSteps.length > 0));
        const finished = output.decision === "end" || plan.length === 0;
        const answer =
          output.decision === "end"
            ? output.answer.trim()
            : limitReached
              ? state.done.length >= 8
                ? `Eight-step limit reached after ${state.done.length} steps.`
                : `Iteration limit reached after ${state.done.length} step(s).`
              : finished
                ? output.answer.trim()
                : state.answer;

        return {
          plan,
          trace: [
            ...state.trace,
            {
              type: "critique" as const,
              source: "replanner" as const,
              content: output.answer.trim() || `Replanner chose ${output.decision}.`,
              decision: output.decision,
              remainingSteps: plan,
            },
          ],
          llmCalls: state.llmCalls + result.llmCalls,
          answer,
          finished,
          limitReached,
        };
      };

      const graphBuilder = new StateGraph(PlanExecuteState)
        .addNode("planner", planner)
        .addNode("executor", executor)
        .addNode("finish", () => ({}))
        .addEdge(START, "planner")
        .addConditionalEdges(
          "planner",
          (state) => (state.plan.length > 0 ? "executor" : "finish"),
          { executor: "executor", finish: "finish" },
        );

      if (enableReplanner) {
        graphBuilder
          .addNode("replanner", replanner)
          .addEdge("executor", "replanner")
          .addConditionalEdges(
            "replanner",
            (state) =>
              !state.finished &&
              !state.limitReached &&
              state.plan.length > 0 &&
              state.done.length < Math.min(state.maxIterations, 8)
                ? "executor"
                : "finish",
            { executor: "executor", finish: "finish" },
          );
      } else {
        graphBuilder.addConditionalEdges(
          "executor",
          (state) =>
            state.plan.length > 0 &&
            state.done.length < Math.min(state.maxIterations, 8)
              ? "executor"
              : "finish",
          { executor: "executor", finish: "finish" },
        );
      }

      const graph = graphBuilder.addEdge("finish", END).compile();
      // Real prompt tokens of the first model call (the planner). LangGraph propagates these
      // callbacks to the config-less invokeStructuredOutput calls inside the nodes.
      const usage = new FirstCallUsageRecorder();

      const state = await graph.invoke(
        {
          input: request,
          maxIterations,
          plan: [],
          done: [],
          trace: [],
          llmCalls: 0,
          answer: "",
          finished: false,
          limitReached: false,
        },
        { recursionLimit: 32, callbacks: [usage] },
      );

      let answer = state.answer.trim();
      if (state.limitReached && !answer) {
        answer = `Iteration limit reached after ${state.done.length} step(s).`;
      } else if (!answer) {
        answer =
          state.done.length === 0
            ? "No operational steps were needed."
            : `Execution completed after ${state.done.length} step(s).`;
      }

      const trace = [...state.trace, { type: "answer" as const, content: answer }];
      return {
        answer,
        trace,
        metrics: {
          llmCalls: state.llmCalls,
          latencyMs: Date.now() - startedAt,
          promptTokens: usage.promptTokens,
          // The first call is the planner: its system prompt plus the plan-schema definition.
          firstCallEstimate: {
            instructions: estimateTokens(plannerInstructions),
            tools: estimateTokens(planSchemaDefinition()),
          },
        },
      };
    },
  };
}

export const planAndExecuteStrategy: ReasoningStrategy = {
  name: "plan-and-execute",
  async run(input, context) {
    return createPlanAndExecuteStrategy({
      store: new InMemoryOpsStore(primarySeed),
    }).run(input, context);
  },
};
