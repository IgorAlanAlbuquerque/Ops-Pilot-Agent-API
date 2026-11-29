import type { ConversationMessage } from "../models/conversation-store.ts";
import { SUMMARY_TOKEN_BUDGET } from "../models/conversation-store.ts";
import type { ReasoningStrategy } from "./types.ts";

export { SUMMARY_TOKEN_BUDGET };

/** Stored messages given to the assistant word for word, newest end of the conversation. */
export const RECENT_WINDOW = 8;
/** Messages folded into the summary in one summarizer call (feature 013, FR-003). */
export const SUMMARY_BATCH = 8;

const SUMMARY_HEADER = "Resumo da conversa anterior (mensagens mais antigas, já resumidas):";

export interface HistoryPlan {
  /** The oldest messages to fold into the summary now, or null when no batch is due. */
  batch: ConversationMessage[] | null;
  /** The messages to send word for word, oldest first. */
  verbatim: ConversationMessage[];
}

/**
 * Pure: splits the messages that the summary does not cover yet, oldest first. A batch is due only
 * when at least `batch` of them have left the recent window (FR-003). Every message ends up in
 * exactly one of `batch` and `verbatim`, so nothing is ever dropped from the context (FR-001).
 */
export function planHistory(
  unsummarized: readonly ConversationMessage[],
  options: { window?: number; batch?: number } = {},
): HistoryPlan {
  const window = options.window ?? RECENT_WINDOW;
  const size = options.batch ?? SUMMARY_BATCH;
  if (unsummarized.length - window < size) {
    return { batch: null, verbatim: [...unsummarized] };
  }
  return { batch: unsummarized.slice(0, size), verbatim: unsummarized.slice(size) };
}

/**
 * Pure: the summary block exactly as it is sent to the model (also estimated in the context
 * breakdown). No summary gives "".
 */
export function formatSummaryBlock(summary: string | null): string {
  if (!summary) {
    return "";
  }
  return `${SUMMARY_HEADER}\n${summary}`;
}

/** Pure: prepends the summary block to the input. Without a summary the input is unchanged. */
export function composeInputWithSummary(input: string, summary: string | null): string {
  if (!summary) {
    return input;
  }
  return `${formatSummaryBlock(summary)}\n\n${input}`;
}

/**
 * Decorator (like withConversationHistory): adds the summary by composition, so ReAct,
 * Plan-and-Execute and Reflection need no summary-specific changes (FR-006).
 */
export function withConversationSummary(
  strategy: ReasoningStrategy,
  summary: string | null,
): ReasoningStrategy {
  return {
    name: strategy.name,
    run(input, context) {
      return strategy.run({ ...input, input: composeInputWithSummary(input.input, summary) }, context);
    },
  };
}
