import { AsyncLocalStorage } from "node:async_hooks";
import type { FallbackReason } from "./model.ts";

/**
 * One reserve takeover during a turn (feature 016). Written by `ResilientChatOpenAI` whenever the
 * reserve finishes a call it took over, whether or not the reserve itself succeeded.
 */
export interface FallbackRecord {
  from: string;
  to: string;
  reason: FallbackReason;
  /** Primary attempts made before the failover (1 when the first error was non-transient). */
  attempts: number;
  succeeded: boolean;
}

/**
 * The per-turn, in-memory record of what the model layer did (feature 016). The production graph
 * creates one per `/chat` turn and reads it to build `fallback` trace events and `metrics.modelUsed`.
 * It is reached through `AsyncLocalStorage`, because the model is built deep inside each strategy by
 * the argument-less `createModel()`, and LangChain callbacks do not reach every call. It does no I/O.
 */
export class ModelCallLog {
  readonly #fallbacks: FallbackRecord[] = [];
  readonly #served: string[] = [];
  #closed = false;

  /** The takeovers that happened, in order. */
  get fallbacks(): readonly FallbackRecord[] {
    return this.#fallbacks;
  }

  /** The configured id of the model that served each successful call, in order. */
  get served(): readonly string[] {
    return this.#served;
  }

  recordFallback(record: FallbackRecord): void {
    if (this.#closed) {
      return;
    }
    this.#fallbacks.push(record);
  }

  recordServed(modelId: string): void {
    if (this.#closed) {
      return;
    }
    this.#served.push(modelId);
  }

  /**
   * Stops accepting records. Called by the graph when the turn's work is done, so background
   * learning (which runs fire-and-forget after the turn) can never mutate a reported trace.
   */
  close(): void {
    this.#closed = true;
  }
}

const storage = new AsyncLocalStorage<ModelCallLog>();

/** Runs `fn` with `log` as the current turn's log; every model call inside it records to `log`. */
export function runWithModelCallLog<T>(log: ModelCallLog, fn: () => Promise<T>): Promise<T> {
  return storage.run(log, fn);
}

/** The running turn's log, or `undefined` outside a turn (arena, bench, background learning). */
export function currentModelCallLog(): ModelCallLog | undefined {
  return storage.getStore();
}
