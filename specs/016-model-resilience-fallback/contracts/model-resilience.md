# Contract: Model Resilience with Reserve Fallback

**Feature**: [spec.md](../spec.md) | **Data model**: [data-model.md](../data-model.md)

## 1. Configuration (environment)

| Variable | Required | Change | Meaning |
| --- | --- | --- | --- |
| `OPENROUTER_API_KEY` | yes | unchanged | Used by both models |
| `OPENROUTER_MODEL` | yes | unchanged | The primary model |
| `OPENROUTER_MODEL_FALLBACK` | no | **new** | The reserve model. A blank value, a missing value, or a value equal to `OPENROUTER_MODEL` means no reserve |

## 2. `POST /chat`

The request does not change.

### 2.1 200: two additions

**New trace event**: one `fallback` event per call that the reserve took over (R7).

```json
{
  "type": "fallback",
  "node": "react",
  "from": "<OPENROUTER_MODEL>",
  "to": "<OPENROUTER_MODEL_FALLBACK>",
  "reason": "server_error",
  "attempts": 3,
  "succeeded": true
}
```

The `/chat` response schema validates it with Zod:

| Field | Schema |
| --- | --- |
| `type` | `z.literal("fallback")` |
| `node` | existing `nodeSchema` |
| `from`, `to` | `z.string().min(1)` |
| `reason` | `z.enum(["timeout", "rate_limit", "server_error", "request_rejected", "network"])` |
| `attempts` | `z.number().int().min(1).max(3)` |
| `succeeded` | `z.boolean()` |

Rules:

- A turn served only by the primary has no `fallback` events.
- `fallback` events come at the start of the segment of the node that made the call: before
  `summarize`, before `route`, or before the strategy's events.
- The `response` node never produces one.

**New metric**:

```json
"metrics": { "...": "unchanged fields", "modelUsed": "<model id>" }
```

| Field | Schema | Meaning |
| --- | --- | --- |
| `modelUsed` | `z.string().min(1).nullable()` | The configured id of the model that served the strategy step's last successful call. With the real factory it is never `null` on a 200 |

For `reflection`, the last call is the critic's verdict or the last regeneration. Any mix of models
within the turn shows up in the `fallback` events.

### 2.2 503: new

Returned when the strategy step cannot get an answer from any configured model, and the request did
not time out first.

```http
HTTP/1.1 503 Service Unavailable
Content-Type: application/json

{ "error": "Model unavailable" }
```

- The body never contains model ids, provider messages or credentials (FR-012).
- The server writes one stderr line: `Chat request failed: no model available.`, with the model ids
  tried and the error name. It never contains the prompt, the answer or the provider message.

### 2.3 Existing error responses: unchanged and checked first

The handler checks errors in this order:

| Condition | Status |
| --- | --- |
| Malformed JSON | 400 |
| `UnknownStrategyError` | 422 |
| `ConversationNotFoundError` | 404 |
| `RequestTimeoutError` (the HTTP deadline) | 504. Wins over 503 even when models were failing |
| A `ModelUnavailableError` anywhere in the error's `cause` or `AggregateError.errors` chain | **503** |
| Anything else | 500 |

### 2.4 Failures that never produce 503

These keep the behavior they have today:

| Step | Behavior on model exhaustion |
| --- | --- |
| Summarizer (`context`) | Caught. The turn goes on without the new summary |
| Router | Falls back to `react` with the fixed reason. The `fallback` event (`succeeded: false`) is still in the trace |
| Learning reflector | Runs in the background after the turn. The error is logged and has no effect on the response |

## 3. Module APIs

### `src/agents/model.ts` (changed)

```ts
export interface ModelConfig { apiKey: string; primary: string; reserve?: string }
export function readModelConfig(env: Record<string, string | undefined>): ModelConfig;

export class ModelUnavailableError extends Error {
  readonly models: readonly string[];
  constructor(models: readonly string[], options?: { cause?: unknown });
}

export function isTransientModelError(error: unknown): boolean;
export type FallbackReason =
  "timeout" | "rate_limit" | "server_error" | "request_rejected" | "network";
export function fallbackReasonOf(error: unknown): FallbackReason;

/** A ChatOpenAI whose _generate retries the primary and fails over to the reserve (R1, R2). */
export class ResilientChatOpenAI extends ChatOpenAI { /* overrides _generate only */ }

/** Unchanged call shape: `createModel()` still satisfies `() => BaseChatModel`. */
export function createModel(options?: {
  env?: Record<string, string | undefined>;   // default: process.env
  fetch?: typeof fetch;                        // tests only
  stopAfterAttempt?: number;                   // tests only; default 2
}): ResilientChatOpenAI;
```

### `src/agents/model-call-log.ts` (new)

```ts
export interface FallbackRecord {
  from: string; to: string; reason: FallbackReason; attempts: number; succeeded: boolean;
}
export class ModelCallLog {
  get fallbacks(): readonly FallbackRecord[];
  get served(): readonly string[];
  recordFallback(record: FallbackRecord): void;  // no-op after close()
  recordServed(modelId: string): void;           // no-op after close()
  close(): void;
}
export function runWithModelCallLog<T>(log: ModelCallLog, fn: () => Promise<T>): Promise<T>;
export function currentModelCallLog(): ModelCallLog | undefined;
```

### `src/agents/types.ts` (changed)

```ts
export interface FallbackTraceEvent {
  type: "fallback"; from: string; to: string;
  reason: FallbackReason; attempts: number; succeeded: boolean;
}
export type ChatTraceEvent = (
  | ReasoningTraceEvent | SummarizeTraceEvent | RouteTraceEvent | FallbackTraceEvent
) & { node: GraphNodeName };
// ReasoningTraceEvent and ReasoningMetrics: unchanged.
```

### `src/agents/production-graph.ts` (changed)

- `runProductionTurn` runs `graph.invoke` inside `runWithModelCallLog(new ModelCallLog(), …)` and
  calls `close()` in a `finally` block.
- The `context`, `router` and strategy nodes put their new `FallbackRecord`s at the start of their
  segment as `fallback` events.
- `ResponseInput` gains `modelUsed: string | null`.

### `src/services/chat.ts` (changed)

- `ChatResult.metrics` gains `modelUsed: string | null`, filled from `ResponseInput.modelUsed`.
- It re-exports `ModelUnavailableError`, so the HTTP edge does not import from `src/agents/`.

### `src/http/server.ts` (changed)

- The response schema adds the `fallback` event (§2.1) and `metrics.modelUsed`.
- The error handler adds the 503 branch, after 504 and before 500.
- A pure `findModelUnavailable(error: unknown): ModelUnavailableError | undefined` walks `cause` and
  `AggregateError.errors`. It is cycle-safe and stops at depth 8.

## 4. Unchanged surfaces

- The arena and the bench:
  - no new output and no schema change;
  - they get the same retry and failover through `createModel()`;
  - an exhausted model there surfaces as their existing error output. The `Model fallback:` line
    goes to stderr.
- The MCP server makes no model calls, so it is untouched and its stdout rule still holds.
- `ReasoningTraceEvent`, `ReasoningMetrics`, `invokeStructuredOutput`, `FirstCallUsageRecorder` and
  every strategy's code.
