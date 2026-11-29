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
  history: number;
  message: number;
  total: number;
}

export type ContextSources = Omit<ContextBreakdown, "method" | "total">;

/** Pure: every source is present and `total` is always their sum. */
export function buildContextBreakdown(parts: ContextSources): ContextBreakdown {
  const { instructions, tools, memories, history, message } = parts;
  return {
    method: "chars/4",
    instructions,
    tools,
    memories,
    history,
    message,
    total: instructions + tools + memories + history + message,
  };
}
