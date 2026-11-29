/**
 * Deterministic history summarizer for tests only: no model, no network. Production code never
 * imports this (same rule as src/memory/fake-embedder.ts).
 */
import type { HistorySummarizer, SummarizeInput } from "./history-summarizer.ts";

export interface FakeSummarizer extends HistorySummarizer {
  /** Every call received, in order. */
  readonly calls: SummarizeInput[];
}

export interface FakeSummarizerOptions {
  /** Makes the call throw; the function form decides per call (1-based). */
  fail?: boolean | ((call: number) => boolean);
  /** Overrides the output, e.g. a blank or an over-budget summary. */
  respond?: (input: SummarizeInput) => string;
}

/**
 * The default output keeps the previous summary followed by one `role: content` entry per message,
 * so a merged summary visibly preserves what earlier batches contained.
 */
export function createFakeSummarizer(options: FakeSummarizerOptions = {}): FakeSummarizer {
  const calls: SummarizeInput[] = [];
  return {
    calls,
    async summarize(input) {
      calls.push({ previous: input.previous, messages: [...input.messages] });
      const fails = typeof options.fail === "function" ? options.fail(calls.length) : options.fail;
      if (fails === true) {
        throw new Error("fake summarizer failure");
      }
      if (options.respond) {
        return options.respond(input);
      }
      return [
        input.previous,
        ...input.messages.map((message) => `${message.role}: ${message.content}`),
      ]
        .filter((part): part is string => Boolean(part))
        .join(" | ");
    },
  };
}
