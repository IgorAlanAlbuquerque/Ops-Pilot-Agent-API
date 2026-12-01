# HTTP API Contract

## `GET /state`

Returns aggregate state for persisted chat requests. This endpoint exposes aggregate metadata only and must be restricted to operational callers by the deployment network boundary.

### Query parameters

- `since` (optional): integer duration with suffix `m`, `h`, or `d`; defaults to `24h`. Valid range is one minute to 30 days inclusive. Invalid values return `400 Bad Request`.

The time window is computed using the server's request-time clock. A record is included when its request `startedAt` is on or after the inclusive lower boundary and no later than the captured current time.

### `200 OK`

```json
{
  "summary": {
    "since": "24h",
    "from": "2026-12-01T14:00:00.000Z",
    "to": "2026-12-02T14:00:00.000Z",
    "total": 5,
    "errors": 2,
    "promptTokens": 500,
    "requestsWithPromptTokens": 2,
    "cost": null,
    "p50DurationMs": 700,
    "p95DurationMs": 3100
  },
  "byRoute": [
    {
      "route": "plan-and-execute",
      "total": 2,
      "errors": 1,
      "promptTokens": 200,
      "requestsWithPromptTokens": 1,
      "cost": null,
      "p50DurationMs": 30,
      "p95DurationMs": 700
    },
    {
      "route": "react",
      "total": 2,
      "errors": 0,
      "promptTokens": 300,
      "requestsWithPromptTokens": 1,
      "cost": 0,
      "p50DurationMs": 500,
      "p95DurationMs": 1200
    },
    {
      "route": null,
      "total": 1,
      "errors": 1,
      "promptTokens": 0,
      "requestsWithPromptTokens": 0,
      "cost": null,
      "p50DurationMs": 3100,
      "p95DurationMs": 3100
    }
  ],
  "byModel": [
    {
      "model": "provider/model:free",
      "total": 2,
      "errors": 0,
      "promptTokens": 300,
      "requestsWithPromptTokens": 1,
      "cost": 0,
      "p50DurationMs": 500,
      "p95DurationMs": 1200
    },
    {
      "model": "provider/model-paid",
      "total": 2,
      "errors": 1,
      "promptTokens": 200,
      "requestsWithPromptTokens": 1,
      "cost": null,
      "p50DurationMs": 30,
      "p95DurationMs": 700
    },
    {
      "model": null,
      "total": 1,
      "errors": 1,
      "promptTokens": 0,
      "requestsWithPromptTokens": 0,
      "cost": null,
      "p50DurationMs": 3100,
      "p95DurationMs": 3100
    }
  ]
}
```

Groups use the same aggregate fields as `summary`. A `null` key identifies an unknown route or model. The response example is abbreviated and illustrative.

### Aggregate semantics

- `total`: included request count.
- `errors`: count of requests with error status.
- `promptTokens`: sum of recorded first-model-call provider prompt tokens; this is not total input-plus-output usage.
- `requestsWithPromptTokens`: included requests with a non-null recorded prompt-token value.
- `cost`: `0` for an empty window or only `:free` models; `null` when any included paid or unknown model cost cannot be priced.
- `p50DurationMs` and `p95DurationMs`: nearest-rank percentiles of all included `durationMs`, including failed requests. For sorted values and percentile `p`, select the one-based position `ceil(p * n)`. Empty windows return `null`.
- Known route/model groups are sorted lexicographically; a `null` group appears last.
- No request-level identifiers, user IDs, conversation text, answers, or trace payloads are returned.

### Errors

- `400 Bad Request`: invalid or out-of-range `since`, with a clear validation response.
- `500 Internal Server Error`: storage/query failure; the service must not disguise the failure as an empty summary.
