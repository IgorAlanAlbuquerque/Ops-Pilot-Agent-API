import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import type { StrategyRegistry } from "./index.ts";
import { withReflection, type ReflectionOptions } from "./reflection.ts";
import {
  CLIENT_REFLECTION_REASON,
  CLIENT_STRATEGY_REASON,
  NO_ROUTER_REASON,
  type StrategyRouter,
} from "./strategy-router.ts";
import { ModelCallLog, runWithModelCallLog } from "./model-call-log.ts";
import type {
  ChatTraceEvent,
  FallbackTraceEvent,
  GraphNodeName,
  ReasoningResult,
  ReasoningRunContext,
  RouteDecision,
  RouteName,
} from "./types.ts";

/**
 * The strategy named in the request is not one that can run. Thrown before any step runs and
 * mapped to HTTP 422 at the edge. Lives here (not in the service) so the agents layer never imports
 * from `src/services/`; the chat service re-exports it.
 */
export class UnknownStrategyError extends Error {
  constructor(readonly strategy: string) {
    super(`Unknown strategy: ${strategy}`);
    this.name = "UnknownStrategyError";
  }
}

/** The routing-relevant part of a chat request; defined here so agents never import services. */
export interface ProductionRequest {
  message: string;
  strategy?: string;
  reflect: boolean;
}

/**
 * The output of the injected `context` node: the built prompt and the per-run tools, the trace
 * events the context step produced (already tagged `node: "context"`), the model calls it made
 * (the summarizer's), and an opaque `extra` the service threads through to its `response` node.
 */
export interface PreparedContext<TExtra> {
  prompt: string;
  runContext?: ReasoningRunContext;
  events: ChatTraceEvent[];
  llmCalls: number;
  extra: TExtra;
}

/** The input to the injected `response` node: everything the turn produced, already assembled. */
export interface ResponseInput<TRequest, TExtra> {
  request: TRequest;
  prepared: PreparedContext<TExtra>;
  decision: RouteDecision;
  outcome: ReasoningResult;
  /** The full trace, ordered and tagged: context events, the route event, then strategy events. */
  trace: ChatTraceEvent[];
  /** Strategy + summarizer + router calls (feature 015). */
  llmCalls: number;
  /**
   * The configured id of the model that served the strategy step's last successful call
   * (feature 016), or null when the strategy made no recorded call (test models).
   */
  modelUsed: string | null;
}

export interface ProductionGraphDependencies<
  TRequest extends ProductionRequest,
  TResult,
  TExtra,
> {
  strategies: StrategyRegistry;
  router?: StrategyRouter;
  reflectionOptions?: ReflectionOptions;
  /** Injected by the chat service: history, summarization, recall, buildContext (I/O lives there). */
  context(request: TRequest, signal?: AbortSignal): Promise<PreparedContext<TExtra>>;
  /** Injected by the chat service: abort check, storage, learning, result assembly. */
  response(input: ResponseInput<TRequest, TExtra>, signal?: AbortSignal): Promise<TResult>;
}

/** The routes a service offers: registered base strategies, plus reflection when react exists. */
export function availableRoutes(strategies: StrategyRegistry): RouteName[] {
  const routes: RouteName[] = [];
  if (strategies.has("react")) {
    routes.push("react");
  }
  if (strategies.has("plan-and-execute")) {
    routes.push("plan-and-execute");
  }
  if (strategies.has("team")) {
    routes.push("team");
  }
  if (strategies.has("react")) {
    routes.push("reflection");
  }
  return routes;
}

function ensureAvailable(route: RouteName, routes: readonly RouteName[], requested: string): void {
  if (!routes.includes(route)) {
    throw new UnknownStrategyError(requested);
  }
}

/**
 * Resolves a client override (feature 015). Returns `undefined` when the router should decide
 * (no `strategy`, no `reflect`). Otherwise a decision with `override: true` and `llmCalls: 0`.
 * Throws `UnknownStrategyError` for a blank or unknown name, or an unavailable route.
 */
export function resolveOverride(
  request: { strategy?: string; reflect: boolean },
  routes: readonly RouteName[],
): RouteDecision | undefined {
  const named = request.strategy;
  if (named === undefined) {
    if (!request.reflect) {
      return undefined;
    }
    ensureAvailable("reflection", routes, "reflection");
    return {
      route: "reflection",
      reason: CLIENT_REFLECTION_REASON,
      override: true,
      reflectionBase: "react",
      llmCalls: 0,
    };
  }

  if (named === "react" || named === "plan-and-execute" || named === "team") {
    ensureAvailable(named, routes, named);
    if (request.reflect) {
      ensureAvailable("reflection", routes, "reflection");
      return {
        route: "reflection",
        reason: CLIENT_REFLECTION_REASON,
        override: true,
        reflectionBase: named,
        llmCalls: 0,
      };
    }
    return { route: named, reason: CLIENT_STRATEGY_REASON, override: true, llmCalls: 0 };
  }

  if (named === "reflection") {
    ensureAvailable("reflection", routes, "reflection");
    return {
      route: "reflection",
      reason: CLIENT_STRATEGY_REASON,
      override: true,
      reflectionBase: "react",
      llmCalls: 0,
    };
  }

  throw new UnknownStrategyError(named);
}

/**
 * Runs one `/chat` turn through the production graph (feature 015):
 * `context → router → {react | plan-and-execute | reflection} → response`. The graph carries only
 * data between nodes; the I/O-bearing `context`/`response` bodies and the abort signal are injected
 * by the chat service, so the agents layer stays free of store access.
 */
export async function runProductionTurn<
  TRequest extends ProductionRequest,
  TResult,
  TExtra,
>(
  dependencies: ProductionGraphDependencies<TRequest, TResult, TExtra>,
  request: TRequest,
  options: { signal?: AbortSignal } = {},
): Promise<TResult> {
  const signal = options.signal;
  const routes = availableRoutes(dependencies.strategies);
  // Resolve the override before anything runs, so an unknown strategy is rejected with nothing done.
  const override = resolveOverride(request, routes);

  async function decide(): Promise<RouteDecision> {
    if (override) {
      return override;
    }
    if (!dependencies.router) {
      return { route: "react", reason: NO_ROUTER_REASON, override: false, llmCalls: 0 };
    }
    const chosen = await dependencies.router.route(request.message, routes, { signal });
    return {
      route: chosen.route,
      reason: chosen.reason,
      override: false,
      llmCalls: chosen.llmCalls,
      ...(chosen.route === "reflection" ? { reflectionBase: "react" as const } : {}),
    };
  }

  function strategyFor(decision: RouteDecision) {
    if (decision.route === "reflection") {
      const base = dependencies.strategies.get(decision.reflectionBase ?? "react");
      if (!base) {
        throw new UnknownStrategyError(decision.reflectionBase ?? "react");
      }
      return withReflection(base, dependencies.reflectionOptions);
    }
    const strategy = dependencies.strategies.get(decision.route);
    if (!strategy) {
      throw new UnknownStrategyError(decision.route);
    }
    return strategy;
  }

  // One log per turn (feature 016): the model layer records takeovers and the served model into it
  // through AsyncLocalStorage. The nodes turn its records into chat-level `fallback` trace events.
  const log = new ModelCallLog();

  /** The `fallback` events for records added since `start`, tagged with the node that made them. */
  const fallbackEventsSince = (start: number, node: GraphNodeName): ChatTraceEvent[] =>
    log.fallbacks.slice(start).map(
      (record): FallbackTraceEvent & { node: GraphNodeName } => ({
        type: "fallback",
        node,
        from: record.from,
        to: record.to,
        reason: record.reason,
        attempts: record.attempts,
        succeeded: record.succeeded,
      }),
    );

  const GraphState = Annotation.Root({
    prepared: Annotation<PreparedContext<TExtra>>({ value: (_previous, next) => next }),
    decision: Annotation<RouteDecision>({ value: (_previous, next) => next }),
    outcome: Annotation<ReasoningResult>({ value: (_previous, next) => next }),
    events: Annotation<ChatTraceEvent[]>({ value: (_previous, next) => next }),
    modelUsed: Annotation<string | null>({ value: (_previous, next) => next }),
    result: Annotation<TResult>({ value: (_previous, next) => next }),
  });
  type State = typeof GraphState.State;

  const contextNode = async (): Promise<Partial<State>> => {
    const start = log.fallbacks.length;
    const prepared = await dependencies.context(request, signal);
    // The summarizer's failovers come before the context's own `summarize` event.
    return { prepared, events: [...fallbackEventsSince(start, "context"), ...prepared.events] };
  };

  const routerNode = async (state: State): Promise<Partial<State>> => {
    const start = log.fallbacks.length;
    const decision = await decide();
    const event: ChatTraceEvent = {
      type: "route",
      node: "router",
      route: decision.route,
      reason: decision.reason,
      override: decision.override,
    };
    // The router's own failovers come before its `route` event.
    return {
      decision,
      events: [...state.events, ...fallbackEventsSince(start, "router"), event],
    };
  };

  const strategyNode = async (state: State): Promise<Partial<State>> => {
    const { decision, prepared } = state;
    const start = log.fallbacks.length;
    const servedStart = log.served.length;
    const outcome = await strategyFor(decision).run(
      { input: prepared.prompt, maxIterations: 10, responseStyle: "structured" },
      prepared.runContext,
    );
    const tagged: ChatTraceEvent[] = outcome.trace.map((event) => ({
      ...event,
      node: decision.route,
    }));
    // The model that produced the answer is the strategy step's last served model (feature 016).
    const modelUsed =
      log.served.length > servedStart ? log.served[log.served.length - 1]! : null;
    return {
      outcome,
      modelUsed,
      events: [...state.events, ...fallbackEventsSince(start, decision.route), ...tagged],
    };
  };

  const responseNode = async (state: State): Promise<Partial<State>> => {
    const { prepared, decision, outcome } = state;
    const result = await dependencies.response(
      {
        request,
        prepared,
        decision,
        outcome,
        trace: state.events,
        llmCalls: outcome.metrics.llmCalls + prepared.llmCalls + decision.llmCalls,
        modelUsed: state.modelUsed,
      },
      signal,
    );
    return { result };
  };

  // The three strategy nodes share one body (it selects the strategy from `decision`). The router
  // only ever picks an available route, so a node for an unregistered strategy is never entered.
  const graph = new StateGraph(GraphState)
    .addNode("context", contextNode)
    .addNode("router", routerNode)
    .addNode("react", strategyNode)
    .addNode("plan-and-execute", strategyNode)
    .addNode("team", strategyNode)
    .addNode("reflection", strategyNode)
    .addNode("response", responseNode)
    .addEdge(START, "context")
    .addEdge("context", "router")
    .addConditionalEdges("router", (state: State) => state.decision.route, {
      react: "react",
      "plan-and-execute": "plan-and-execute",
      team: "team",
      reflection: "reflection",
    })
    .addEdge("react", "response")
    .addEdge("plan-and-execute", "response")
    .addEdge("team", "response")
    .addEdge("reflection", "response")
    .addEdge("response", END)
    .compile();

  try {
    const finalState = await runWithModelCallLog(log, () =>
      graph.invoke({ events: [] } as Partial<State>, { signal }),
    );
    return finalState.result;
  } finally {
    // Close the log once the turn's graph is done, so fire-and-forget background learning (which
    // runs after this returns) can never mutate a trace already handed to the caller (feature 016).
    log.close();
  }
}
