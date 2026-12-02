import assert from "node:assert/strict";
import test from "node:test";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import { InMemoryOpsStore } from "../models/in-memory-ops-store.ts";
import { primarySeed } from "../services/seed-data.ts";
import { createStrategyRegistry } from "./index.ts";
import {
  currentModelCallLog,
  type FallbackRecord,
  type ModelCallLog,
} from "./model-call-log.ts";
import type { StrategyRegistry } from "./index.ts";
import {
  availableRoutes,
  resolveOverride,
  runProductionTurn,
  UnknownStrategyError,
  type PreparedContext,
  type ProductionRequest,
  type ResponseInput,
} from "./production-graph.ts";
import type { StrategyRouter } from "./strategy-router.ts";
import {
  CLIENT_REFLECTION_REASON,
  CLIENT_STRATEGY_REASON,
  NO_ROUTER_REASON,
} from "./strategy-router.ts";
import type {
  ChatTraceEvent,
  GraphNodeName,
  ReasoningInput,
  ReasoningResult,
  ReasoningRunContext,
  ReasoningStrategy,
  RouteName,
} from "./types.ts";

interface RecordingStrategy extends ReasoningStrategy {
  inputs: string[];
  runContexts: Array<ReasoningRunContext | undefined>;
}

function recordingStrategy(name: string, options: { llmCalls?: number; fail?: boolean } = {}): RecordingStrategy {
  const inputs: string[] = [];
  const runContexts: Array<ReasoningRunContext | undefined> = [];
  return {
    name,
    inputs,
    runContexts,
    async run(input: ReasoningInput, context?: ReasoningRunContext): Promise<ReasoningResult> {
      inputs.push(input.input);
      runContexts.push(context);
      if (options.fail) {
        throw new Error(`${name} failed`);
      }
      return {
        answer: `answer from ${name}`,
        trace: [{ type: "answer", content: `answer from ${name}` }],
        metrics: { llmCalls: options.llmCalls ?? 1, latencyMs: 1 },
      };
    },
  };
}

function registry(names: string[] = ["react", "plan-and-execute"]): StrategyRegistry {
  return new Map(names.map((name) => [name, recordingStrategy(name)]));
}

/** A fake router that records its calls and returns a scripted decision. */
function fakeRouter(decision: { route: RouteName; reason: string; llmCalls: number }): StrategyRouter & {
  calls: Array<{ message: string; routes: readonly RouteName[] }>;
} {
  const calls: Array<{ message: string; routes: readonly RouteName[] }> = [];
  return {
    calls,
    async route(message, routes) {
      calls.push({ message, routes });
      return decision;
    },
  };
}

const PROMPT = "ASSEMBLED PROMPT";

function stubContext(events: ChatTraceEvent[] = [], llmCalls = 0): PreparedContext<null> {
  return { prompt: PROMPT, events, llmCalls, extra: null };
}

type Captured = ResponseInput<ProductionRequest, null>;

/** Runs a turn, capturing the response input; `response` returns the input so tests can inspect it. */
async function runTurn(options: {
  strategies?: StrategyRegistry;
  router?: StrategyRouter;
  reflectionOptions?: { maxReflections?: number; modelFactory?: () => FakeListChatModel };
  context?: () => Promise<PreparedContext<null>>;
  request: ProductionRequest;
  signal?: AbortSignal;
}): Promise<{ captured: Captured | undefined; result: Captured }> {
  let captured: Captured | undefined;
  const result = await runProductionTurn<ProductionRequest, Captured, null>(
    {
      strategies: options.strategies ?? registry(),
      router: options.router,
      reflectionOptions: options.reflectionOptions,
      context: options.context ?? (async () => stubContext()),
      response: async (input) => {
        captured = input;
        return input;
      },
    },
    options.request,
    { signal: options.signal },
  );
  return { captured, result };
}

function approvingReflection() {
  return {
    maxReflections: 1,
    modelFactory: () =>
      new FakeListChatModel({ responses: [JSON.stringify({ approved: true, feedback: "" })] }),
  };
}

// --- availableRoutes ------------------------------------------------------------------

test("the production strategy registry includes team", () => {
  const strategies = createStrategyRegistry(new InMemoryOpsStore(primarySeed));
  assert.equal(strategies.get("team")?.name, "team");
  assert.deepEqual(availableRoutes(strategies), [
    "react",
    "plan-and-execute",
    "team",
    "reflection",
  ]);
});

test("availableRoutes offers every registered strategy and reflection for the full registry", () => {
  assert.deepEqual(
    availableRoutes(registry(["react", "plan-and-execute", "team"])),
    ["react", "plan-and-execute", "team", "reflection"],
  );
});

test("availableRoutes offers reflection only when react is registered", () => {
  assert.deepEqual(availableRoutes(registry(["react"])), ["react", "reflection"]);
  assert.deepEqual(availableRoutes(registry(["plan-and-execute"])), ["plan-and-execute"]);
  assert.deepEqual(availableRoutes(registry(["team"])), ["team"]);
});

// --- US1: routing ---------------------------------------------------------------------

for (const route of ["react", "plan-and-execute", "team"] as const) {
  test(`routed to ${route}, only that strategy runs and receives the built prompt`, async () => {
    const strategies = registry(["react", "plan-and-execute", "team"]);
    const router = fakeRouter({ route, reason: "because", llmCalls: 1 });
    const { captured } = await runTurn({
      strategies,
      router,
      request: { message: "hi", reflect: false },
    });

    const ran = strategies.get(route) as RecordingStrategy;
    const idle = [...strategies.entries()]
      .filter(([name]) => name !== route)
      .map(([, strategy]) => strategy as RecordingStrategy);
    assert.deepEqual(ran.inputs, [PROMPT]);
    assert.ok(idle.every((strategy) => strategy.inputs.length === 0));
    assert.equal(captured?.decision.route, route);
    assert.equal(captured?.decision.override, false);
    assert.equal(captured?.outcome.answer, `answer from ${route}`);
  });
}

test("routed to reflection, the base strategy runs wrapped and events are tagged reflection", async () => {
  const strategies = registry();
  const router = fakeRouter({ route: "reflection", reason: "needs checking", llmCalls: 1 });
  const { captured } = await runTurn({
    strategies,
    router,
    reflectionOptions: approvingReflection(),
    request: { message: "hi", reflect: false },
  });

  assert.deepEqual((strategies.get("react") as RecordingStrategy).inputs, [PROMPT]);
  assert.equal(captured?.decision.route, "reflection");
  assert.equal(captured?.decision.reflectionBase, "react");
  for (const event of captured?.trace ?? []) {
    if (event.type !== "route") {
      assert.equal(event.node, "reflection");
    }
  }
});

test("the router is called with the message and the available routes", async () => {
  const strategies = registry();
  const router = fakeRouter({ route: "react", reason: "r", llmCalls: 1 });
  await runTurn({ strategies, router, request: { message: "the message", reflect: false } });
  assert.deepEqual(router.calls, [
    { message: "the message", routes: ["react", "plan-and-execute", "reflection"] },
  ]);
});

test("the route event carries the router's reason and override false", async () => {
  const router = fakeRouter({ route: "plan-and-execute", reason: "multi-step", llmCalls: 1 });
  const { captured } = await runTurn({ router, request: { message: "hi", reflect: false } });
  const routeEvents = (captured?.trace ?? []).filter((event) => event.type === "route");
  assert.equal(routeEvents.length, 1);
  assert.deepEqual(routeEvents[0], {
    type: "route",
    node: "router",
    route: "plan-and-execute",
    reason: "multi-step",
    override: false,
  });
});

test("with no router the turn routes to react with NO_ROUTER_REASON", async () => {
  const { captured } = await runTurn({ request: { message: "hi", reflect: false } });
  assert.equal(captured?.decision.route, "react");
  assert.equal(captured?.decision.override, false);
  const routeEvent = (captured?.trace ?? []).find((event) => event.type === "route");
  assert.equal(routeEvent?.type === "route" ? routeEvent.reason : "", NO_ROUTER_REASON);
});

// --- US2: one flow, node by node ------------------------------------------------------

const KNOWN_NODES: GraphNodeName[] = ["context", "router", "react", "plan-and-execute", "reflection", "response"];

test("the trace order is summarize(context) then route(router) then strategy events", async () => {
  const summarize: ChatTraceEvent = {
    type: "summarize",
    node: "context",
    coveredMessages: 8,
    summarizedMessages: 8,
    content: "resumo",
  };
  const router = fakeRouter({ route: "react", reason: "r", llmCalls: 1 });
  const { captured } = await runTurn({
    router,
    context: async () => stubContext([summarize], 1),
    request: { message: "hi", reflect: false },
  });

  const trace = captured?.trace ?? [];
  assert.equal(trace[0]?.type, "summarize");
  assert.equal(trace[0]?.node, "context");
  assert.equal(trace[1]?.type, "route");
  assert.equal(trace[1]?.node, "router");
  assert.equal(trace[2]?.type, "answer");
  assert.equal(trace[2]?.node, "react");
  assert.equal(trace.filter((event) => event.type === "route").length, 1);
});

test("every trace event has a known node", async () => {
  const router = fakeRouter({ route: "react", reason: "r", llmCalls: 1 });
  const { captured } = await runTurn({ router, request: { message: "hi", reflect: false } });
  for (const event of captured?.trace ?? []) {
    assert.ok(KNOWN_NODES.includes(event.node), `unexpected node ${event.node}`);
  }
});

test("response receives llmCalls = strategy + context + router", async () => {
  const strategies = new Map<string, ReasoningStrategy>([
    ["react", recordingStrategy("react", { llmCalls: 3 })],
    ["plan-and-execute", recordingStrategy("plan-and-execute")],
  ]);
  const router = fakeRouter({ route: "react", reason: "r", llmCalls: 2 });
  const { captured } = await runTurn({
    strategies,
    router,
    context: async () => stubContext([], 1),
    request: { message: "hi", reflect: false },
  });
  // 3 (strategy) + 1 (context/summarizer) + 2 (router) = 6
  assert.equal(captured?.llmCalls, 6);
});

test("a strategy error propagates and response is never called", async () => {
  const strategies = new Map<string, ReasoningStrategy>([
    ["react", recordingStrategy("react", { fail: true })],
    ["plan-and-execute", recordingStrategy("plan-and-execute")],
  ]);
  const router = fakeRouter({ route: "react", reason: "r", llmCalls: 1 });
  let responseCalls = 0;
  await assert.rejects(
    runProductionTurn<ProductionRequest, unknown, null>(
      {
        strategies,
        router,
        context: async () => stubContext(),
        response: async (input) => {
          responseCalls += 1;
          return input;
        },
      },
      { message: "hi", reflect: false },
      {},
    ),
    /react failed/,
  );
  assert.equal(responseCalls, 0);
});

test("an abort during routing stops the graph before response runs", async () => {
  const controller = new AbortController();
  let responseCalls = 0;
  const abortingRouter: StrategyRouter = {
    async route() {
      controller.abort(new Error("deadline"));
      throw new Error("deadline");
    },
  };
  await assert.rejects(
    runProductionTurn<ProductionRequest, unknown, null>(
      {
        strategies: registry(),
        router: abortingRouter,
        context: async () => stubContext(),
        response: async (input) => {
          responseCalls += 1;
          return input;
        },
      },
      { message: "hi", reflect: false },
      { signal: controller.signal },
    ),
  );
  assert.equal(responseCalls, 0);
});

// --- US3: resolveOverride table (research R5) -----------------------------------------

const ROUTES: RouteName[] = ["react", "plan-and-execute", "team", "reflection"];

test("resolveOverride returns undefined when no strategy and no reflect", () => {
  assert.equal(resolveOverride({ reflect: false }, ROUTES), undefined);
});

test("resolveOverride: reflect alone overrides to reflection over react", () => {
  assert.deepEqual(resolveOverride({ reflect: true }, ROUTES), {
    route: "reflection",
    reason: CLIENT_REFLECTION_REASON,
    override: true,
    reflectionBase: "react",
    llmCalls: 0,
  });
});

for (const base of ["react", "plan-and-execute"] as const) {
  test(`resolveOverride: strategy ${base} without reflect`, () => {
    assert.deepEqual(resolveOverride({ strategy: base, reflect: false }, ROUTES), {
      route: base,
      reason: CLIENT_STRATEGY_REASON,
      override: true,
      llmCalls: 0,
    });
  });

  test(`resolveOverride: strategy ${base} with reflect wraps it`, () => {
    assert.deepEqual(resolveOverride({ strategy: base, reflect: true }, ROUTES), {
      route: "reflection",
      reason: CLIENT_REFLECTION_REASON,
      override: true,
      reflectionBase: base,
      llmCalls: 0,
    });
  });
}

test("resolveOverride supports team as a direct route", () => {
  assert.deepEqual(resolveOverride({ strategy: "team", reflect: false }, ROUTES), {
    route: "team",
    reason: CLIENT_STRATEGY_REASON,
    override: true,
    llmCalls: 0,
  });
});

for (const reflect of [false, true]) {
  test(`resolveOverride: strategy reflection (reflect=${reflect}) is reflection over react`, () => {
    assert.deepEqual(resolveOverride({ strategy: "reflection", reflect }, ROUTES), {
      route: "reflection",
      reason: CLIENT_STRATEGY_REASON,
      override: true,
      reflectionBase: "react",
      llmCalls: 0,
    });
  });
}

test("resolveOverride rejects blank and unknown names", () => {
  assert.throws(() => resolveOverride({ strategy: "", reflect: false }, ROUTES), UnknownStrategyError);
  assert.throws(() => resolveOverride({ strategy: "missing", reflect: false }, ROUTES), UnknownStrategyError);
});

test("resolveOverride rejects a base route that is not available", () => {
  assert.throws(
    () => resolveOverride({ strategy: "plan-and-execute", reflect: false }, ["react", "reflection"]),
    UnknownStrategyError,
  );
});

// --- US3: override runs ---------------------------------------------------------------

test("an override makes no router call and tags the route event override:true", async () => {
  const strategies = registry();
  const router = fakeRouter({ route: "react", reason: "should not be used", llmCalls: 9 });
  const { captured } = await runTurn({
    strategies,
    router,
    request: { message: "hi", strategy: "plan-and-execute", reflect: false },
  });

  assert.deepEqual(router.calls, []);
  assert.equal(captured?.decision.route, "plan-and-execute");
  assert.equal(captured?.decision.override, true);
  const routeEvent = (captured?.trace ?? []).find((event) => event.type === "route");
  assert.equal(routeEvent?.type === "route" ? routeEvent.override : null, true);
  // The router adds nothing to llmCalls on an override (0), only the strategy's 1.
  assert.equal(captured?.llmCalls, 1);
});

test("the team client override skips the router and tags the handoff with node team", async () => {
  const strategies = registry(["react", "plan-and-execute", "team"]);
  const router = fakeRouter({ route: "react", reason: "should not be used", llmCalls: 9 });
  const team = strategies.get("team") as RecordingStrategy;
  team.run = async () => ({
    answer: "team answer",
    trace: [{ type: "handoff", from: "supervisor", to: "done", brief: "team answer" }],
    metrics: { llmCalls: 1, latencyMs: 1 },
  });
  const { captured } = await runTurn({
    strategies,
    router,
    request: { message: "hi", strategy: "team", reflect: false },
  });

  assert.deepEqual(router.calls, []);
  assert.equal(captured?.decision.route, "team");
  assert.equal(captured?.decision.override, true);
  assert.deepEqual(captured?.trace.at(-1), {
    type: "handoff",
    node: "team",
    from: "supervisor",
    to: "done",
    brief: "team answer",
  });
});

test("reflect over plan-and-execute runs the plan-and-execute strategy wrapped", async () => {
  const strategies = registry();
  const { captured } = await runTurn({
    strategies,
    reflectionOptions: approvingReflection(),
    request: { message: "hi", strategy: "plan-and-execute", reflect: true },
  });
  assert.deepEqual((strategies.get("plan-and-execute") as RecordingStrategy).inputs, [PROMPT]);
  assert.deepEqual((strategies.get("react") as RecordingStrategy).inputs, []);
  assert.equal(captured?.decision.route, "reflection");
  assert.equal(captured?.decision.reflectionBase, "plan-and-execute");
});

test("an unknown strategy throws before the context node runs", async () => {
  let contextCalls = 0;
  await assert.rejects(
    runProductionTurn<ProductionRequest, unknown, null>(
      {
        strategies: registry(),
        context: async () => {
          contextCalls += 1;
          return stubContext();
        },
        response: async (input) => input,
      },
      { message: "hi", strategy: "missing", reflect: false },
      {},
    ),
    UnknownStrategyError,
  );
  assert.equal(contextCalls, 0);
});

// --- US2 (feature 016): fallback events and modelUsed ---------------------------------

const SERVER_ERROR: FallbackRecord = {
  from: "primary/x",
  to: "reserve/y",
  reason: "server_error",
  attempts: 2,
  succeeded: true,
};

/** A strategy that records into the current log, then answers. */
function loggingStrategy(
  name: string,
  opts: { fallback?: FallbackRecord; served?: string } = {},
): ReasoningStrategy {
  return {
    name,
    async run(): Promise<ReasoningResult> {
      const log = currentModelCallLog();
      if (opts.fallback) {
        log?.recordFallback(opts.fallback);
      }
      if (opts.served) {
        log?.recordServed(opts.served);
      }
      return {
        answer: `answer from ${name}`,
        trace: [{ type: "answer", content: `answer from ${name}` }],
        metrics: { llmCalls: 1, latencyMs: 1 },
      };
    },
  };
}

test("a strategy failover becomes a fallback event after route, tagged with the route", async () => {
  const strategies = new Map<string, ReasoningStrategy>([
    ["react", loggingStrategy("react", { fallback: SERVER_ERROR, served: "reserve/y" })],
    ["plan-and-execute", recordingStrategy("plan-and-execute")],
  ]);
  const router = fakeRouter({ route: "react", reason: "r", llmCalls: 1 });
  const { captured } = await runTurn({ strategies, router, request: { message: "hi", reflect: false } });

  const trace = captured?.trace ?? [];
  assert.equal(trace[0]?.type, "route");
  assert.equal(trace[1]?.type, "fallback");
  assert.equal(trace[1]?.node, "react");
  assert.deepEqual(
    trace[1],
    { type: "fallback", node: "react", ...SERVER_ERROR },
  );
  assert.equal(trace[2]?.type, "answer");
  assert.equal(captured?.modelUsed, "reserve/y");
});

test("a context failover becomes a fallback event before the summarize event", async () => {
  const summarize: ChatTraceEvent = {
    type: "summarize",
    node: "context",
    coveredMessages: 4,
    summarizedMessages: 4,
    content: "resumo",
  };
  const router = fakeRouter({ route: "react", reason: "r", llmCalls: 1 });
  const { captured } = await runTurn({
    router,
    context: async () => {
      currentModelCallLog()?.recordFallback(SERVER_ERROR);
      return stubContext([summarize], 1);
    },
    request: { message: "hi", reflect: false },
  });

  const trace = captured?.trace ?? [];
  assert.equal(trace[0]?.type, "fallback");
  assert.equal(trace[0]?.node, "context");
  assert.equal(trace[1]?.type, "summarize");
  assert.equal(trace[2]?.type, "route");
});

test("a router failover becomes a fallback event right before the route event", async () => {
  const recordingRouter: StrategyRouter = {
    async route() {
      currentModelCallLog()?.recordFallback(SERVER_ERROR);
      return { route: "react", reason: "r", llmCalls: 1 };
    },
  };
  const { captured } = await runTurn({
    router: recordingRouter,
    request: { message: "hi", reflect: false },
  });

  const trace = captured?.trace ?? [];
  assert.equal(trace[0]?.type, "fallback");
  assert.equal(trace[0]?.node, "router");
  assert.equal(trace[1]?.type, "route");
});

test("with no failover there are no fallback events and modelUsed is null", async () => {
  const router = fakeRouter({ route: "react", reason: "r", llmCalls: 1 });
  const { captured } = await runTurn({ router, request: { message: "hi", reflect: false } });
  assert.ok(!(captured?.trace ?? []).some((event) => event.type === "fallback"));
  assert.equal(captured?.modelUsed, null);
});

test("modelUsed is the strategy's last served model, ignoring context and router", async () => {
  const strategies = new Map<string, ReasoningStrategy>([
    ["react", loggingStrategy("react", { served: "strategy-model" })],
    ["plan-and-execute", recordingStrategy("plan-and-execute")],
  ]);
  const router: StrategyRouter = {
    async route() {
      currentModelCallLog()?.recordServed("router-model");
      return { route: "react", reason: "r", llmCalls: 1 };
    },
  };
  const { captured } = await runTurn({
    strategies,
    router,
    context: async () => {
      currentModelCallLog()?.recordServed("context-model");
      return stubContext();
    },
    request: { message: "hi", reflect: false },
  });
  assert.equal(captured?.modelUsed, "strategy-model");
});

test("the turn's log is closed, so a late background write cannot change the trace", async () => {
  let leaked: ModelCallLog | undefined;
  const strategies = new Map<string, ReasoningStrategy>([
    [
      "react",
      {
        name: "react",
        async run(): Promise<ReasoningResult> {
          leaked = currentModelCallLog();
          leaked?.recordServed("reserve/y");
          return {
            answer: "answer from react",
            trace: [{ type: "answer", content: "answer from react" }],
            metrics: { llmCalls: 1, latencyMs: 1 },
          };
        },
      },
    ],
    ["plan-and-execute", recordingStrategy("plan-and-execute")],
  ]);
  const router = fakeRouter({ route: "react", reason: "r", llmCalls: 1 });
  const { captured } = await runTurn({ strategies, router, request: { message: "hi", reflect: false } });

  assert.equal(captured?.modelUsed, "reserve/y");
  assert.ok(leaked);
  // Simulate a fire-and-forget background write after the turn returned.
  assert.doesNotThrow(() => leaked!.recordFallback(SERVER_ERROR));
  assert.deepEqual(leaked!.fallbacks, []);
  assert.ok(!(captured?.trace ?? []).some((event) => event.type === "fallback"));
});
