import assert from "node:assert/strict";
import test from "node:test";
import type { ConversationMessage } from "../models/conversation-store.ts";
import { composeInputWithHistory, formatHistoryBlock, withConversationHistory } from "./conversation-history.ts";
import type { ReasoningInput, ReasoningResult, ReasoningStrategy } from "./types.ts";

function message(id: number, role: ConversationMessage["role"], content: string): ConversationMessage {
  return { id, conversationId: "c", role, content, createdAt: new Date(0) };
}

test("an empty history leaves the message unchanged", () => {
  assert.equal(composeInputWithHistory("oi", []), "oi");
});

test("history is composed oldest first with role labels before the new message", () => {
  const composed = composeInputWithHistory("Q2", [message(1, "user", "Q1"), message(2, "assistant", "A1")]);
  assert.equal(
    composed,
    "Histórico recente da conversa (do mais antigo para o mais recente):\nUsuário: Q1\nAssistente: A1\n\nNova mensagem do usuário:\nQ2",
  );
});

test("withConversationHistory forwards the composed input and returns the result unchanged", async () => {
  const received: ReasoningInput[] = [];
  const result: ReasoningResult = {
    answer: "ok",
    trace: [{ type: "answer", content: "ok" }],
    metrics: { llmCalls: 3, latencyMs: 7 },
  };
  const inner: ReasoningStrategy = {
    name: "react",
    async run(input) {
      received.push(input);
      return result;
    },
  };

  const wrapped = withConversationHistory(inner, [message(1, "user", "Q1")]);
  const output = await wrapped.run({ input: "Q2", maxIterations: 10, responseStyle: "structured" });

  assert.equal(wrapped.name, "react");
  assert.equal(output, result);
  assert.deepEqual(received, [
    {
      input: "Histórico recente da conversa (do mais antigo para o mais recente):\nUsuário: Q1\n\nNova mensagem do usuário:\nQ2",
      maxIterations: 10,
      responseStyle: "structured",
    },
  ]);
});

test("withConversationHistory forwards the run context unchanged", async () => {
  const received: unknown[] = [];
  const inner: ReasoningStrategy = {
    name: "react",
    async run(_input, context) {
      received.push(context);
      return { answer: "ok", trace: [], metrics: { llmCalls: 1, latencyMs: 1 } };
    },
  };
  const context = { extraTools: [] };
  await withConversationHistory(inner, [message(1, "user", "Q1")]).run(
    { input: "Q2", maxIterations: 2, responseStyle: "plain" },
    context,
  );
  assert.equal(received[0], context);
});

// --- 012: the history block on its own, for the context breakdown ----------------------------

test("formatHistoryBlock is empty without history and is exactly the block composed before the message", () => {
  const history = [message(1, "user", "Q1"), message(2, "assistant", "A1")];
  assert.equal(formatHistoryBlock([]), "");
  assert.equal(
    formatHistoryBlock(history),
    "Histórico recente da conversa (do mais antigo para o mais recente):\nUsuário: Q1\nAssistente: A1\n\nNova mensagem do usuário:",
  );
  assert.equal(composeInputWithHistory("Q2", history), `${formatHistoryBlock(history)}\nQ2`);
});
