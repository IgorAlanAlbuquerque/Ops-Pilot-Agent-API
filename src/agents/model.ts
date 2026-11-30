import { getRetryable } from "@langchain/core/errors";
import type { BaseMessage } from "@langchain/core/messages";
import type { CallbackManagerForLLMRun } from "@langchain/core/callbacks/manager";
import type { ChatResult } from "@langchain/core/outputs";
import { RunnableLambda } from "@langchain/core/runnables";
import {
  ChatOpenAI,
  type ChatOpenAICallOptions,
  type ChatOpenAIFields,
} from "@langchain/openai";
import { currentModelCallLog } from "./model-call-log.ts";

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

/** Attempts the primary makes before failover: 1 call plus 1 retry (feature 016). */
const DEFAULT_STOP_AFTER_ATTEMPT = 2;

/**
 * No reasoning model could answer (feature 016): the primary was exhausted and the reserve, if any,
 * also failed. Thrown by `ResilientChatOpenAI._generate` only when the call was NOT aborted. Lives
 * here (not in the service) so the agents layer never imports from `src/services/`; the chat service
 * re-exports it and the HTTP edge maps it to 503.
 */
export class ModelUnavailableError extends Error {
  constructor(
    readonly models: readonly string[],
    options?: { cause?: unknown },
  ) {
    super("No reasoning model is available.", options);
    this.name = "ModelUnavailableError";
  }
}

/** Why the reserve took over a call (feature 016). Never carries provider text (FR-012). */
export type FallbackReason =
  | "timeout"
  | "rate_limit"
  | "server_error"
  | "request_rejected"
  | "network";

export interface ModelConfig {
  apiKey: string;
  primary: string;
  /** Undefined when OPENROUTER_MODEL_FALLBACK is missing, blank, or equal to `primary`. */
  reserve?: string;
}

/**
 * Pure parse of the model settings from an environment map (feature 016). The required-variable
 * errors keep the exact wording they had before this feature.
 */
export function readModelConfig(env: Record<string, string | undefined>): ModelConfig {
  const apiKey = env.OPENROUTER_API_KEY?.trim();
  const primary = env.OPENROUTER_MODEL?.trim();
  const reserveRaw = env.OPENROUTER_MODEL_FALLBACK?.trim();

  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY is required to create the reasoning model.");
  }
  if (!primary) {
    throw new Error("OPENROUTER_MODEL is required to create the reasoning model.");
  }

  // A blank reserve, a missing one, or one equal to the primary is no reserve: failover would only
  // repeat the same failure. Invariant: reserve !== primary.
  const reserve = reserveRaw && reserveRaw !== primary ? reserveRaw : undefined;
  return { apiKey, primary, reserve };
}

/** The numeric HTTP status an error carries, from any of the shapes providers use. */
function statusOf(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const record = error as {
    status?: unknown;
    statusCode?: unknown;
    response?: { status?: unknown };
  };
  if (typeof record.status === "number") {
    return record.status;
  }
  if (typeof record.statusCode === "number") {
    return record.statusCode;
  }
  if (
    typeof record.response === "object" &&
    record.response !== null &&
    typeof record.response.status === "number"
  ) {
    return record.response.status;
  }
  return undefined;
}

/**
 * True when retrying the SAME model may succeed (feature 016, R3). Order matters:
 * 1. an abort is never transient;
 * 2. LangChain's retryable flag wins when present (ChatOpenAI stamps it: timeout/429 → true,
 *    401/404/abort → false);
 * 3. otherwise classify by HTTP status: 408/429/≥500 → true, any other 4xx → false;
 * 4. no status at all (network or connection failure) → true.
 */
export function isTransientModelError(error: unknown): boolean {
  if (error instanceof Error && error.name === "AbortError") {
    return false;
  }
  const retryable = getRetryable(error);
  if (typeof retryable === "boolean") {
    return retryable;
  }
  const status = statusOf(error);
  if (status === undefined) {
    return true;
  }
  if (status === 408 || status === 429 || status >= 500) {
    return true;
  }
  return false;
}

/**
 * Maps the primary's last error to a fixed category for the `fallback` trace event (feature 016).
 * The value never carries provider text (FR-012). Order matters: a timeout and a rate limit are
 * both 4xx/overlapping, so they are classified before the generic status buckets.
 */
export function fallbackReasonOf(error: unknown): FallbackReason {
  const name = error instanceof Error ? error.name : "";
  const status = statusOf(error);
  if (name === "TimeoutError" || status === 408) {
    return "timeout";
  }
  if (status === 429 || name.includes("RateLimit") || name.includes("InsufficientQuota")) {
    return "rate_limit";
  }
  if (status !== undefined && status >= 500) {
    return "server_error";
  }
  if (status !== undefined && status >= 400) {
    return "request_rejected";
  }
  return "network";
}

interface ResilienceSettings {
  primaryId: string;
  reserve?: { id: string; model: ResilientChatOpenAI };
  stopAfterAttempt: number;
}

/**
 * A ChatOpenAI whose `_generate` retries the primary and then fails over to a reserve model
 * (feature 016, R1/R2). Retry (`withRetry`) and failover (`withFallbacks`) wrap the RAW model call,
 * UNDER `bindTools` and `withStructuredOutput` — which stay inherited and untouched — so a parse
 * failure never triggers a failover and every consumer keeps a real chat model.
 *
 * Returning `primary.withRetry(...).withFallbacks([reserve])` straight from the factory does NOT
 * work: a RunnableWithFallbacks is not a chat model (createReactAgent and withStructuredOutput
 * reject it), and createReactAgent drops the retry when it rebinds tools.
 */
export class ResilientChatOpenAI extends ChatOpenAI {
  readonly #resilience?: ResilienceSettings;

  constructor(fields: ChatOpenAIFields, resilience?: ResilienceSettings) {
    super(fields);
    this.#resilience = resilience;
  }

  /**
   * ChatOpenAI.withConfig clones into a hardcoded `new ChatOpenAI(this.fields)`, which would drop
   * this subclass and its resilience. `bindTools` and `withStructuredOutput` both go through it, so
   * we override it to clone into a ResilientChatOpenAI that keeps the same resilience settings. The
   * reserve needs no clone: `_generate` passes it the same call options (tools, response_format),
   * which already carry whatever `withConfig` bound.
   */
  override withConfig(config: Partial<ChatOpenAICallOptions>): ResilientChatOpenAI {
    const clone = new ResilientChatOpenAI(this.fields ?? {}, this.#resilience);
    clone.defaultOptions = { ...this.defaultOptions, ...config };
    return clone;
  }

  override async _generate(
    messages: BaseMessage[],
    options: this["ParsedCallOptions"],
    runManager?: CallbackManagerForLLMRun,
  ): Promise<ChatResult> {
    const resilience = this.#resilience;
    // The reserve instance has no settings, so its _generate is a plain pass-through.
    if (!resilience) {
      return super._generate(messages, options, runManager);
    }
    const { primaryId, reserve, stopAfterAttempt } = resilience;

    let attempts = 0;
    let lastPrimaryError: unknown;
    let servedByReserve = false;

    const primaryAttempt = RunnableLambda.from<BaseMessage[], ChatResult>(() => {
      attempts += 1;
      return super._generate(messages, options, runManager);
    }).withRetry({
      stopAfterAttempt,
      // Throwing here ends the retries at once: an aborted or non-transient error cannot improve
      // on retry, so it goes straight to the reserve (or to the catch below).
      onFailedAttempt: (error) => {
        lastPrimaryError = error;
        if (options.signal?.aborted || !isTransientModelError(error)) {
          throw error;
        }
      },
    });

    // The reserve runs its own _generate directly (not via invoke), so it never nests a second LLM
    // run: exactly one handleLLMEnd fires per model call, and FirstCallUsageRecorder is unaffected.
    const call = reserve
      ? primaryAttempt.withFallbacks([
          RunnableLambda.from<BaseMessage[], ChatResult>(async () => {
            let succeeded = false;
            try {
              const result = await reserve.model._generate(messages, options, runManager);
              succeeded = true;
              servedByReserve = true;
              return result;
            } finally {
              // One record per takeover, whether or not the reserve answered (FR-006). The stderr
              // line carries only the model ids and the reason category — never conversation text.
              const reason = fallbackReasonOf(lastPrimaryError);
              currentModelCallLog()?.recordFallback({
                from: primaryId,
                to: reserve.id,
                reason,
                attempts,
                succeeded,
              });
              console.error(`Model fallback: ${primaryId} → ${reserve.id} (${reason}).`);
            }
          }),
        ])
      : primaryAttempt;

    try {
      // withFallbacks checks the signal before trying the reserve, so an abort never fails over.
      // No callbacks are passed here: the inner _generate already holds the real runManager, so the
      // model's own callback events still fire exactly once; this layer is only orchestration.
      const result = await call.invoke(messages, { signal: options.signal });
      currentModelCallLog()?.recordServed(servedByReserve && reserve ? reserve.id : primaryId);
      return result;
    } catch (error) {
      // An abort is the turn's deadline, not a model outage: let it propagate unchanged (FR-010).
      if (options.signal?.aborted) {
        throw error;
      }
      throw new ModelUnavailableError(reserve ? [primaryId, reserve.id] : [primaryId], {
        cause: error,
      });
    }
  }
}

/**
 * Builds the reasoning model (feature 016): a `ResilientChatOpenAI` that retries the primary and
 * fails over to `OPENROUTER_MODEL_FALLBACK`. `createModel()` with no arguments reads `process.env`,
 * so every existing `() => BaseChatModel` default keeps working. `env`, `fetch` and
 * `stopAfterAttempt` exist for tests only (no network).
 */
export function createModel(
  options: {
    env?: Record<string, string | undefined>;
    fetch?: typeof fetch;
    stopAfterAttempt?: number;
  } = {},
): ResilientChatOpenAI {
  const { apiKey, primary, reserve } = readModelConfig(options.env ?? process.env);

  const sharedFields: ChatOpenAIFields = {
    apiKey,
    temperature: 0,
    // Both models turn off ChatOpenAI's own retries: withRetry is the only retry layer (R3).
    maxRetries: 0,
    // Keep BaseChatModel on the _generate path; streaming would skip _generate and the resilience.
    disableStreaming: true,
    configuration: {
      baseURL: OPENROUTER_BASE_URL,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    },
  };

  const reserveModel = reserve
    ? new ResilientChatOpenAI({ ...sharedFields, model: reserve })
    : undefined;

  return new ResilientChatOpenAI(
    { ...sharedFields, model: primary },
    {
      primaryId: primary,
      reserve: reserve && reserveModel ? { id: reserve, model: reserveModel } : undefined,
      stopAfterAttempt: options.stopAfterAttempt ?? DEFAULT_STOP_AFTER_ATTEMPT,
    },
  );
}
