import assert from "node:assert/strict";
import test from "node:test";
import type { ConversationMessage } from "../models/conversation-store.ts";
import {
  composeInputWithSummary,
  formatSummaryBlock,
  planHistory,
  RECENT_WINDOW,
  SUMMARY_BATCH,
  withConversationSummary,
} from "./conversation-summary.ts";
import type { ReasoningInput, ReasoningResult, ReasoningStrategy } from "./types.ts";

function messages(count: number): ConversationMessage[] {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    conversationId: "c1",
    role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
    content: `m${index + 1}`,
    createdAt: new Date(0),
  }));
}

test("the window and the batch are both 8", () => {
  assert.equal(RECENT_WINDOW, 8);
  assert.equal(SUMMARY_BATCH, 8);
});

test("planHistory asks for no batch while the backlog is below window + batch", () => {
  for (const count of [0, 1, 5, 8, 12, 15]) {
    const all = messages(count);
    const plan = planHistory(all);
    assert.equal(plan.batch, null, `count ${count}`);
    assert.deepEqual(plan.verbatim, all, `count ${count}`);
  }
});

test("planHistory folds the oldest 8 once 16 messages are unsummarized", () => {
  const sixteen = planHistory(messages(16));
  assert.deepEqual(
    sixteen.batch?.map((message) => message.content),
    ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8"],
  );
  assert.deepEqual(
    sixteen.verbatim.map((message) => message.content),
    ["m9", "m10", "m11", "m12", "m13", "m14", "m15", "m16"],
  );

  // Only ever one batch per turn: 20 unsummarized messages still fold exactly 8.
  const twenty = planHistory(messages(20));
  assert.equal(twenty.batch?.length, 8);
  assert.equal(twenty.verbatim.length, 12);
});

test("planHistory never drops or reorders a message", () => {
  for (const count of [0, 7, 16, 17, 40]) {
    const all = messages(count);
    const plan = planHistory(all);
    assert.deepEqual([...(plan.batch ?? []), ...plan.verbatim], all, `count ${count}`);
  }
});

test("formatSummaryBlock labels the summary and is empty without one", () => {
  assert.equal(formatSummaryBlock(null), "");
  assert.equal(formatSummaryBlock(""), "");
  const block = formatSummaryBlock("Decisões: congelar deploys.");
  assert.ok(block.includes("Decisões: congelar deploys."));
  assert.ok(block.split("\n").length >= 2, "has a header line");
  assert.ok(block.toLowerCase().includes("resumo"));
});

test("composeInputWithSummary puts the summary before the input, or changes nothing", () => {
  assert.equal(composeInputWithSummary("nova mensagem", null), "nova mensagem");
  assert.equal(composeInputWithSummary("nova mensagem", ""), "nova mensagem");

  const composed = composeInputWithSummary("nova mensagem", "Fatos: INC-42 aberto.");
  assert.ok(composed.indexOf("INC-42") < composed.indexOf("nova mensagem"));
  assert.ok(composed.endsWith("nova mensagem"));
  assert.ok(composed.startsWith(formatSummaryBlock("Fatos: INC-42 aberto.")));
});

function capturing(): ReasoningStrategy & { inputs: string[] } {
  const inputs: string[] = [];
  return {
    name: "react",
    inputs,
    async run(input: ReasoningInput): Promise<ReasoningResult> {
      inputs.push(input.input);
      return { answer: "ok", trace: [], metrics: { llmCalls: 1, latencyMs: 1 } };
    },
  };
}

test("withConversationSummary composes the input and keeps the strategy name", async () => {
  const strategy = capturing();
  const decorated = withConversationSummary(strategy, "Pendências: confirmar provedor.");
  assert.equal(decorated.name, "react");

  await decorated.run({ input: "e agora?", maxIterations: 10, responseStyle: "structured" });
  assert.equal(strategy.inputs[0], composeInputWithSummary("e agora?", "Pendências: confirmar provedor."));

  const untouched = capturing();
  await withConversationSummary(untouched, null).run({
    input: "e agora?",
    maxIterations: 10,
    responseStyle: "structured",
  });
  assert.equal(untouched.inputs[0], "e agora?");
});
