# Research: Model Resilience with Reserve Fallback

**Feature**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md)

Installed versions checked: `@langchain/core` 1.4.0, `@langchain/openai` 1.8.4, `@langchain/langgraph`
1.7.4. Every finding below comes from reading their `dist/` sources in `node_modules/`.

## R1. Where retry and fallback live: a `ChatOpenAI` subclass that overrides `_generate`

**Decision**: `createModel()` returns a `ResilientChatOpenAI`, a subclass of `ChatOpenAI` that
overrides only `_generate`. Retry and failover run inside `_generate`, so they apply to the raw model
call. Everything that `ChatOpenAI` builds on top of `_generate` is inherited unchanged: `bindTools`
(OpenAI tool formatting), `withStructuredOutput` (function calling and JSON mode with their parsers),
`invocationParams` and usage metadata.

**Rationale**:

- Every consumer types the model as `BaseChatModel` and depends on more than `invoke`:
  - `createReactAgent` calls `bindTools`;
  - `invokeStructuredOutput` calls `withStructuredOutput` with `functionCalling`, then `jsonMode`.

  A subclass keeps that contract, so no consumer changes (FR-005).
- Parse errors are raised by the structured-output parser, which runs after `_generate`. They never
  reach the retry or fallback layer. `invokeStructuredOutput` keeps its function-calling → JSON-mode
  path exactly as it is, and a reply the model formatted badly does not trigger a failover.
- Only one LLM run starts per call (`handleLLMStart`/`handleLLMEnd` on this model). Retries and the
  reserve run inside it, so `FirstCallUsageRecorder` (feature 012) still sees exactly one completed
  call per model call. It gets the usage of the model that served that call.

**Alternatives considered**:

- **Return `primary.withRetry(...).withFallbacks([reserve])` from the factory, as literally
  described.** Rejected:
  - `RunnableWithFallbacks` is not a chat model. `createReactAgent` rejects it with
    "llm … must define bindTools method" (`react_agent_executor.js`, `_bindTools`). It has no
    `withStructuredOutput` either.
  - `RunnableRetry` extends `RunnableBinding`. When `createReactAgent` rebinds tools, it builds a
    plain `new RunnableBinding({ bound: llm.bound.bindTools(...) })`, so the retry is lost silently.
  - Both primitives are still used, one layer lower (R2).
- **A generic `BaseChatModel` wrapper holding two inner models.** Rejected:
  - The base `withStructuredOutput` throws on `jsonMode` ("Base withStructuredOutput implementation
    only supports 'functionCalling'"), which breaks `invokeStructuredOutput`'s second attempt.
  - Delegating `withStructuredOutput` to each inner model would put the parser under the fallback,
    so parse errors would fail over.
  - Calling inner models with `invoke` nests a second LLM run inside each call, so every call
    fires `handleLLMStart`/`handleLLMEnd` twice.
- **Wrapping at each call site.** Rejected: it touches the six consumers (react, plan-and-execute,
  reflection, router, summarizer, learning reflector) and breaks FR-005.

## R2. How `_generate` uses `withRetry` and `withFallbacks`

**Decision**: inside `_generate(messages, options, runManager)`, build per call:

```text
primaryAttempt = RunnableLambda(→ super._generate(messages, options, runManager))
                   .withRetry({ stopAfterAttempt: 3, onFailedAttempt })
call           = reserve
                   ? primaryAttempt.withFallbacks([RunnableLambda(→ record fallback; reserve._generate(...))])
                   : primaryAttempt
```

- `call` is invoked with `{ signal: options.signal, callbacks: runManager?.getChild() }`.
- The reserve is a second `ResilientChatOpenAI` built **without** resilience settings. Its
  `_generate` is then a plain `super._generate` with the reserve model name. Because it has the same
  class, the protected `_generate` is accessible to the primary.

**Rationale**:

- These are the primitives the user asked for: `withRetry` on the primary and
  `withFallbacks([reserva])`.
- They sit at the one layer where they are correct (R1).
- Building the chain per call lets the closures capture this call's `signal` and record which model
  served it.

**Alternatives considered**: a hand-written retry loop. Rejected: it duplicates
`RunnableRetry`/`RunnableWithFallbacks` behavior, including the abort check before each fallback
(R4), and the user asked for the LangChain primitives.

## R3. Retry policy: one retry layer, three attempts, only for transient errors

**Decision**:

- Both `ChatOpenAI` instances are built with `maxRetries: 0`.
- `withRetry` is the only retry layer. The default is `stopAfterAttempt: 2` (1 call plus 1 retry),
  taken from the user's `/speckit-implement` example; `RunnableRetry`'s own default would be 3.
- Backoff uses the bundled `p-retry` defaults with `randomize: true`: about 1–2 s, then 2–4 s.
- `onFailedAttempt` throws, which ends the retries at once, when:
  - the call's `signal` is aborted; or
  - the pure `isTransientModelError(error)` returns `false`.

`isTransientModelError(error)`, in this order:

1. An aborted error (`name === "AbortError"`) → `false`.
2. `getRetryable(error)` from `@langchain/core/errors`, when it returns a boolean → that boolean.
   `ChatOpenAI` stamps this flag: timeout → `true`, 429 → `true`, 401/404/abort → `false`.
3. HTTP status 408, 429 or ≥ 500 → `true`. Any other 4xx → `false`.
4. No status at all (network or connection failure) → `true`.

**Rationale**:

- `ChatOpenAI` retries up to 6 times through its own `AsyncCaller` by default. Leaving that on
  under `withRetry` would allow up to 21 primary calls before any failover. That takes far too long
  against the router's 15 s budget and the HTTP 180 s deadline.
- Using one explicit layer makes the attempt count deterministic and testable (SC-006: one
  transient failure is retried, with no failover).
- Non-transient errors such as 401, 404, 402 (no credits) or 400 cannot improve on retry. They go
  straight to the reserve (spec edge case).

**Behavior change**: today the primary is retried up to 6 times internally. After this feature it
is tried at most 3 times, then the reserve once. This is intended: a dead primary is handed over
sooner.

**Alternatives considered**:

- Keep `ChatOpenAI`'s internal retries and add only `withFallbacks`. Rejected: the user asked for
  `withRetry`, and the internal retries cannot be observed.
- Make the attempt count configurable through env. Rejected by the spec's assumption: framework
  defaults, not operator-configurable.
- `RunnableRetry` cannot change the backoff (it passes only `retries` and `randomize` to `p-retry`).
  Tests accept a real wait of about 1–2 s per retry (R10).

## R4. Failover and exhaustion

**Decision**:

- `RunnableWithFallbacks` catches any error from the primary chain and calls
  `config.signal.throwIfAborted()` before trying the reserve. **An abort therefore never fails
  over.**
- The reserve is tried once, with no retry of its own (spec assumption).
- When every model fails, `_generate` decides what to throw:
  - if `options.signal` is aborted, it rethrows the error unchanged, so the abort and timeout paths
    stay as they are (FR-010);
  - otherwise it throws `new ModelUnavailableError(models, { cause })`. `models` lists the
    configured ids tried, in order.
- With no distinct reserve, the chain is only `primaryAttempt`. Its exhaustion throws the same
  `ModelUnavailableError` with `models: [primary]` (FR-011).

**Rationale**:

- `RunnableWithFallbacks.invoke` rethrows the **first** error, which is the primary's. Wrapping it
  in one domain error gives the HTTP edge a single type to map to 503 (FR-009).
- The original stays reachable as `cause`, for the server log only.

## R5. Reserve configuration

**Decision**: a pure `readModelConfig(env)` returns `{ apiKey, primary, reserve? }`.

- `OPENROUTER_API_KEY` and `OPENROUTER_MODEL` stay required and keep today's error messages.
- `OPENROUTER_MODEL_FALLBACK` is optional and trimmed. Blank or missing → no reserve. A value equal
  to `OPENROUTER_MODEL` after trimming → no reserve (spec edge case).
- The reserve uses the same key, base URL (`https://openrouter.ai/api/v1`) and `temperature: 0` as
  the primary. Only the model name differs (spec assumption).

`createModel(options?: { env?; fetch? })`:

- With no arguments it reads `process.env`, so every existing `createModel()` call and every
  `modelFactory` default keeps working.
- `fetch` is passed to the OpenAI client (`configuration.fetch`). It exists for tests only: no
  network.

**Rationale**: pure parsing, with no hidden env reads in tests (Principle II). The factory signature
stays compatible with `() => BaseChatModel`.

**Alternatives considered**:

- A comma-separated list of reserves. Rejected by the spec: a single reserve only.
- Logging a warning when the reserve equals the primary. Rejected: `createModel()` runs on every
  strategy run, so the warning would repeat on every turn.

## R6. Reporting channel: a per-turn `AsyncLocalStorage` log, not LangChain callbacks

**Decision**: a new module `src/agents/model-call-log.ts` holds an
`AsyncLocalStorage<ModelCallLog>`.

- `runWithModelCallLog(log, fn)` runs `fn` with `log` as the current log.
- `ResilientChatOpenAI` writes to the current log, if there is one:
  - a `FallbackRecord` when the reserve finishes a call it took over;
  - the served model id after every successful call.
- `runProductionTurn` creates one log per turn, runs `graph.invoke` inside it, and closes the log
  when the graph finishes. Writes after closing are ignored; this covers background learning,
  which runs fire-and-forget after the turn.

**Rationale**:

- The model is created deep inside each strategy by the default `createModel()`, which has no
  arguments. Passing a sink down would change six consumers.
- LangChain callbacks do not reach every call:
  - `react` and `plan-and-execute` pass explicit `callbacks: [usage]`, and `ensureConfig` spreads
    explicit config over the inherited one, which drops a graph-level handler.
  - The router, summarizer and reflection call the model with no callbacks at all.
- Node's `AsyncLocalStorage` follows every `await` inside `graph.invoke`, whatever config each call
  passes. It is in-process state, not I/O, so Principle II holds.

**Outside a turn**: the arena, the bench and the learning reflector have no log. Failover still
works there; nothing is recorded, and the stderr line in R9 still appears.

**Alternatives considered**:

- `dispatchCustomEvent` plus a callback handler. Rejected for the callback-replacement reason above.
- Tagging `llmOutput` with the served model. Rejected: it reaches only callback handlers, which have
  the same gap.

## R7. The `fallback` trace event and where it goes

**Decision**: a new **chat-level** event, `FallbackTraceEvent`:

```text
{ type: "fallback", node, from, to, reason, attempts, succeeded }
```

- It joins `ChatTraceEvent`, next to `summarize` and `route`. It stays out of `ReasoningTraceEvent`,
  so the arena formatter, the bench and the MCP server are untouched.
- Each graph node notes how many records the log holds when it starts.
- When the node finishes, its new records become `fallback` events, tagged with that node's `node`
  and placed **before** that node's own events:
  - `context`: before `summarize`;
  - `router`: before `route`;
  - strategy node: before the strategy's events.
- The `response` node adds no events: the trace is already final when it runs (feature 015).

**Rationale**:

- A failover can happen in any node: the summarizer in `context`, the router, or any strategy call.
- Strategy events are rebuilt from messages after the strategy returns, so an exact interleaving
  cannot be recovered. "At the start of the node that made the call" is deterministic and true.
- One event per takeover (FR-006). No events when the primary served everything (FR-007).

**Fields**:

- `from` and `to` are the configured model ids.
- `reason` is a fixed category taken from the primary's last error: `timeout`, `rate_limit`,
  `server_error`, `request_rejected` or `network`. It is never the raw provider message (FR-012).
- `attempts` is the number of primary attempts made (1–2 at the default).
- `succeeded` says whether the reserve answered. It is `false` when, for example, the router's
  reserve also failed and the router fell back to `react`.

## R8. `metrics.modelUsed`

**Decision**:

- The chat metrics gain `modelUsed: string | null`: the configured id of the model that served the
  **last successful model call made in the strategy node**.
- `runProductionTurn` reads it from the log's `served` list after the strategy node and passes it to
  the `response` body in `ResponseInput`.
- The chat service copies it into `metrics`.
- It is `null` only when the strategy node recorded no call. In practice that means a test model
  that is not resilient.

**Rationale**:

- The strategy's last call is the one that produced the answer for `react` and `plan-and-execute`.
- For `reflection`, the last call is the critic's approval or the last regeneration. It is reported
  as is, and documented in the contract.
- The value is the configured id rather than the provider's returned `model` field, which OpenRouter
  may change to a routed variant. That keeps it deterministic and equal to what the operator set.
- `ReasoningMetrics` is not changed, so the arena and the bench are unaffected.

**Alternatives considered**: a list of every model used. Rejected: the spec asks for one identifier,
and the fallback events already show any mix of models.

## R9. 503 at the HTTP edge

**Decision**:

- `ModelUnavailableError` lives in `src/agents/model.ts`. The chat service re-exports it, so the
  HTTP edge imports only from services, matching `UnknownStrategyError`.
- The HTTP error handler finds it with a pure, cycle-safe `findModelUnavailable(error)`. The
  function walks `cause` and `AggregateError.errors` to a bounded depth. It is needed because
  `invokeStructuredOutput` wraps a non-parse failure as `StructuredOutputError({ cause })`, and a
  strategy may rethrow the error wrapped.
- The handler checks errors in this order:
  1. malformed JSON → 400;
  2. `UnknownStrategyError` → 422;
  3. `ConversationNotFoundError` → 404;
  4. `RequestTimeoutError` → 504;
  5. **model unavailable → 503 `{ "error": "Model unavailable" }`**;
  6. anything else → 500.
- The server logs `Chat request failed: no model available.` with the model ids. The log contains
  no prompt, no answer and no raw error text.
- Every failover also writes one stderr line in every entrypoint:
  `Model fallback: <from> → <to> (<reason>).`

**Where 503 can and cannot come from**:

- A summarizer exhaustion is already caught (`History summarization failed.`), and the turn goes
  on.
- A router exhaustion becomes the router's `react` fallback.
- Learning runs in the background.
- Only an exhaustion in the strategy node reaches the edge. That matches the spec: 503 when no model
  can **answer**.

**Alternatives considered**:

- A `Retry-After` header. Not required by the spec; it can be added later without breaking
  anything.
- Putting the model ids in the 503 body. Rejected: the body stays minimal, and the ids are only in
  the log (FR-012).

## R10. Testing without network

**Decision**:

- **Pure tests**: `readModelConfig`, `isTransientModelError`, `fallbackReasonOf`,
  `findModelUnavailable`.
- **Factory tests**:
  - `createModel({ env, fetch })` with a scripted fake `fetch` that returns OpenAI-shaped bodies
    (200 completion, 500, 429, 401) and records the `model` of each request.
  - These cover the whole path, with the real `bindTools`, `withStructuredOutput` (both methods)
    and parsers on the subclass.
  - Retry tests make at most one real backoff wait (about 1–2 s), because the backoff cannot be
    changed (R3). Each other scenario fails non-transiently, or starts with the reserve, so it does
    not wait.
- **Graph tests**: fake strategies that write into the current `ModelCallLog`. These check:
  - placement and `node` tags of `fallback` events;
  - `modelUsed`;
  - that the log is closed after the turn.
- **HTTP tests**:
  - a fake chat service throwing `StructuredOutputError({ cause: ModelUnavailableError })` → 503;
  - existing 400/404/422/504 cases unchanged;
  - the response schema accepts `fallback` events and `modelUsed`.

**Rationale**: Principle III (`node:test` via `tsx`), with no real model and no production data
(Principle IV). A fake `fetch` exercises the real LangChain stack, not a mock of it.
