# Data Model: Request State Analytics

## RequestStateSummary

Aggregate values for the selected request-start window.

| Field | Type | Constraints |
|---|---|---|
| `since` | Duration string | Required; `1m` through `30d`, integer amount with `m`, `h`, or `d` |
| `from` | ISO-8601 timestamp | Required; inclusive lower boundary computed from the current time |
| `to` | ISO-8601 timestamp | Required; request-time snapshot used to compute `from` |
| `total` | Non-negative integer | Count of persisted requests whose `startedAt` is within `[from, to]` |
| `errors` | Non-negative integer | Count of included requests whose status is `error` |
| `promptTokens` | Non-negative integer | Sum of non-null persisted provider-reported prompt-token counts; `0` if none are recorded |
| `requestsWithPromptTokens` | Non-negative integer | Number of included requests contributing a prompt-token value |
| `cost` | Non-negative number or `null` | `0` for an empty window or all-free usage; `null` if any included paid or unknown model has unpriced usage |
| `p50DurationMs` | Non-negative number or `null` | Nearest-rank p50 over all included request durations; `null` for no requests |
| `p95DurationMs` | Non-negative number or `null` | Nearest-rank p95 over all included request durations; `null` for no requests |

For percentile `p` and `n` sorted durations, use the value at one-based position `ceil(p * n)`. Failed requests are included.

## RouteSummary

Each route group contains a `route` key (one existing route name or `null` for unknown) and the same aggregate fields: `total`, `errors`, `promptTokens`, `requestsWithPromptTokens`, `cost`, `p50DurationMs`, and `p95DurationMs`.

## ModelSummary

Each model group contains a `model` key (model identifier or `null` for unknown) and the same aggregate fields. A model identifier ending in `:free` has cost `0`; without a price source, non-free model cost is `null`.

## RequestStateResponse

The endpoint response contains one overall `summary` object, a `byRoute` array of `RouteSummary`, and a `byModel` array of `ModelSummary`. Known grouping keys are sorted lexicographically; an unknown (`null`) group, when present, is last. Empty windows return empty grouping arrays.

## Source projection and validation rules

- The store query selects only `route`, `modelUsed`, `promptTokens`, `status`, `startedAt`, and `durationMs`.
- Time membership is `startedAt >= from` and `startedAt <= to`.
- `since` is parsed at the HTTP boundary, defaults to `24h`, and is bounded to 1 minute through 30 days.
- Null prompt-token values are excluded from the sum and contributor count but their requests remain included in all other measures.
- Requests with a null route/model are represented in an explicit group with a JSON `null` key.
- No request ID, user ID, metrics JSON, message/answer content, or trace payload is included in the response.
