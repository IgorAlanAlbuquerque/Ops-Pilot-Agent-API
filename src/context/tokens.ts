import { BaseCallbackHandler } from "@langchain/core/callbacks/base";
import type { LLMResult } from "@langchain/core/outputs";
import type { StructuredToolInterface } from "@langchain/core/tools";
import { convertToOpenAITool } from "@langchain/core/utils/function_calling";

/** The single estimation rule of the project (feature 012, FR-001). */
export const CHARS_PER_TOKEN = 4;

/**
 * Pure, deterministic estimate: Unicode code points / 4, rounded down. Code points (not UTF-16
 * units, not bytes) so it matches `wc -m` under a UTF-8 locale in scripts/conversa-longa.sh.
 */
export function estimateTokens(text: string): number {
  return Math.floor([...text].length / CHARS_PER_TOKEN);
}

/**
 * Pure: the trimmed text, cut so that `estimateTokens(result) <= maxTokens` (feature 013, FR-005).
 * A text already within budget is only trimmed. A longer one keeps `maxTokens * 4 - 1` code points,
 * cut back to the last whitespace in the final 20% when there is one, plus an ellipsis.
 */
export function truncateToTokens(text: string, maxTokens: number): string {
  const trimmed = text.trim();
  if (maxTokens <= 0) {
    return "";
  }
  if (estimateTokens(trimmed) <= maxTokens) {
    return trimmed;
  }
  // The ellipsis is one code point, so the budget leaves maxTokens * 4 - 1 for the text itself.
  const limit = maxTokens * CHARS_PER_TOKEN - 1;
  const kept = [...trimmed].slice(0, limit);
  const threshold = Math.floor(limit * 0.8);
  let cut = kept.length;
  for (let index = kept.length - 1; index >= threshold; index -= 1) {
    if (/\s/u.test(kept[index] ?? "")) {
      cut = index;
      break;
    }
  }
  return `${kept.slice(0, cut).join("").trimEnd()}…`;
}

function validCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * The real prompt tokens the provider reported for one model call: LangChain's standard
 * `usage_metadata.input_tokens`, else ChatOpenAI's legacy `llmOutput.tokenUsage.promptTokens`.
 * Missing or invalid usage is `null`, never an estimate.
 */
export function readPromptTokens(output: LLMResult): number | null {
  const generation = output.generations[0]?.[0] as
    | { message?: { usage_metadata?: { input_tokens?: unknown } } }
    | undefined;
  const standard = validCount(generation?.message?.usage_metadata?.input_tokens);
  if (standard !== null) {
    return standard;
  }
  const legacy = output.llmOutput as { tokenUsage?: { promptTokens?: unknown } } | undefined;
  return validCount(legacy?.tokenUsage?.promptTokens);
}

/**
 * Per-run callback: records the prompt tokens of the run's FIRST completed model call (the one
 * carrying the assembled context) and ignores every later call. A failed attempt fires
 * handleLLMError, not handleLLMEnd, so a structured-output retry with the same context counts.
 */
export class FirstCallUsageRecorder extends BaseCallbackHandler {
  name = "first-call-usage";
  #seenFirstCall = false;
  #promptTokens: number | null = null;

  constructor() {
    super();
    // Run inline, so the value is set before the strategy's run() returns.
    this.awaitHandlers = true;
  }

  get promptTokens(): number | null {
    return this.#promptTokens;
  }

  override handleLLMEnd(output: LLMResult): void {
    if (this.#seenFirstCall) {
      return;
    }
    this.#seenFirstCall = true;
    try {
      this.#promptTokens = readPromptTokens(output);
    } catch {
      // Measurement never fails a turn (FR-009): the metric just stays null.
      this.#promptTokens = null;
    }
  }
}

/** Estimate of the tool definitions sent to the model (OpenAI function format). */
export function estimateToolDefinitions(tools: readonly StructuredToolInterface[]): number {
  try {
    return tools.reduce(
      (sum, definition) => sum + estimateTokens(JSON.stringify(convertToOpenAITool(definition))),
      0,
    );
  } catch {
    // No tool content in the log.
    console.error("Tool definition estimate failed.");
    return 0;
  }
}

export interface ContextBreakdown {
  /** Labels the whole object as an estimate (FR-008); only promptTokens is a real count. */
  method: "chars/4";
  instructions: number;
  tools: number;
  memories: number;
  /** The persisted summary of the messages that left the recent window (feature 013). */
  summary: number;
  history: number;
  message: number;
  total: number;
}

export type ContextSources = Omit<ContextBreakdown, "method" | "total">;

/** Pure: every source is present and `total` is always their sum. */
export function buildContextBreakdown(parts: ContextSources): ContextBreakdown {
  const { instructions, tools, memories, summary, history, message } = parts;
  return {
    method: "chars/4",
    instructions,
    tools,
    memories,
    summary,
    history,
    message,
    total: instructions + tools + memories + summary + history + message,
  };
}
