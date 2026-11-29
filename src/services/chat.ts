import { withConversationHistory } from "../agents/conversation-history.ts";
import { withReflection } from "../agents/reflection.ts";
import type { ReflectionOptions } from "../agents/reflection.ts";
import type { StrategyRegistry } from "../agents/index.ts";
import type { ReasoningMetrics, ReasoningResult } from "../agents/types.ts";
import type { ConversationStore } from "../models/conversation-store.ts";

/** Stored messages (not exchanges) given to the assistant as context. */
export const HISTORY_LIMIT = 12;

export interface ChatRequest {
  message: string;
  strategy: string;
  reflect: boolean;
  conversationId?: string;
}

export interface ChatRunOptions {
  /** Aborted when the HTTP deadline fires; an aborted turn is never stored. */
  signal?: AbortSignal;
}

export interface ChatResult extends ReasoningResult {
  conversationId: string;
  metrics: ReasoningMetrics & { historyMessages: number };
}

export interface ChatService {
  run(request: ChatRequest, options?: ChatRunOptions): Promise<ChatResult>;
}

export interface ChatServiceDependencies {
  strategies: StrategyRegistry;
  conversations: ConversationStore;
  reflectionOptions?: ReflectionOptions;
}

export class UnknownStrategyError extends Error {
  constructor(readonly strategy: string) {
    super(`Unknown strategy: ${strategy}`);
    this.name = "UnknownStrategyError";
  }
}

export class ConversationNotFoundError extends Error {
  constructor(readonly conversationId: string) {
    super(`Conversation not found: ${conversationId}`);
    this.name = "ConversationNotFoundError";
  }
}

export function createChatService(
  dependencies: ChatServiceDependencies,
): ChatService {
  const { conversations } = dependencies;
  return {
    async run(request, options = {}) {
      const baseStrategy = dependencies.strategies.get(request.strategy);
      if (!baseStrategy) {
        throw new UnknownStrategyError(request.strategy);
      }
      if (request.conversationId !== undefined && !(await conversations.exists(request.conversationId))) {
        throw new ConversationNotFoundError(request.conversationId);
      }

      // History is read before the new message is stored, so it never includes the current turn.
      const history = request.conversationId
        ? await conversations.lastMessages(request.conversationId, HISTORY_LIMIT)
        : [];
      const strategy = withConversationHistory(
        request.reflect
          ? withReflection(baseStrategy, dependencies.reflectionOptions)
          : baseStrategy,
        history,
      );
      const result = await strategy.run({
        input: request.message,
        maxIterations: 10,
        responseStyle: "structured",
      });

      // Persist only completed turns. A failed run has already thrown; a timed-out one (the HTTP
      // deadline already answered 504) is rejected here before anything is created or stored.
      options.signal?.throwIfAborted();
      // A new conversation is created only now, so failures never leave empty conversations.
      const conversationId = request.conversationId ?? (await conversations.create()).id;
      await conversations.append(
        conversationId,
        { role: "user", content: request.message },
        { role: "assistant", content: result.answer },
      );

      return {
        ...result,
        conversationId,
        metrics: { ...result.metrics, historyMessages: history.length },
      };
    },
  };
}
