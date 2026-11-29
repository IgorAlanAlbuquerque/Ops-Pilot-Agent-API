import type { ConversationMessage } from "../models/conversation-store.ts";

const HISTORY_HEADER = "Histórico recente da conversa (do mais antigo para o mais recente):";
const NEW_MESSAGE_HEADER = "Nova mensagem do usuário:";
const ROLE_LABEL = { user: "Usuário", assistant: "Assistente" } as const;

/**
 * Pure: the history block exactly as it is sent to the model, including the "new message" header
 * (also estimated in the context breakdown, feature 012). An empty history gives "".
 */
export function formatHistoryBlock(history: readonly ConversationMessage[]): string {
  if (history.length === 0) {
    return "";
  }
  const lines = history.map((entry) => `${ROLE_LABEL[entry.role]}: ${entry.content}`);
  return [HISTORY_HEADER, ...lines, "", NEW_MESSAGE_HEADER].join("\n");
}

/**
 * Pure: prepends the conversation history to the new message. An empty history returns the message
 * unchanged, so a new conversation behaves exactly like a stateless request. Used by the context
 * builder (feature 014) to compose the recent-history section.
 */
export function composeInputWithHistory(
  message: string,
  history: readonly ConversationMessage[],
): string {
  if (history.length === 0) {
    return message;
  }
  return `${formatHistoryBlock(history)}\n${message}`;
}
