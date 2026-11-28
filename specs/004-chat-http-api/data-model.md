# Data Model: Chat HTTP API

The endpoint introduces request/response data at the HTTP boundary; it does not add persisted entities or database migrations.

## ChatRequest

Represents one operator request sent to `POST /chat`.

| Field | Type | Required | Rules |
|-------|------|----------|-------|
| `message` | string | Yes | Must contain at least one non-whitespace character; trimmed before strategy execution |
| `strategy` | string | No | Defaults to `react`; structural validation requires a string, then catalog lookup determines whether it is registered |
| `reflect` | boolean | No | Defaults to `false`; when true, Reflection decorates the selected base strategy |

## StrategyCatalog

Maps the registered base strategy name to a `ReasoningStrategy`.

| Name | Strategy |
|------|----------|
| `react` | ReAct reasoning strategy |
| `plan-and-execute` | Plan-and-Execute reasoning strategy |

Reflection is a per-request decoration and does not add reflected names to the base catalog. The selected strategy receives `ReasoningInput` with the request message and the HTTP default of 10 maximum iterations.

## ChatResult

The successful HTTP representation of a `ReasoningResult`.

| Field | Type | Meaning |
|-------|------|---------|
| `answer` | string | Operator-facing strategy response |
| `trace` | array of typed trace events | Reasoning and operational events produced by the strategy |
| `metrics.llmCalls` | integer | Number of model calls reported by the strategy, including Reflection calls when enabled |
| `metrics.latencyMs` | number | Strategy elapsed time in milliseconds |

## ChatError

Error representation at the HTTP boundary.

| Field | Type | Meaning |
|-------|------|---------|
| `error` | string | Human-readable high-level error for unknown strategy or timeout |
| `strategy` | string | Requested name, included for unknown-strategy responses |
| `issues` | array | Validation/parser details for an invalid request |

## Request lifecycle

1. Parse JSON and validate `ChatRequest`.
2. Resolve `strategy` in `StrategyCatalog`.
3. Optionally wrap the selected base strategy with Reflection.
4. Invoke the strategy with the message and iteration limit.
5. Return its `ChatResult`, or return a 504 error when the request deadline wins.

If timeout wins, the HTTP response is final even if the underlying strategy later settles. The current strategy contract does not cancel that underlying work.
