import assert from "node:assert/strict";
import test from "node:test";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import { OutputParserException } from "@langchain/core/output_parsers";
import type { RouteName } from "./types.ts";
import {
  createStrategyRouter,
  MAX_ROUTE_REASON_CHARS,
  ROUTER_FALLBACK_REASON,
  routerInstructionsFor,
} from "./strategy-router.ts";

const ALL_ROUTES: RouteName[] = ["react", "plan-and-execute", "team", "reflection"];

/**
 * A fake chat model whose `withStructuredOutput(...).invoke(input, config)` is scripted per method,
 * records the input it received, and honors an abort signal. Each scripted entry is a value to
 * resolve or an error to throw; `"hang"` waits until the signal aborts, then throws.
 */
function fakeModel(script: {
  functionCalling: unknown;
  jsonMode?: unknown;
}): { model: BaseChatModel; received: () => unknown; calls: () => number } {
  let received: unknown;
  let calls = 0;
  const model = {
    withStructuredOutput(_schema: unknown, config: { method: string }) {
      return {
        async invoke(input: unknown, invokeConfig?: { signal?: AbortSignal }) {
          received = input;
          calls += 1;
          const scripted = config.method === "functionCalling" ? script.functionCalling : script.jsonMode;
          if (scripted === "hang") {
            await new Promise((_resolve, reject) => {
              const signal = invokeConfig?.signal;
              if (signal?.aborted) {
                reject(signal.reason ?? new Error("aborted"));
                return;
              }
              signal?.addEventListener("abort", () => reject(signal.reason ?? new Error("aborted")));
            });
          }
          if (scripted instanceof Error) {
            throw scripted;
          }
          return scripted;
        },
      };
    },
  };
  return { model: model as unknown as BaseChatModel, received: () => received, calls: () => calls };
}

function silenceErrors(): { restore: () => void; count: () => number; args: () => unknown[][] } {
  const original = console.error;
  const logged: unknown[][] = [];
  console.error = (...args: unknown[]) => {
    logged.push(args);
  };
  return {
    restore: () => {
      console.error = original;
    },
    count: () => logged.length,
    args: () => logged,
  };
}

// --- route table in the prompt (FR-004) ------------------------------------------------

test("routerInstructionsFor contains a Markdown table with one row per route", () => {
  const prompt = routerInstructionsFor(ALL_ROUTES);
  assert.match(prompt, /\| Route \| Use when \| Example \|/);
  assert.match(prompt, /\| --- \| --- \| --- \|/);
  for (const route of ALL_ROUTES) {
    assert.ok(prompt.includes(`| ${route} |`), `missing row for ${route}`);
  }
});

test("routerInstructionsFor lists only the given routes", () => {
  const prompt = routerInstructionsFor(["react", "reflection"]);
  assert.ok(prompt.includes("| react |"));
  assert.ok(prompt.includes("| reflection |"));
  assert.ok(!prompt.includes("| plan-and-execute |"));
});

// --- the router sends only the new message (FR-005) ------------------------------------

test("the router sends exactly the system prompt and the raw message, nothing else", async () => {
  const { model, received } = fakeModel({ functionCalling: { route: "react", reason: "ok" } });
  const router = createStrategyRouter({ modelFactory: () => model });
  const message = "UNIQUE-MARKER-xyz preciso de ajuda com o turno";
  await router.route(message, ALL_ROUTES);

  const messages = received() as Array<{ role: string; content: string }>;
  assert.equal(messages.length, 2);
  assert.equal(messages[0]?.role, "system");
  assert.deepEqual(messages[1], { role: "user", content: message });
  // No history, summary or memory text leaks into the router input, and the message is only in the
  // user turn (the system prompt is the fixed route table).
  assert.ok(!messages[0]?.content.includes(message));
});

// --- a valid decision (FR-003) ---------------------------------------------------------

test("a valid structured decision returns its route and reason with llmCalls 1", async () => {
  const { model } = fakeModel({
    functionCalling: { route: "plan-and-execute", reason: "Several dependent steps." },
  });
  const router = createStrategyRouter({ modelFactory: () => model });
  const decision = await router.route("investigue e abra incidente", ALL_ROUTES);
  assert.deepEqual(decision, {
    route: "plan-and-execute",
    reason: "Several dependent steps.",
    llmCalls: 1,
  });
});

test("the automatic router can select team", async () => {
  const { model } = fakeModel({
    functionCalling: { route: "team", reason: "Coordinate evidence and incident work." },
  });
  const router = createStrategyRouter({ modelFactory: () => model });

  assert.deepEqual(await router.route("coordinate the incident", ALL_ROUTES), {
    route: "team",
    reason: "Coordinate evidence and incident work.",
    llmCalls: 1,
  });
});

test("a decision from FakeListChatModel JSON is parsed like the real provider", async () => {
  const router = createStrategyRouter({
    modelFactory: () =>
      new FakeListChatModel({ responses: [JSON.stringify({ route: "react", reason: "Single lookup." })] }),
  });
  const decision = await router.route("liste os alertas", ALL_ROUTES);
  assert.equal(decision.route, "react");
  assert.equal(decision.reason, "Single lookup.");
});

test("a reason longer than the cap is cut and an ellipsis appended", async () => {
  const longReason = "x".repeat(MAX_ROUTE_REASON_CHARS + 50);
  const { model } = fakeModel({ functionCalling: { route: "react", reason: longReason } });
  const router = createStrategyRouter({ modelFactory: () => model });
  const decision = await router.route("m", ALL_ROUTES);
  assert.equal(decision.reason.length, MAX_ROUTE_REASON_CHARS + 1);
  assert.ok(decision.reason.endsWith("…"));
  assert.equal(decision.reason.slice(0, MAX_ROUTE_REASON_CHARS), "x".repeat(MAX_ROUTE_REASON_CHARS));
});

// --- fallbacks (FR-006, SC-004) --------------------------------------------------------

test("malformed output in both methods falls back to react, counting 2 calls", async () => {
  const sink = silenceErrors();
  try {
    const { model } = fakeModel({
      functionCalling: new OutputParserException("bad"),
      jsonMode: new OutputParserException("still bad"),
    });
    const router = createStrategyRouter({ modelFactory: () => model });
    const decision = await router.route("m", ALL_ROUTES);
    assert.deepEqual(decision, { route: "react", reason: ROUTER_FALLBACK_REASON, llmCalls: 2 });
    assert.equal(sink.count(), 1);
  } finally {
    sink.restore();
  }
});

test("a route outside the allowed set falls back to react, counting 1 call", async () => {
  const sink = silenceErrors();
  try {
    const { model } = fakeModel({ functionCalling: { route: "bogus", reason: "x" } });
    const router = createStrategyRouter({ modelFactory: () => model });
    const decision = await router.route("m", ALL_ROUTES);
    assert.deepEqual(decision, { route: "react", reason: ROUTER_FALLBACK_REASON, llmCalls: 1 });
  } finally {
    sink.restore();
  }
});

test("a blank reason falls back to react, counting 1 call", async () => {
  const sink = silenceErrors();
  try {
    const { model } = fakeModel({ functionCalling: { route: "react", reason: "   " } });
    const router = createStrategyRouter({ modelFactory: () => model });
    const decision = await router.route("m", ALL_ROUTES);
    assert.deepEqual(decision, { route: "react", reason: ROUTER_FALLBACK_REASON, llmCalls: 1 });
  } finally {
    sink.restore();
  }
});

test("a throwing model falls back to react, counting 1 call", async () => {
  const sink = silenceErrors();
  try {
    const { model } = fakeModel({ functionCalling: new Error("network down") });
    const router = createStrategyRouter({ modelFactory: () => model });
    const decision = await router.route("m", ALL_ROUTES);
    assert.deepEqual(decision, { route: "react", reason: ROUTER_FALLBACK_REASON, llmCalls: 1 });
  } finally {
    sink.restore();
  }
});

test("the router's own timeout falls back to react", async () => {
  const sink = silenceErrors();
  try {
    const { model } = fakeModel({ functionCalling: "hang" });
    const router = createStrategyRouter({ modelFactory: () => model, timeoutMs: 10 });
    const decision = await router.route("m", ALL_ROUTES);
    assert.equal(decision.route, "react");
    assert.equal(decision.reason, ROUTER_FALLBACK_REASON);
  } finally {
    sink.restore();
  }
});

test("the fallback log line carries no message text", async () => {
  const sink = silenceErrors();
  try {
    const { model } = fakeModel({ functionCalling: new Error("boom") });
    const router = createStrategyRouter({ modelFactory: () => model });
    await router.route("segredo-do-usuario-123", ALL_ROUTES);
    assert.equal(sink.count(), 1);
    const line = JSON.stringify(sink.args());
    assert.ok(!line.includes("segredo-do-usuario-123"));
  } finally {
    sink.restore();
  }
});

// --- an aborted turn signal rethrows instead of falling back (FR-011) ------------------

test("an already-aborted turn signal makes route() reject, not fall back", async () => {
  const { model } = fakeModel({ functionCalling: "hang" });
  const router = createStrategyRouter({ modelFactory: () => model });
  const controller = new AbortController();
  controller.abort(new Error("turn deadline"));
  await assert.rejects(router.route("m", ALL_ROUTES, { signal: controller.signal }));
});

test("a turn signal that aborts mid-call makes route() reject", async () => {
  const { model } = fakeModel({ functionCalling: "hang" });
  const router = createStrategyRouter({ modelFactory: () => model });
  const controller = new AbortController();
  const pending = router.route("m", ALL_ROUTES, { signal: controller.signal });
  controller.abort(new Error("turn deadline"));
  await assert.rejects(pending);
});

test("the model is built lazily, only on the first routed call", async () => {
  let built = 0;
  const router = createStrategyRouter({
    modelFactory: () => {
      built += 1;
      return fakeModel({ functionCalling: { route: "react", reason: "ok" } }).model;
    },
  });
  assert.equal(built, 0);
  await router.route("m", ALL_ROUTES);
  await router.route("m2", ALL_ROUTES);
  assert.equal(built, 1);
});
