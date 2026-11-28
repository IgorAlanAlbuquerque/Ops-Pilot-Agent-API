# Research: External Provider Status Tool

**Feature**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md) | **Date**: 2026-11-28

## R1. Status page response shape

- **Decision**: Read only `status.indicator` and `status.description` from the Statuspage v2
  `status.json` payload; ignore `page` and any other field.
- **Rationale**: Verified against both live endpoints on 2026-11-28:
  - GitHub returned `{"page":{…},"status":{"indicator":"none","description":"All Systems Operational"}}`
    with HTTP 200 in about 0.5 s.
  - Cloudflare returned `{"page":{…},"status":{"indicator":"minor","description":"Partially Degraded Service"}}`
    with HTTP 200 in about 0.9 s.

  The "indicador" field in the request is this `indicator` field. Neither endpoint needs a key.
- **Alternatives considered**: `summary.json` gives per-component detail. It was rejected because it is
  much larger and would inflate the agent context, against FR-007.

## R2. Where the network call lives

- **Decision**: Add a service module, `src/services/provider-status.ts`, that owns the provider table,
  the fetch-with-retry logic, response validation, and formatting. It receives the fetch function as a
  dependency. The tool in `src/agents/tools.ts` only validates input and delegates to it.
- **Rationale**: The constitution says external access stays at the edges or is injected as a
  dependency (Principle II). A service with an injected fetch keeps the logic testable without a
  network, matching how `incident-operations.ts` sits between tools and the store.
- **Alternatives considered**: Inlining the fetch in `tools.ts` was rejected: it mixes I/O into the
  tool catalog and makes the timeout and retry rules harder to test in isolation.

## R3. Timeout mechanism

- **Decision**: Create a new `AbortSignal.timeout(timeoutMs)` per attempt, with `timeoutMs` defaulting
  to 5000. Pass the same signal to `fetch` so it also covers reading the body. Classify an abort whose
  error `name` is `TimeoutError` (or `AbortError`) as a timeout.
- **Rationale**: Both are built into Node 22, so no dependency or timer cleanup is needed. A fresh
  signal per attempt gives each attempt its own 5 s budget (SC-003: about 10 s at most).
- **Alternatives considered**:
  - A manual `AbortController` with `setTimeout`: more code and a timer to clear.
  - One shared signal for both attempts: would leave the retry no time after a first timeout.
- **Testability**: `timeoutMs` is an internal option on the checker factory. Tests set it to a few
  milliseconds and use a fake fetch that rejects when the signal aborts, so the timeout path runs in
  milliseconds instead of 10 s.

## R4. Retry policy

- **Decision**: Allow at most two attempts and retry immediately, with no backoff.

  | Outcome | Class | Retried? |
  |---|---|---|
  | Network error | transient | yes, once |
  | Timeout | transient | yes, once |
  | HTTP 5xx | transient | yes, once |
  | HTTP 4xx (or other non-2xx) | permanent | no |
  | Unparseable JSON | permanent | no |
  | Body that fails schema validation | permanent | no |

  The response body is cancelled before a retry.
- **Rationale**: This follows the request (network failure or 5xx get one new attempt) and spec FR-005.
  A timeout is treated like a network failure (documented assumption). A backoff would add latency and
  give no benefit for a single retry.
- **Alternatives considered**:
  - Exponential backoff: unnecessary for one retry.
  - Retrying on invalid bodies: a malformed contract does not fix itself within milliseconds.

## R5. Response validation

- **Decision**: Use the Zod schema
  `z.object({ status: z.object({ indicator: z.string().trim().min(1), description: z.string().trim().min(1) }) })`.
  Zod's default object parsing ignores unknown keys. The indicator is a free non-empty string, not an
  enum.
- **Rationale**: The constitution requires Zod at external boundaries. The spec requires unknown
  indicator values to pass through.
- **Alternatives considered**: `z.enum(["none","minor","major","critical"])` was rejected because it
  would turn a future provider level into a false "invalid response".

## R6. Result format and size

- **Decision**:
  - Success: `<provider>: <indicator> — <description>`.
  - Failure: `<provider>: status unavailable — <reason> (<n> attempt|attempts)`.
  - Whitespace, including line breaks, is collapsed to single spaces, and the line is truncated to 200
    characters with `…`.
  - Reasons are `timeout after 5s`, `network failure: <message>`, `HTTP <code>` and
    `invalid response`.
- **Rationale**: Keeps every observation to one line within 200 characters (FR-007, SC-005). The
  English wording matches the existing tool error strings ("Runbook not found.", "Iteration limit
  reached…"), while the tool *description* stays in Portuguese like its peers.
- **Alternatives considered**: Returning JSON like the other tools was rejected. It costs more tokens,
  and the request explicitly asks for one compact line.

- **Amendment (during `/speckit-implement`)**: the user's implementation reference set failure lines
  in Portuguese, ending with a fallback instruction for the agent. The final failure format is
  `<provider>: status indisponível — <reason> (<n> tentativa|tentativas). Responda com base nos
  alertas internos e avise o plantonista da limitação.` The success format is unchanged.
  - Not adopted from the reference: the `claudeflare` / `claudeflarestatus.com` and `incator` typos,
    the GitHub URL without `www`, and retrying invalid bodies (the reference's `parse` throws inside
    `try`), which contradicts FR-005.

## R7. Never throwing

- **Decision**: `check()` returns `Promise<string>` and wraps the whole attempt loop in `try/catch`;
  every path, including unexpected errors, resolves to a status or error line.
- **Rationale**: FR-008 says an error is an observation. ReAct (LangGraph `ToolNode`) and
  Plan-and-Execute (`invokeOpsTool`) both receive a normal string.
- **Alternatives considered**: Throwing and letting `ToolNode` turn the exception into a message was
  rejected. Plan-and-Execute's executor does not do that, so behavior would differ between strategies.

## R8. No real network in tests and benchmarks

- **Decision**:
  - `fetch` is threaded as an optional dependency: strategy dependencies → `createOpsTools` options →
    checker. It defaults to `globalThis.fetch` in production.
  - `src/bench.ts` passes an offline fetch that rejects with "network disabled in benchmark", so the
    tool answers with an honest "status unavailable" line.
  - Unit tests always pass a fake fetch built from `Response` objects.
- **Rationale**: FR-011 and FR-013. The benchmark uses a real model that might pick the new tool; the
  offline fetch keeps benchmark runs deterministic and offline without inventing a provider status.
- **Alternatives considered**:
  - A stub that always says "All Systems Operational": rejected because it fabricates data that could
    bias benchmark answers.
  - Removing the tool from benchmark runs: rejected because it changes the toolset being measured.

## R9. Dependencies

- **Decision**: No new packages. Use the global `fetch`, `Response` and `AbortSignal.timeout` from Node
  22, plus the existing Zod and `@langchain/core/tools`.
- **Rationale**: Keeps the stack exactly as the constitution lists it.
