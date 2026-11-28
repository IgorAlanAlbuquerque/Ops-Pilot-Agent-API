import { z } from "zod";

export const providerSchema = z.enum(["github", "cloudflare"]);
export type Provider = z.infer<typeof providerSchema>;

export const PROVIDER_STATUS_URLS: Readonly<Record<Provider, string>> = {
  github: "https://www.githubstatus.com/api/v2/status.json",
  cloudflare: "https://www.cloudflarestatus.com/api/v2/status.json",
};

export type FetchLike = (
  url: string,
  init: { signal: AbortSignal; headers: Record<string, string> },
) => Promise<Response>;

export const DEFAULT_TIMEOUT_MS = 5000;
export const MAX_RESULT_LENGTH = 200;
const MAX_ERROR_DETAIL_LENGTH = 60;
const FAILURE_GUIDANCE =
  "Responda com base nos alertas internos e avise o plantonista da limitação.";

/** Only `status.indicator` and `status.description` are read; unknown keys are ignored. */
export const statusPageResponseSchema = z.object({
  status: z.object({
    indicator: z.string().trim().min(1),
    description: z.string().trim().min(1),
  }),
});

/** Collapses whitespace (line breaks included) and bounds the line to MAX_RESULT_LENGTH. */
export function formatResultLine(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= MAX_RESULT_LENGTH ? line : `${line.slice(0, MAX_RESULT_LENGTH - 1)}…`;
}

export function timeoutLabel(timeoutMs: number): string {
  return timeoutMs >= 1000 ? `${timeoutMs / 1000}s` : `${timeoutMs}ms`;
}

export interface ProviderStatusCheckerOptions {
  fetch?: FetchLike;
  timeoutMs?: number;
}

export interface ProviderStatusChecker {
  /** Resolves to one status or error line; never rejects. */
  check(provider: Provider): Promise<string>;
}

type AttemptOutcome =
  | { kind: "ok"; line: string }
  | { kind: "timeout" }
  | { kind: "network"; message: string }
  | { kind: "http"; code: number }
  | { kind: "invalid" };

const MAX_ATTEMPTS = 2;

function isAbort(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

/** Timeouts, network errors and 5xx may succeed on a second try; 4xx and bad bodies will not. */
function isTransient(outcome: AttemptOutcome): boolean {
  return (
    outcome.kind === "timeout" ||
    outcome.kind === "network" ||
    (outcome.kind === "http" && outcome.code >= 500)
  );
}

function clip(text: string, max: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (max <= 1) {
    return "";
  }
  return normalized.length <= max ? normalized : `${normalized.slice(0, max - 1)}…`;
}

async function attempt(
  fetch: FetchLike,
  provider: Provider,
  timeoutMs: number,
): Promise<AttemptOutcome> {
  // One fresh signal per attempt: it bounds both the request and the body read.
  const signal = AbortSignal.timeout(timeoutMs);
  let response: Response;
  try {
    response = await fetch(PROVIDER_STATUS_URLS[provider], {
      signal,
      headers: { Accept: "application/json" },
    });
  } catch (error) {
    if (isAbort(error)) {
      return { kind: "timeout" };
    }
    return { kind: "network", message: error instanceof Error ? error.message : String(error) };
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return { kind: "http", code: response.status };
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    return isAbort(error) ? { kind: "timeout" } : { kind: "invalid" };
  }
  const parsed = statusPageResponseSchema.safeParse(body);
  if (!parsed.success) {
    return { kind: "invalid" };
  }
  const { indicator, description } = parsed.data.status;
  return { kind: "ok", line: formatResultLine(`${provider}: ${indicator} — ${description}`) };
}

function failureReason(outcome: Exclude<AttemptOutcome, { kind: "ok" }>, timeoutMs: number): string {
  switch (outcome.kind) {
    case "timeout":
      return `timeout após ${timeoutLabel(timeoutMs)}`;
    case "network":
      return `falha de rede: ${clip(outcome.message, MAX_ERROR_DETAIL_LENGTH) || "erro desconhecido"}`;
    case "http":
      return `HTTP ${outcome.code}`;
    case "invalid":
      return "resposta inválida";
  }
}

/** `<provider>: status indisponível — <reason> (<n> tentativa|tentativas). <guidance>` within 200 chars. */
function failureLine(provider: Provider, reason: string, attempts: number): string {
  const prefix = `${provider}: status indisponível — `;
  const suffix = ` (${attempts} ${attempts === 1 ? "tentativa" : "tentativas"}). ${FAILURE_GUIDANCE}`;
  // Shrink the reason, never the guidance, so the agent always gets the fallback instruction.
  const budget = MAX_RESULT_LENGTH - prefix.length - suffix.length;
  return formatResultLine(`${prefix}${clip(reason, budget)}${suffix}`);
}

export function createProviderStatusChecker(
  options: ProviderStatusCheckerOptions = {},
): ProviderStatusChecker {
  const fetch: FetchLike = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return {
    async check(provider) {
      try {
        for (let attempts = 1; ; attempts += 1) {
          const outcome = await attempt(fetch, provider, timeoutMs);
          if (outcome.kind === "ok") {
            return outcome.line;
          }
          // Retry once, and only after a transient failure.
          if (!isTransient(outcome) || attempts >= MAX_ATTEMPTS) {
            return failureLine(provider, failureReason(outcome, timeoutMs), attempts);
          }
        }
      } catch (error) {
        // Errors are observations: nothing escapes the checker (FR-008).
        const message = error instanceof Error ? error.message : String(error);
        return failureLine(provider, `erro inesperado: ${message}`, 1);
      }
    },
  };
}
