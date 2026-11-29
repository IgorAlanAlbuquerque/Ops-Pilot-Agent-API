import { formatHistoryBlock, withConversationHistory } from "../agents/conversation-history.ts";
import { formatMemoriesBlock, withRecalledMemories } from "../agents/memory-context.ts";
import { withReflection } from "../agents/reflection.ts";
import type { ReflectionOptions } from "../agents/reflection.ts";
import type { StrategyRegistry } from "../agents/index.ts";
import type { ReasoningMetrics, ReasoningResult } from "../agents/types.ts";
import type { LearningReflector } from "../memory/learning-reflector.ts";
import type { MemoryStore, RecalledMemory } from "../memory/memory-store.ts";
import { createMemoryTools } from "../memory/memory-tools.ts";
import type { ConversationMessage, ConversationStore } from "../models/conversation-store.ts";
import {
  buildContextBreakdown,
  estimateTokens,
  type ContextBreakdown,
  type ContextSources,
} from "../context/tokens.ts";

/** Stored messages (not exchanges) given to the assistant as context. */
export const HISTORY_LIMIT = 12;

export interface ChatRequest {
  message: string;
  strategy: string;
  reflect: boolean;
  conversationId?: string;
  /** Enables per-user semantic memory for this request (recall + memory tools). */
  userId?: string;
}

export interface ChatRunOptions {
  /** Aborted when the HTTP deadline fires; an aborted turn is never stored. */
  signal?: AbortSignal;
}

export interface ChatResult extends ReasoningResult {
  conversationId: string;
  metrics: ReasoningMetrics & {
    historyMessages: number;
    recalledMemories: number;
    /** Real prompt tokens of the turn's first model call, or null (feature 012). */
    promptTokens: number | null;
    /** chars/4 estimate of the assembled context, by source (feature 012). */
    contextBreakdown: ContextBreakdown;
  };
}

export interface ChatService {
  run(request: ChatRequest, options?: ChatRunOptions): Promise<ChatResult>;
}

export interface ChatServiceDependencies {
  strategies: StrategyRegistry;
  conversations: ConversationStore;
  /** Optional: without it, requests with userId simply run without memory. */
  memories?: MemoryStore;
  /** Optional: learns durable facts from the user's message in the background after each turn. */
  reflector?: LearningReflector;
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

function validEstimate(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

/**
 * The estimated breakdown of the assembled context (feature 012). The strategy reports its first
 * call's fixed parts; the blocks this service composed are estimated here from their exact text.
 * Measurement never fails a turn (FR-009): invalid or failing entries fall back to 0.
 */
function contextBreakdownFor(
  firstCallEstimate: ReasoningMetrics["firstCallEstimate"],
  recalled: readonly RecalledMemory[],
  history: readonly ConversationMessage[],
  message: string,
): ContextBreakdown {
  const sources: ContextSources = { instructions: 0, tools: 0, memories: 0, history: 0, message: 0 };
  try {
    sources.instructions = validEstimate(firstCallEstimate?.instructions);
    sources.tools = validEstimate(firstCallEstimate?.tools);
    sources.memories = estimateTokens(formatMemoriesBlock(recalled));
    sources.history = estimateTokens(formatHistoryBlock(history));
    sources.message = estimateTokens(message);
  } catch {
    // No prompt content in the log; the entries computed so far are kept.
    console.error("Context breakdown failed.");
  }
  return buildContextBreakdown(sources);
}

export function createChatService(
  dependencies: ChatServiceDependencies,
): ChatService {
  const { conversations, memories, reflector } = dependencies;

  /**
   * Background learning (feature 011): fire-and-forget, after the turn is stored. Never awaited and
   * guarded, so even a misbehaving reflector cannot change or fail the response.
   */
  function scheduleLearning(userId: string, message: string): void {
    if (!memories || !reflector) {
      return;
    }
    try {
      reflector.schedule(userId, message);
    } catch (error) {
      console.error("Learning reflection could not be scheduled.", error);
    }
  }

  /** Memory must never fail a turn: on any error, log it and answer without memory (FR-011). */
  async function safeRecall(userId: string, message: string): Promise<RecalledMemory[]> {
    if (!memories) {
      return [];
    }
    try {
      return await memories.recall(userId, message);
    } catch (error) {
      console.error("Memory recall failed.", error);
      return [];
    }
  }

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
      // Recall uses the raw message (not the composed prompt) and only runs for a known user.
      const recalled = request.userId !== undefined ? await safeRecall(request.userId, request.message) : [];
      // Memory tools are bound to this request's user by the server; the model never chooses it.
      const runContext =
        request.userId !== undefined && memories !== undefined
          ? { extraTools: createMemoryTools(memories, request.userId) }
          : undefined;

      // Composition order of the final prompt: memories → recent history → new message.
      const core = request.reflect
        ? withReflection(baseStrategy, dependencies.reflectionOptions)
        : baseStrategy;
      const strategy = withConversationHistory(withRecalledMemories(core, recalled), history);
      const input = { input: request.message, maxIterations: 10, responseStyle: "structured" as const };
      const result = await strategy.run(input, runContext);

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
      // Only completed, non-aborted turns reach this point (FR-008); only the raw user message is
      // reflected on — never the answer or the composed prompt (FR-001).
      // A turn that forgot something must not be learned from, or the reflector could re-learn the
      // very fact the user just asked to forget (observed in the manual run).
      const forgotThisTurn = result.trace.some(
        (event) => event.type === "action" && event.tool === "forget_preference",
      );
      if (request.userId !== undefined && !forgotThisTurn) {
        scheduleLearning(request.userId, request.message);
      }

      // The strategy-internal estimate is folded into the breakdown, not exposed on its own.
      const { firstCallEstimate, ...strategyMetrics } = result.metrics;
      return {
        ...result,
        conversationId,
        metrics: {
          ...strategyMetrics,
          historyMessages: history.length,
          recalledMemories: recalled.length,
          promptTokens: result.metrics.promptTokens ?? null,
          contextBreakdown: contextBreakdownFor(firstCallEstimate, recalled, history, request.message),
        },
      };
    },
  };
}
