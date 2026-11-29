import type { ConversationMessage } from "../models/conversation-store.ts";
import type { ReasoningStrategy } from "./types.ts";

const HISTORY_HEADER = "Histórico recente da conversa (do mais antigo para o mais recente):";
const NEW_MESSAGE_HEADER = "Nova mensagem do usuário:";
const ROLE_LABEL = { user: "Usuário", assistant: "Assistente" } as const;

/**
 * Pure: prepends the conversation history to the new message. An empty history returns the message
 * unchanged, so a new conversation behaves exactly like a stateless request.
 */
export function composeInputWithHistory(
  message: string,
  history: readonly ConversationMessage[],
): string {
  if (history.length === 0) {
    return message;
  }
  const lines = history.map((entry) => `${ROLE_LABEL[entry.role]}: ${entry.content}`);
  return [HISTORY_HEADER, ...lines, "", NEW_MESSAGE_HEADER, message].join("\n");
}

/**
 * Decorator (like withReflection): adds history by composition, so ReAct, Plan-and-Execute and
 * Reflection need no history-specific changes.
 */
export function withConversationHistory(
  strategy: ReasoningStrategy,
  history: readonly ConversationMessage[],
): ReasoningStrategy {
  return {
    name: strategy.name,
    run(input, context) {
      return strategy.run({ ...input, input: composeInputWithHistory(input.input, history) }, context);
    },
  };
}
