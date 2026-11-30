import {
  planHistory,
  RECENT_WINDOW,
  SUMMARY_TOKEN_BUDGET,
} from "../agents/conversation-summary.ts";
import type { HistorySummarizer } from "../agents/history-summarizer.ts";
import { ModelUnavailableError } from "../agents/model.ts";
import type { ReflectionOptions } from "../agents/reflection.ts";
import type { StrategyRegistry } from "../agents/index.ts";
import {
  runProductionTurn,
  UnknownStrategyError,
  type PreparedContext,
  type ResponseInput,
} from "../agents/production-graph.ts";
import type { StrategyRouter } from "../agents/strategy-router.ts";
import type {
  ChatTraceEvent,
  ReasoningMetrics,
  ReasoningResult,
  SummarizeTraceEvent,
} from "../agents/types.ts";
import type { LearningReflector } from "../memory/learning-reflector.ts";
import type { MemoryStore, RecalledMemory } from "../memory/memory-store.ts";
import { createMemoryTools } from "../memory/memory-tools.ts";
import type { ConversationMessage, ConversationStore } from "../models/conversation-store.ts";
import {
  buildContextBreakdown,
  truncateToTokens,
  type ContextBreakdown,
  type ContextSources,
} from "../context/tokens.ts";
import {
  buildContext,
  DEFAULT_CONTEXT_BUDGETS,
  type BuiltContext,
  type ContextBudgets,
  type ContextTrim,
} from "../context/context-builder.ts";

export interface ChatRequest {
  message: string;
  /** Optional override (feature 015): when given, the router makes no model call. */
  strategy?: string;
  reflect: boolean;
  conversationId?: string;
  /** Enables per-user semantic memory for this request (recall + memory tools). */
  userId?: string;
}

export interface ChatRunOptions {
  /** Aborted when the HTTP deadline fires; an aborted turn is never stored. */
  signal?: AbortSignal;
}

export interface ChatResult extends Omit<ReasoningResult, "trace"> {
  conversationId: string;
  /**
   * The turn's trace, every event tagged with its `node` (feature 015): the `context` summarize
   * event (if any), then the `router` route event, then the strategy's events. A reserve takeover
   * adds a `fallback` event at the start of its node's segment (feature 016).
   */
  trace: ChatTraceEvent[];
  metrics: ReasoningMetrics & {
    historyMessages: number;
    recalledMemories: number;
    /** The configured id of the model that answered, or null (feature 016). */
    modelUsed: string | null;
    /** Real prompt tokens of the turn's first model call, or null (feature 012). */
    promptTokens: number | null;
    /** chars/4 estimate of the assembled context, by source (feature 012). */
    contextBreakdown: ContextBreakdown;
    /** What the per-section limits cut on this turn (feature 014). */
    contextTrim: ContextTrim;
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
  /** Optional: without it, no summary is produced and only the recent window is sent. */
  summarizer?: HistorySummarizer;
  reflectionOptions?: ReflectionOptions;
  /** Per-section context limits (feature 014); defaults to DEFAULT_CONTEXT_BUDGETS. */
  contextBudgets?: ContextBudgets;
  /** Chooses the strategy when the request names none (feature 015); without it, routes to react. */
  router?: StrategyRouter;
}

// Thrown by the graph's override resolution; re-exported so the HTTP edge keeps mapping it to 422.
export { UnknownStrategyError };
// Thrown by the model factory when every model is exhausted; re-exported so the HTTP edge maps it
// to 503 without importing from `src/agents/` (feature 016).
export { ModelUnavailableError };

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
 * call's fixed parts; the builder reports the estimates of the kept blocks (feature 014).
 * Measurement never fails a turn (FR-009): invalid or failing entries fall back to 0.
 */
function contextBreakdownFor(
  firstCallEstimate: ReasoningMetrics["firstCallEstimate"],
  estimates: BuiltContext["estimates"],
): ContextBreakdown {
  const sources: ContextSources = {
    instructions: 0,
    tools: 0,
    memories: 0,
    summary: 0,
    history: 0,
    message: 0,
  };
  try {
    sources.instructions = validEstimate(firstCallEstimate?.instructions);
    sources.tools = validEstimate(firstCallEstimate?.tools);
    sources.memories = validEstimate(estimates.memories);
    sources.summary = validEstimate(estimates.summary);
    sources.history = validEstimate(estimates.history);
    sources.message = validEstimate(estimates.message);
  } catch {
    // No prompt content in the log; the entries computed so far are kept.
    console.error("Context breakdown failed.");
  }
  return buildContextBreakdown(sources);
}

/** Opaque payload the context node threads through the graph to the response node (feature 015). */
interface ChatContextExtra {
  built: BuiltContext;
}

/** The conversation context of one turn: the summary to send plus the word-for-word messages. */
interface HistoryContext {
  summary: string | null;
  verbatim: ConversationMessage[];
  /** Set only when this turn stored a new summary (FR-007). */
  event?: SummarizeTraceEvent;
  /** Summarizer calls attempted on this turn, including the failed ones (FR-008). */
  summarizerCalls: number;
}

export function createChatService(
  dependencies: ChatServiceDependencies,
): ChatService {
  const { conversations, memories, reflector, summarizer } = dependencies;
  const contextBudgets = dependencies.contextBudgets ?? DEFAULT_CONTEXT_BUDGETS;

  /**
   * Loads the conversation context and, when a full batch has left the recent window, folds that
   * batch into the persisted summary (feature 013). Without a summarizer only the recent window is
   * sent, so the context stays bounded.
   */
  async function buildHistory(
    conversationId: string,
    signal: AbortSignal | undefined,
  ): Promise<HistoryContext> {
    const stored = await conversations.summary(conversationId);
    const unsummarized = await conversations.messagesAfter(
      conversationId,
      stored?.coveredUntilMessageId ?? 0,
    );
    if (!summarizer) {
      return {
        summary: stored?.content ?? null,
        verbatim: unsummarized.slice(-RECENT_WINDOW),
        summarizerCalls: 0,
      };
    }

    const plan = planHistory(unsummarized);
    const batch = plan.batch;
    if (!batch) {
      return { summary: stored?.content ?? null, verbatim: plan.verbatim, summarizerCalls: 0 };
    }

    try {
      // One call per batch, merging the previous summary with it (FR-003, FR-004).
      const merged = await summarizer.summarize(
        { previous: stored?.content ?? null, messages: batch },
        { signal },
      );
      const content = truncateToTokens(merged, SUMMARY_TOKEN_BUDGET);
      if (content === "") {
        throw new Error("The summarizer returned a blank summary.");
      }
      const coveredCount = (stored?.coveredCount ?? 0) + batch.length;
      const saved = await conversations.saveSummary(conversationId, {
        content,
        coveredCount,
        coveredUntilMessageId: batch[batch.length - 1]?.id ?? 0,
      });
      if (!saved) {
        // Another turn stored an equal or newer summary first (FR-011). Reload, so the summary and
        // the verbatim messages still partition the conversation, and claim no event.
        return { ...(await reloadHistory(conversationId)), summarizerCalls: 1 };
      }
      return {
        summary: content,
        verbatim: plan.verbatim,
        event: {
          type: "summarize",
          coveredMessages: coveredCount,
          summarizedMessages: batch.length,
          content,
        },
        summarizerCalls: 1,
      };
    } catch (error) {
      // Summarization never fails a turn (FR-010): keep the previous summary, send every
      // unsummarized message word for word, and retry the same batch on a later turn. The log
      // carries no conversation content.
      console.error("History summarization failed.", error);
      return { summary: stored?.content ?? null, verbatim: [...unsummarized], summarizerCalls: 1 };
    }
  }

  /** Reads the summary and the messages it does not cover, with no summarization. */
  async function reloadHistory(conversationId: string): Promise<HistoryContext> {
    const stored = await conversations.summary(conversationId);
    const unsummarized = await conversations.messagesAfter(
      conversationId,
      stored?.coveredUntilMessageId ?? 0,
    );
    return { summary: stored?.content ?? null, verbatim: unsummarized, summarizerCalls: 0 };
  }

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

  /**
   * The graph's `context` node (feature 015): the old head of `run`, unchanged. It loads history
   * (summarizing when due), recalls memories, binds the per-user memory tools, and builds the
   * prompt (feature 014). The rejection of an unknown `conversationId` lives here, so an unknown
   * `strategy` (resolved before this node) still takes precedence, as it did before.
   */
  async function prepareContext(
    request: ChatRequest,
    signal: AbortSignal | undefined,
  ): Promise<PreparedContext<ChatContextExtra>> {
    if (request.conversationId !== undefined && !(await conversations.exists(request.conversationId))) {
      throw new ConversationNotFoundError(request.conversationId);
    }
    // History is read before the new message is stored, so it never includes the current turn.
    const {
      summary,
      verbatim: history,
      event: summarizeEvent,
      summarizerCalls,
    }: HistoryContext = request.conversationId
      ? await buildHistory(request.conversationId, signal)
      : { summary: null, verbatim: [], summarizerCalls: 0 };
    // Recall uses the raw message (not the composed prompt) and only runs for a known user.
    const recalled = request.userId !== undefined ? await safeRecall(request.userId, request.message) : [];
    // Memory tools are bound to this request's user by the server; the model never chooses it.
    const runContext =
      request.userId !== undefined && memories !== undefined
        ? { extraTools: createMemoryTools(memories, request.userId) }
        : undefined;
    // The context builder (feature 014) assembles the final prompt in the order
    // memories → summary → recent history → new message, and applies each section's limit. Every
    // route runs on the same built prompt, so the limits are the same for all of them.
    const built = buildContext(
      { message: request.message, summary, history, memories: recalled },
      contextBudgets,
    );
    return {
      prompt: built.prompt,
      runContext,
      // The summarize event belongs to the context step and comes first in the trace (FR-007).
      events: summarizeEvent ? [{ ...summarizeEvent, node: "context" }] : [],
      llmCalls: summarizerCalls,
      extra: { built },
    };
  }

  /**
   * The graph's `response` node (feature 015): the old tail of `run`, unchanged. It stores the
   * completed turn, schedules learning, and assembles the result and metrics.
   */
  async function buildResponse(
    input: ResponseInput<ChatRequest, ChatContextExtra>,
    signal: AbortSignal | undefined,
  ): Promise<ChatResult> {
    const { request, outcome, prepared } = input;
    // Persist only completed turns. A failed run has already thrown; a timed-out one (the HTTP
    // deadline already answered 504) is rejected here before anything is created or stored.
    signal?.throwIfAborted();
    // A new conversation is created only now, so failures never leave empty conversations.
    const conversationId = request.conversationId ?? (await conversations.create()).id;
    await conversations.append(
      conversationId,
      { role: "user", content: request.message },
      { role: "assistant", content: outcome.answer },
    );
    // Only completed, non-aborted turns reach this point; only the raw user message is reflected on.
    // A turn that forgot something must not be learned from, or the reflector could re-learn the
    // very fact the user just asked to forget (observed in the manual run).
    const forgotThisTurn = outcome.trace.some(
      (event) => event.type === "action" && event.tool === "forget_preference",
    );
    if (request.userId !== undefined && !forgotThisTurn) {
      scheduleLearning(request.userId, request.message);
    }

    const built = prepared.extra.built;
    // The strategy-internal estimate is folded into the breakdown, not exposed on its own.
    const { firstCallEstimate, ...strategyMetrics } = outcome.metrics;
    return {
      answer: outcome.answer,
      conversationId,
      trace: input.trace,
      metrics: {
        ...strategyMetrics,
        // Strategy + summarizer + router calls (feature 015).
        llmCalls: input.llmCalls,
        // The kept counts: what the per-section limits actually sent (feature 014).
        historyMessages: built.history.length,
        recalledMemories: built.memories.length,
        // The model that produced the answer: the primary, or the reserve after a failover (016).
        modelUsed: input.modelUsed,
        promptTokens: outcome.metrics.promptTokens ?? null,
        contextBreakdown: contextBreakdownFor(firstCallEstimate, built.estimates),
        contextTrim: built.trim,
      },
    };
  }

  return {
    async run(request, options = {}) {
      // The whole turn runs through the production graph: context → router → strategy → response
      // (feature 015). Override resolution (an unknown strategy → UnknownStrategyError) happens
      // first inside the graph, before the context node checks the conversation id.
      return runProductionTurn<ChatRequest, ChatResult, ChatContextExtra>(
        {
          strategies: dependencies.strategies,
          router: dependencies.router,
          reflectionOptions: dependencies.reflectionOptions,
          context: prepareContext,
          response: buildResponse,
        },
        request,
        { signal: options.signal },
      );
    },
  };
}
