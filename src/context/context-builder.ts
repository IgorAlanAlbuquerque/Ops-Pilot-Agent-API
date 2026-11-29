import { z } from "zod";
import {
  composeInputWithHistory,
  formatHistoryBlock,
} from "../agents/conversation-history.ts";
import {
  composeInputWithSummary,
  formatSummaryBlock,
} from "../agents/conversation-summary.ts";
import {
  composeInputWithMemories,
  formatMemoriesBlock,
} from "../agents/memory-context.ts";
import type { ConversationMessage } from "../models/conversation-store.ts";
import type { RecalledMemory } from "../memory/memory-store.ts";
import { estimateTokens, truncateToTokens } from "./tokens.ts";

/**
 * The context builder (feature 014) assembles the prompt of every chat turn for every strategy,
 * applying an independent per-section limit (estimated tokens) to the sections that can grow.
 *
 * It is pure and deterministic, and it has no side effects: building the context never reads the
 * environment, never does I/O, and never changes stored messages, summaries or memories. The fixed
 * instructions and the tool definitions are owned by the strategies and never reach this module, so
 * they are never cut. The new user message is only ever appended last, verbatim.
 */

/** Per-section limits in estimated tokens (chars/4). Each is a non-negative integer. */
export interface ContextBudgets {
  summary: number;
  window: number;
  memories: number;
}

/** The spec defaults (FR-003). */
export const DEFAULT_CONTEXT_BUDGETS: Readonly<ContextBudgets> = Object.freeze({
  summary: 200,
  window: 1200,
  memories: 300,
});

/** The environment setting that overrides each limit (FR-004). */
export const CONTEXT_BUDGET_ENV: Readonly<Record<keyof ContextBudgets, string>> = Object.freeze({
  summary: "CONTEXT_BUDGET_SUMMARY",
  window: "CONTEXT_BUDGET_WINDOW",
  memories: "CONTEXT_BUDGET_MEMORIES",
});

/** The sections the builder assembles. `message` is never cut (FR-002). */
export interface ContextSections {
  /** The raw user message of the turn. */
  message: string;
  /** The stored conversation summary (feature 013), or null. */
  summary: string | null;
  /** The word-for-word messages, oldest first. */
  history: readonly ConversationMessage[];
  /** The recalled memories, in recall order (highest score first in practice). */
  memories: readonly RecalledMemory[];
}

/** What the per-section limits cut on one turn (reported in metrics.contextTrim). */
export interface ContextTrim {
  historyMessagesDropped: number;
  memoriesDropped: number;
  summaryTruncated: boolean;
}

export interface BuiltContext {
  /** The text given to the strategy as input.input: memories → summary → history → message. */
  prompt: string;
  /** The kept memories, in their original recall order. */
  memories: RecalledMemory[];
  /** The summary as sent: unchanged, shortened, or null when left out or absent. */
  summary: string | null;
  /** The kept messages: the newest unbroken run, oldest first. */
  history: ConversationMessage[];
  /** estimateTokens of each kept block and of the message, for the context breakdown. */
  estimates: { memories: number; summary: number; history: number; message: number };
  trim: ContextTrim;
}

/**
 * Pure: the summary text to send so that `formatSummaryBlock(result)` fits `budget` estimated
 * tokens (FR-007). A summary already within budget is returned unchanged. Otherwise it is shortened
 * with `truncateToTokens`; when even the header does not fit, the summary is left out (null). The
 * stored summary is never changed.
 */
export function fitSummary(summary: string | null, budget: number): string | null {
  if (!summary) {
    return null;
  }
  if (estimateTokens(formatSummaryBlock(summary)) <= budget) {
    return summary;
  }
  // The header's code points: the block minus the summary text itself.
  const headerCodePoints = [...formatSummaryBlock(summary)].length - [...summary].length;
  const allowance = budget - Math.ceil(headerCodePoints / 4);
  if (allowance <= 0) {
    return null;
  }
  const shortened = truncateToTokens(summary, allowance);
  return shortened === "" ? null : shortened;
}

/**
 * Pure: the newest unbroken run of messages whose block fits `budget` estimated tokens (FR-005).
 * Whole messages are removed from the oldest end; a message is never shortened, and the walk stops
 * at the first message that does not fit, so the kept run has no gaps.
 */
export function fitHistory(
  history: readonly ConversationMessage[],
  budget: number,
): ConversationMessage[] {
  let kept: ConversationMessage[] = [];
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const message = history[index];
    if (message === undefined) {
      continue;
    }
    const candidate = [message, ...kept];
    if (estimateTokens(formatHistoryBlock(candidate)) > budget) {
      break;
    }
    kept = candidate;
  }
  return kept;
}

/**
 * Pure: the recalled memories whose block fits `budget` estimated tokens (FR-006). Whole memories
 * are removed from the lowest relevance score up (ties: the later one in recall order first). The
 * kept memories keep their recall order and their exact wording.
 */
export function fitMemories(
  memories: readonly RecalledMemory[],
  budget: number,
): RecalledMemory[] {
  const kept = new Set(memories.map((_, index) => index));
  // Lowest score first; on a tie, the later recalled one (higher index) is removed first.
  const removalOrder = memories
    .map((entry, index) => ({ index, score: entry.score }))
    .sort((a, b) => (a.score === b.score ? b.index - a.index : a.score - b.score));
  const keptBlock = (): string =>
    formatMemoriesBlock(memories.filter((_, index) => kept.has(index)));
  for (const { index } of removalOrder) {
    if (estimateTokens(keptBlock()) <= budget) {
      break;
    }
    kept.delete(index);
  }
  return memories.filter((_, index) => kept.has(index));
}

/**
 * Pure and deterministic: applies each section's limit independently, then composes the prompt in
 * the same order the removed decorators produced (memories → summary → history → message), so a
 * turn that fits its limits yields the exact pre-feature prompt (FR-009).
 */
export function buildContext(sections: ContextSections, budgets: ContextBudgets): BuiltContext {
  const memories = fitMemories(sections.memories, budgets.memories);
  const summary = fitSummary(sections.summary, budgets.summary);
  const history = fitHistory(sections.history, budgets.window);

  const prompt = composeInputWithMemories(
    composeInputWithSummary(composeInputWithHistory(sections.message, history), summary),
    memories,
  );

  const summaryExisted = typeof sections.summary === "string" && sections.summary.length > 0;
  return {
    prompt,
    memories,
    summary,
    history,
    estimates: {
      memories: estimateTokens(formatMemoriesBlock(memories)),
      summary: estimateTokens(formatSummaryBlock(summary)),
      history: estimateTokens(formatHistoryBlock(history)),
      message: estimateTokens(sections.message),
    },
    trim: {
      historyMessagesDropped: sections.history.length - history.length,
      memoriesDropped: sections.memories.length - memories.length,
      summaryTruncated: summaryExisted && summary !== sections.summary,
    },
  };
}

/** A non-negative, safe integer written as plain decimal digits; `0` is valid (FR-004). */
const budgetValueSchema = z
  .string()
  .trim()
  .regex(/^\d+$/)
  .transform((value) => Number(value))
  .refine((value) => Number.isSafeInteger(value));

/**
 * Reads the per-section limits from the environment (FR-004). Never throws: a missing or blank
 * setting uses its default silently, and an invalid one uses its default and calls `warn` once,
 * naming the setting and the default but never the invalid value or any conversation content.
 */
export function readContextBudgets(
  env: Readonly<Record<string, string | undefined>>,
  warn: (message: string) => void = console.error,
): ContextBudgets {
  const readOne = (key: keyof ContextBudgets): number => {
    const name = CONTEXT_BUDGET_ENV[key];
    const fallback = DEFAULT_CONTEXT_BUDGETS[key];
    const raw = env[name];
    if (raw === undefined || raw.trim() === "") {
      return fallback;
    }
    const parsed = budgetValueSchema.safeParse(raw);
    if (parsed.success) {
      return parsed.data;
    }
    warn(`${name} is not a non-negative integer; using the default ${fallback}.`);
    return fallback;
  };
  return {
    summary: readOne("summary"),
    window: readOne("window"),
    memories: readOne("memories"),
  };
}
