import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { BaseMessage } from "@langchain/core/messages";
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { createReactAgent } from "@langchain/langgraph/prebuilt";
import { z } from "zod";
import type { OpsStore } from "../models/ops-store.ts";
import type { FetchLike } from "../services/provider-status.ts";
import { createModel } from "../agents/model.ts";
import { createOpsTools, invokeOpsTool } from "../agents/tools.ts";
import { countAiMessages, lastText, toTrace } from "../agents/trace.ts";
import { invokeStructuredOutput } from "../agents/structured-output.ts";
import {
  reasoningInputSchema,
  type OperationalToolName,
  type ReasoningStrategy,
} from "../agents/types.ts";
import { estimateTokens, FirstCallUsageRecorder } from "../context/tokens.ts";

const supervisorSchema = z.object({
  next: z.enum(["analista", "planejador", "executor", "done"]),
  brief: z.string().trim().min(1),
});

const planSchema = z.object({
  steps: z.array(z.string().trim().min(1)).max(8),
});

const executorSchema = z.object({
  tool: z.enum(["list_incidents", "open_incident", "resolve_incident"]),
  args: z.record(z.string(), z.unknown()),
});

const SUPERVISOR_PROMPT = `Você é o SUPERVISOR do plantão e coordena analista, planejador e executor.
Escolha exatamente um próximo destino: analista, planejador, executor ou done; sempre retorne também um brief não vazio.
Sequência: peça analista quando faltarem fatos; peça planejador depois que houver evidência suficiente e um trabalho operacional a organizar; peça executor somente para uma operação de incidente explícita, fundamentada e contida no plano; escolha done quando o pedido estiver respondido, não houver evidência suficiente para agir, ou o trabalho estiver concluído.
O analista só observa e não propõe soluções; o planejador não tem ferramentas; o executor só pode listar, abrir ou resolver incidentes. Não peça ações sem evidência. Use o blackboard completo para preservar contexto e não invente fatos.`;

const ANALYST_PROMPT = `Você é o ANALISTA do plantão. Sua única função é produzir diagnóstico factual do estado atual usando as ferramentas de leitura disponíveis.
Liste: alertas firing com data e severidade; incidentes recentes abertos e resolvidos; runbooks relevantes; status dos provedores; janelas e fatos conhecidos do time.
NÃO proponha solução. NÃO abra nem resolva incidentes. Seja cético: se um dado não está nas observações, não afirme. Identifique explicitamente o que não foi observado. Responda em tópicos telegráficos e diferencie observações de inferências.`;

const PLANNER_PROMPT = `Você é o PLANEJADOR do plantão e não possui ferramentas.
Transforme o pedido, o brief do supervisor e as observações do blackboard em passos operacionais curtos, ordenados e fundamentados.
Não execute operações, não invente fatos e não inclua uma operação de incidente sem evidência nas observações. Retorne uma lista vazia quando não houver ação justificada.`;

const EXECUTOR_PROMPT = `Você é o EXECUTOR do plantão. Escolha exatamente uma operação por despacho entre list_incidents, open_incident e resolve_incident.
Use somente dados presentes no pedido, no brief, nas observações e no plano. Não invente IDs nem serviços. Abra incidente apenas quando houver evidência de problema ativo; resolva somente quando houver evidência de mitigação ou encerramento. Os argumentos serão validados antes da operação.`;

export type TeamRole = "analista" | "planejador" | "executor" | "done";

export interface TeamBlackboard {
  request: string;
  observations: string[];
  plan: string[];
  operationOutcomes: string[];
  currentBrief: string;
  next: TeamRole;
  dispatchCount: number;
  trace: ReturnType<typeof toTrace>;
  llmCalls: number;
  answer: string;
}

export function blackboardAsText(state: TeamBlackboard): string {
  return JSON.stringify(
    {
      request: state.request,
      observations: state.observations,
      plan: state.plan,
      operationOutcomes: state.operationOutcomes,
      currentBrief: state.currentBrief,
      dispatchCount: state.dispatchCount,
    },
    null,
    2,
  );
}

const TeamState = Annotation.Root({
  request: Annotation<string>(),
  currentBrief: Annotation<string>(),
  next: Annotation<TeamRole>(),
  observations: Annotation<string[]>({
    value: (previous, next) => previous.concat(next),
    default: () => [],
  }),
  plan: Annotation<string[]>({
    value: (previous, next) => previous.concat(next),
    default: () => [],
  }),
  operationOutcomes: Annotation<string[]>({
    value: (previous, next) => previous.concat(next),
    default: () => [],
  }),
  dispatchCount: Annotation<number>({
    value: (_previous, next) => next,
  }),
  trace: Annotation<TeamBlackboard["trace"]>({
    value: (previous, next) => previous.concat(next),
    default: () => [],
  }),
  llmCalls: Annotation<number>({
    value: (previous, next) => previous + next,
    default: () => 0,
  }),
  answer: Annotation<string>({
    value: (_previous, next) => next,
    default: () => "",
  }),
});

export interface TeamStrategyDependencies {
  store: OpsStore;
  modelFactory?: () => BaseChatModel;
  fetch?: FetchLike;
}

export function createTeamStrategy(dependencies: TeamStrategyDependencies): ReasoningStrategy {
  return {
    name: "team",
    async run(input) {
      const { input: request, maxIterations } = reasoningInputSchema.parse(input);
      const startedAt = Date.now();
      const model = (dependencies.modelFactory ?? createModel)();
      const tools = createOpsTools(dependencies.store, { fetch: dependencies.fetch });

      const supervisor = async (state: typeof TeamState.State) => {
        const result = await invokeStructuredOutput(
          model,
          supervisorSchema,
          [
            { role: "system", content: SUPERVISOR_PROMPT },
            { role: "user", content: blackboardAsText(state) },
          ],
          "Team supervisor",
        );
        const output = supervisorSchema.parse(result.output);
        return {
          next: output.next,
          currentBrief: output.brief,
          trace: [{
            type: "handoff" as const,
            from: "supervisor" as const,
            to: output.next,
            brief: output.brief,
          }],
          llmCalls: result.llmCalls,
        };
      };

      const analyst = async (state: typeof TeamState.State) => {
        const agent = createReactAgent({
          llm: model,
          tools: [
            tools.listAlerts,
            tools.listIncidents,
            tools.consultRunbook,
            tools.checkProviderStatus,
          ],
          prompt: ANALYST_PROMPT,
        });
        const result = await agent.invoke(
          { messages: [{ role: "user", content: blackboardAsText(state) }] },
          { recursionLimit: Math.min(24, maxIterations * 2 + 1) },
        );
        const messages = result.messages as BaseMessage[];
        const findings = lastText(messages);
        if (!findings) {
          throw new Error("Team analyst did not return factual findings.");
        }
        return {
          observations: [findings],
          trace: toTrace(messages),
          llmCalls: countAiMessages(messages),
        };
      };

      const planner = async (state: typeof TeamState.State) => {
        const result = await invokeStructuredOutput(
          model,
          planSchema,
          [
            { role: "system", content: PLANNER_PROMPT },
            {
              role: "user",
              content: JSON.stringify({
                blackboard: blackboardAsText(state),
                brief: state.currentBrief,
              }),
            },
          ],
          "Team planner",
        );
        const steps = planSchema.parse(result.output).steps;
        return {
          plan: steps,
          trace: [{ type: "plan" as const, steps }],
          llmCalls: result.llmCalls,
        };
      };

      const executor = async (state: typeof TeamState.State) => {
        const result = await invokeStructuredOutput(
          model,
          executorSchema,
          [
            { role: "system", content: EXECUTOR_PROMPT },
            {
              role: "user",
              content: JSON.stringify({
                blackboard: blackboardAsText(state),
                brief: state.currentBrief,
                allowedOperations: ["list_incidents", "open_incident", "resolve_incident"],
              }),
            },
          ],
          "Team executor",
        );
        const output = executorSchema.parse(result.output);
        const toolName = output.tool as OperationalToolName;
        const observation = await invokeOpsTool(tools, toolName, output.args);
        return {
          operationOutcomes: [observation],
          trace: [
            { type: "action" as const, tool: toolName, args: output.args },
            { type: "observation" as const, content: observation },
          ],
          llmCalls: result.llmCalls,
        };
      };

      const done = async (state: typeof TeamState.State) => ({
        answer: state.currentBrief,
        trace: [{ type: "answer" as const, content: state.currentBrief }],
      });

      const limit = async () => {
        const answer = "Team dispatch limit reached after eight roles; the requested role was not run.";
        return {
          answer,
          trace: [{ type: "answer" as const, content: answer }],
        };
      };

      const dispatchRole = (role: Exclude<TeamRole, "done">) =>
        async (state: typeof TeamState.State) => {
          const result = await ({
            analista: analyst,
            planejador: planner,
            executor,
          }[role])({ ...state, dispatchCount: state.dispatchCount + 1 });
          return { ...result, dispatchCount: state.dispatchCount + 1 };
        };

      const graph = new StateGraph(TeamState)
        .addNode("supervisor", supervisor)
        .addNode("analista", dispatchRole("analista"))
        .addNode("planejador", dispatchRole("planejador"))
        .addNode("executor", dispatchRole("executor"))
        .addNode("done", done)
        .addNode("limit", limit)
        .addEdge(START, "supervisor")
        .addConditionalEdges(
          "supervisor",
          (state) => {
            if (state.next === "done") {
              return "done";
            }
            return state.dispatchCount < 8 ? state.next : "limit";
          },
          {
            analista: "analista",
            planejador: "planejador",
            executor: "executor",
            done: "done",
            limit: "limit",
          },
        )
        .addEdge("analista", "supervisor")
        .addEdge("planejador", "supervisor")
        .addEdge("executor", "supervisor")
        .addEdge("done", END)
        .addEdge("limit", END)
        .compile();
      const usage = new FirstCallUsageRecorder();
      const state = await graph.invoke(
        {
          request,
          currentBrief: request,
          next: "analista",
          observations: [],
          plan: [],
          operationOutcomes: [],
          dispatchCount: 0,
          trace: [],
          llmCalls: 0,
          answer: "",
        },
        { recursionLimit: 32, callbacks: [usage] },
      );

      return {
        answer: state.answer,
        trace: state.trace,
        metrics: {
          llmCalls: state.llmCalls,
          latencyMs: Date.now() - startedAt,
          promptTokens: usage.promptTokens,
          firstCallEstimate: {
            instructions: estimateTokens(SUPERVISOR_PROMPT),
            tools: estimateTokens(JSON.stringify(z.toJSONSchema(supervisorSchema))),
          },
        },
      };
    },
  };
}
