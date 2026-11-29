import assert from "node:assert/strict";
import test from "node:test";
import type { ConversationMessage } from "../models/conversation-store.ts";
import { composeInputWithHistory, formatHistoryBlock } from "./conversation-history.ts";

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
