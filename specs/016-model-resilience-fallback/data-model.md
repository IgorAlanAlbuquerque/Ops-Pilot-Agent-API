# Data Model: Model Resilience with Reserve Fallback

**Feature**: [spec.md](./spec.md) | **Research**: [research.md](./research.md)

Nothing is persisted. Every entity below lives in memory for one model call or one `/chat` turn.

## ModelConfig

The result of the pure `readModelConfig(env)` (R5).

| Field | Type | Rule |
| --- | --- | --- |
| `apiKey` | `string` | `OPENROUTER_API_KEY`, trimmed. Required: when missing, throws `OPENROUTER_API_KEY is required to create the reasoning model.` |
| `primary` | `string` | `OPENROUTER_MODEL`, trimmed. Required: when missing, throws `OPENROUTER_MODEL is required to create the reasoning model.` |
| `reserve` | `string \| undefined` | `OPENROUTER_MODEL_FALLBACK`, trimmed. `undefined` when the setting is missing, blank, or equal to `primary` |

Invariant: `reserve !== primary`.

## ResilienceSettings

These settings are held by the primary `ResilientChatOpenAI`. The reserve instance has none (R2).

| Field | Type | Value |
| --- | --- | --- |
| `primaryId` | `string` | `ModelConfig.primary` |
| `reserve` | `{ id: string; model: ResilientChatOpenAI } \| undefined` | Built from `ModelConfig.reserve`: same key, base URL and `temperature: 0`, `maxRetries: 0`, `disableStreaming: true` |
| `stopAfterAttempt` | `number` | `2` (feature 016, from the user's example: 1 call plus 1 retry). Tests may change it |

Both instances are built with `maxRetries: 0` and `disableStreaming: true`. Disabling streaming
means `BaseChatModel` never takes the `_streamResponseChunks` path, which would skip `_generate` and
therefore the resilience (FR-005).

## Error classification (pure)

### `isTransientModelError(error): boolean`

Returns `true` when a retry of the same model may succeed. The rules are in R3 and are applied in
this order:

1. abort → `false`;
2. `getRetryable(error)`, when it returns a boolean → that boolean;
3. HTTP status 408, 429 or ≥ 500 → `true`;
4. any other 4xx → `false`;
5. no status → `true`.

### `FallbackReason`

`fallbackReasonOf(error)` maps the primary's **last** error to one of these values:

| Value | When |
| --- | --- |
| `timeout` | `name === "TimeoutError"`, or status 408 |
| `rate_limit` | status 429, or a rate-limit or quota error name set by LangChain (`RateLimit…Error`, `InsufficientQuotaError`) |
| `server_error` | status ≥ 500 |
| `request_rejected` | any other 4xx (for example 400, 401, 402, 404) |
| `network` | none of the above: no status, connection or DNS failure |

The value never contains provider text (FR-012).

## FallbackRecord

`ResilientChatOpenAI` appends one to the current `ModelCallLog` each time the reserve finishes a
call it took over, whether the reserve succeeded or failed.

| Field | Type | Meaning |
| --- | --- | --- |
| `from` | `string` | The primary's configured id |
| `to` | `string` | The reserve's configured id |
| `reason` | `FallbackReason` | Why the primary was given up |
| `attempts` | `number` (1–2 at the default) | Primary attempts made before the failover. `1` means a non-transient failure |
| `succeeded` | `boolean` | Whether the reserve answered |

No record is written when the call was aborted before the reserve started. In that case
`RunnableWithFallbacks` throws before the reserve runs (R4).

## ModelCallLog

The per-turn, in-memory log, reached through `AsyncLocalStorage` (R6).

| Member | Type | Meaning |
| --- | --- | --- |
| `fallbacks` | `readonly FallbackRecord[]` | In the order they happened |
| `served` | `readonly string[]` | The configured id of the model that served each **successful** call, in order |
| `recordFallback(record)` | method | Appends to `fallbacks`. Ignored once the log is closed |
| `recordServed(id)` | method | Appends to `served`. Ignored once the log is closed |
| `close()` | method | Called by `runProductionTurn` when the graph finishes. Later writes come from background learning and are dropped |

`currentModelCallLog()` returns the log of the running turn, or `undefined` outside a turn (arena,
bench, MCP, background learning after the turn).

## ModelUnavailableError

A domain error, thrown by `ResilientChatOpenAI._generate` when every model it tried failed and the
call was **not** aborted (R4).

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | `"ModelUnavailableError"` | Used as a fixed label in logs |
| `message` | `string` | `No reasoning model is available.` (no provider text) |
| `models` | `readonly string[]` | The configured ids tried, in order: `[primary]` or `[primary, reserve]` |
| `cause` | `unknown` | The primary's last error, which is the error `RunnableWithFallbacks` rethrows. Logged server-side only |

## FallbackTraceEvent (chat-level)

This is a member of `ChatTraceEvent`, next to `SummarizeTraceEvent` and `RouteTraceEvent`. It is
**not** a member of `ReasoningTraceEvent`.

| Field | Type | Rule |
| --- | --- | --- |
| `type` | `"fallback"` | |
| `node` | `GraphNodeName` | The node during which the failover happened: `context`, `router`, `react`, `plan-and-execute` or `reflection`. Never `response` |
| `from`, `to`, `reason`, `attempts`, `succeeded` | as in `FallbackRecord` | Copied unchanged |

### Order inside the `/chat` trace

The trace is built in segments, one per node:

1. `context` segment: `fallback` events, then `summarize` (if any).
2. `router` segment: `fallback` events, then `route`.
3. Strategy segment: `fallback` events, then the strategy's events.

Within a segment, `fallback` events keep the order in which they happened.

## Chat metrics: `modelUsed`

The chat-level `metrics` gains one field. `ReasoningMetrics` does not change.

| Field | Type | Rule |
| --- | --- | --- |
| `modelUsed` | `string \| null` | The last entry added to `ModelCallLog.served` **during the strategy node**. `null` when the strategy node recorded no call, which happens only with test models that are not resilient |

## ResponseInput (production graph → `response` body)

| Field | Change |
| --- | --- |
| `trace` | Now also contains `fallback` events, placed as described above |
| `modelUsed` | **New**: `string \| null`, as above |

## State transitions: one model call

```text
             ┌─ success ─────────────────────────────────────────────► served(primary)
primary try ─┤
             └─ failure ─┬─ aborted ──────────────────────────────────► rethrow (no record)
                         ├─ transient & attempts < 3 ─► wait ─► primary try
                         └─ non-transient, or attempts = 3
                                 │
                                 ├─ no reserve ─────────────────────────► ModelUnavailableError([primary])
                                 └─ reserve ─┬─ aborted ────────────────► rethrow (no record)
                                             ├─ success ─► record(succeeded: true)  ► served(reserve)
                                             └─ failure ─► record(succeeded: false) ► ModelUnavailableError([primary, reserve])
```

When the reserve fails because the call was aborted mid-request, `_generate` sees the aborted
signal and rethrows the original error instead of a `ModelUnavailableError`. The `FallbackRecord`
(`succeeded: false`) is still written, because the reserve did take the call over.
