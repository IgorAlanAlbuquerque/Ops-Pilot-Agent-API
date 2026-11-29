import assert from "node:assert/strict";
import test from "node:test";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import { withReflection } from "./reflection.ts";
import type {
  ReasoningResult,
  ReasoningStrategy,
  TraceEvent,
} from "./types.ts";

class CapturingFakeChatModel extends FakeListChatModel {
  readonly prompts: string[] = [];

  override _generate(
    ...args: Parameters<FakeListChatModel["_generate"]>
  ): ReturnType<FakeListChatModel["_generate"]> {
    const [messages] = args;
    this.prompts.push(
      JSON.stringify(messages.map((message) => message.content)) ?? "",
    );
    return super._generate(...args);
  }
}

class FailingFakeChatModel extends FakeListChatModel {
  override _generate(
    ..._args: Parameters<FakeListChatModel["_generate"]>
  ): ReturnType<FakeListChatModel["_generate"]> {
    return Promise.reject(new Error("Model unavailable."));
  }
}

function createResult(): ReasoningResult {
  return {
    answer: "The service is healthy.",
    trace: [
      { type: "action", tool: "list_alerts", args: { status: "all" } },
      { type: "observation", content: "Checkout has one firing alert." },
      { type: "answer", content: "The service is healthy." },
    ],
    metrics: { llmCalls: 3, latencyMs: 8 },
  };
}

function createStrategy(
  result = createResult(),
  onRun: () => void = () => {},
): ReasoningStrategy {
  return {
    name: "test",
    async run() {
      onRun();
      return {
        ...result,
        trace: [...result.trace],
        metrics: { ...result.metrics },
      };
    },
  };
}

function lastAnswerEvent(result: ReasoningResult) {
  return [...result.trace].reverse().find((event) => event.type === "answer");
}

function reflectionCritiques(result: ReasoningResult) {
  return result.trace.filter(
    (event) => event.type === "critique" && event.source === "reflection",
  );
}

test("reflection defaults to two cycles, includes evidence and feedback, and marks the final answer unapproved", async () => {
  let baseRuns = 0;
  const model = new CapturingFakeChatModel({
    responses: [
      JSON.stringify({ approved: false, feedback: "Mention the firing alert." }),
      "The checkout service has one firing alert.",
      JSON.stringify({ approved: false, feedback: "State the alert count." }),
      "Checkout has one firing alert.",
    ],
  });
  const strategy = withReflection(createStrategy(createResult(), () => baseRuns++), {
    modelFactory: () => model,
  });

  const result = await strategy.run({
    input: "Summarize Checkout health.",
    maxIterations: 4,
  });

  assert.equal(strategy.name, "reflect:test");
  assert.equal(result.answer, "Checkout has one firing alert.");
  assert.equal(baseRuns, 1);
  assert.equal(result.metrics.llmCalls, 7);
  assert.ok(result.metrics.latencyMs >= 0);
  assert.equal(result.trace.filter((event) => event.type === "action").length, 1);
  assert.deepEqual(
    reflectionCritiques(result).map((event) => event.approved),
    [false, false],
  );
  assert.equal(lastAnswerEvent(result)?.approved, false);
  assert.deepEqual(
    result.trace.map((event) => event.type),
    ["action", "observation", "answer", "critique", "answer", "critique", "answer"],
  );
  assert.equal(model.prompts.length, 4);
  assert.ok(model.prompts[0]?.includes("Checkout has one firing alert."));
  assert.ok(model.prompts[0]?.includes("trace observations"));
  assert.ok(model.prompts[1]?.includes("Mention the firing alert."));
  assert.ok(model.prompts[1]?.includes("Checkout has one firing alert."));
  assert.ok(model.prompts[2]?.includes("Mention the firing alert."));
  assert.ok(model.prompts[3]?.includes("State the alert count."));
});

test("reflection regeneration retains structured answer guidance", async () => {
  const model = new CapturingFakeChatModel({
    responses: [
      JSON.stringify({
        approved: false,
        feedback: "Lead with the conclusion.",
      }),
      "Checkout has one firing alert.",
    ],
  });
  const result = await withReflection(createStrategy(), {
    maxReflections: 1,
    modelFactory: () => model,
  }).run({
    input: "Summarize Checkout health.",
    maxIterations: 2,
    responseStyle: "structured",
  });

  assert.equal(result.answer, "Checkout has one firing alert.");
  assert.doesNotMatch(model.prompts[0] ?? "", /main conclusion/i);
  assert.match(model.prompts[1] ?? "", /main conclusion/i);
});

test("approved base answer is returned without regeneration and its answer event is marked approved", async () => {
  const model = new CapturingFakeChatModel({
    responses: [
      JSON.stringify({ approved: true, feedback: "Supported by the observation." }),
    ],
  });
  const result = await withReflection(createStrategy(), {
    modelFactory: () => model,
  }).run({ input: "Summarize Checkout health.", maxIterations: 2 });

  assert.equal(result.answer, "The service is healthy.");
  assert.equal(result.metrics.llmCalls, 4);
  assert.equal(model.prompts.length, 1);
  assert.equal(reflectionCritiques(result)[0]?.approved, true);
  assert.equal(lastAnswerEvent(result)?.approved, true);
});

test("zero reflections returns the base answer without constructing a reflection model", async () => {
  let factoryCalls = 0;
  const base = createResult();
  const result = await withReflection(createStrategy(base), {
    maxReflections: 0,
    modelFactory: () => {
      factoryCalls += 1;
      throw new Error("Reflection model should not be created.");
    },
  }).run({ input: "Summarize Checkout health.", maxIterations: 2 });

  assert.equal(factoryCalls, 0);
  assert.equal(result.answer, base.answer);
  assert.equal(result.metrics.llmCalls, base.metrics.llmCalls);
  assert.deepEqual(result.trace, base.trace);
});

test("invalid reflection limits are rejected", () => {
  const strategy = createStrategy();

  assert.throws(
    () => withReflection(strategy, { maxReflections: -1 }),
    /maxReflections/i,
  );
  assert.throws(
    () => withReflection(strategy, { maxReflections: 1.5 }),
    /maxReflections/i,
  );
});

test("invalid critic output is an explicit error", async () => {
  const model = new CapturingFakeChatModel({
    responses: ["not structured", "still not structured"],
  });

  await assert.rejects(
    withReflection(createStrategy(), { modelFactory: () => model }).run({
      input: "Summarize Checkout health.",
      maxIterations: 2,
    }),
    /Reflection critic.*structured output/i,
  );
});

test("rejected critic output requires actionable feedback", async () => {
  const model = new CapturingFakeChatModel({
    responses: [
      JSON.stringify({ approved: false, feedback: "   " }),
      JSON.stringify({ approved: false, feedback: "   " }),
    ],
  });

  await assert.rejects(
    withReflection(createStrategy(), { modelFactory: () => model }).run({
      input: "Summarize Checkout health.",
      maxIterations: 2,
    }),
    /Reflection critic.*structured output/i,
  );
});

test("critic model failures are propagated explicitly", async () => {
  const model = new FailingFakeChatModel({ responses: [] });

  await assert.rejects(
    withReflection(createStrategy(), { modelFactory: () => model }).run({
      input: "Summarize Checkout health.",
      maxIterations: 2,
    }),
    /Reflection critic structured-output call failed/i,
  );
});

test("empty regeneration output is an explicit error", async () => {
  const model = new CapturingFakeChatModel({
    responses: [
      JSON.stringify({ approved: false, feedback: "Use the observation." }),
      "",
    ],
  });

  await assert.rejects(
    withReflection(createStrategy(), { modelFactory: () => model }).run({
      input: "Summarize Checkout health.",
      maxIterations: 2,
    }),
    /regeneration.*empty/i,
  );
});

test("a strategy without an answer trace event gets a final approved answer event", async () => {
  const result: ReasoningResult = {
    ...createResult(),
    trace: [{ type: "observation", content: "The service is healthy." }],
  };
  const model = new CapturingFakeChatModel({
    responses: [
      JSON.stringify({ approved: true, feedback: "Supported." }),
    ],
  });

  const reflected = await withReflection(createStrategy(result), {
    modelFactory: () => model,
  }).run({ input: "Summarize Checkout health.", maxIterations: 2 });

  assert.deepEqual(
    reflected.trace
      .filter((event): event is Extract<TraceEvent, { type: "answer" }> => event.type === "answer")
      .map((event) => ({ content: event.content, approved: event.approved })),
    [{ content: result.answer, approved: true }],
  );
});

test("withReflection forwards the run context unchanged to the inner strategy", async () => {
  const received: unknown[] = [];
  const inner: ReasoningStrategy = {
    name: "react",
    async run(_input, context) {
      received.push(context);
      return createResult();
    },
  };
  const context = { extraTools: [] };
  const reflected = withReflection(inner, {
    modelFactory: () => new FakeListChatModel({ responses: [JSON.stringify({ approved: true, feedback: "" })] }),
  });

  await reflected.run({ input: "check", maxIterations: 2 }, context);

  assert.equal(received[0], context);
});

// --- 012: first-call token metrics pass through reflection ------------------------------------

function resultWithTokenMetrics(): ReasoningResult {
  return {
    ...createResult(),
    metrics: {
      llmCalls: 1,
      latencyMs: 1,
      promptTokens: 321,
      firstCallEstimate: { instructions: 5, tools: 7 },
    },
  };
}

test("reflection keeps the base promptTokens and firstCallEstimate when the critic approves", async () => {
  const model = new FakeListChatModel({
    responses: [JSON.stringify({ approved: true, feedback: "Supported." })],
  });
  const result = await withReflection(createStrategy(resultWithTokenMetrics()), {
    modelFactory: () => model,
  }).run({ input: "Summarize Checkout health.", maxIterations: 2 });

  assert.equal(result.metrics.promptTokens, 321);
  assert.deepEqual(result.metrics.firstCallEstimate, { instructions: 5, tools: 7 });
  assert.equal(result.metrics.llmCalls, 2);
});

test("reflection keeps the base token metrics after a regeneration", async () => {
  const model = new FakeListChatModel({
    responses: [
      JSON.stringify({ approved: false, feedback: "Mention the firing alert." }),
      "Checkout has one firing alert.",
    ],
  });
  const result = await withReflection(createStrategy(resultWithTokenMetrics()), {
    maxReflections: 1,
    modelFactory: () => model,
  }).run({ input: "Summarize Checkout health.", maxIterations: 2 });

  assert.equal(result.answer, "Checkout has one firing alert.");
  assert.equal(result.metrics.promptTokens, 321);
  assert.deepEqual(result.metrics.firstCallEstimate, { instructions: 5, tools: 7 });
  assert.equal(result.metrics.llmCalls, 3);
});

test("zero reflections keeps the base token metrics", async () => {
  const result = await withReflection(createStrategy(resultWithTokenMetrics()), {
    maxReflections: 0,
  }).run({ input: "Summarize Checkout health.", maxIterations: 2 });

  assert.equal(result.metrics.promptTokens, 321);
  assert.deepEqual(result.metrics.firstCallEstimate, { instructions: 5, tools: 7 });
});
