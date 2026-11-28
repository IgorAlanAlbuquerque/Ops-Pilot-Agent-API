# HTTP Contract: Chat

## `POST /chat`

Content type: `application/json`.

### Request

```json
{
  "message": "Summarize the on-call state",
  "strategy": "react",
  "reflect": false
}
```

- `message` is required and must be a non-empty string after trimming.
- `strategy` is optional, defaults to `react`, and must name a registered base strategy. Built-ins: `react`, `plan-and-execute`.
- `reflect` is optional, defaults to `false`, and must be a boolean.
- The service supplies `maxIterations: 10`; clients do not set it in this request contract.

### Success: `200 OK`

Returns the selected strategy's result without a wrapper:

```json
{
  "answer": "There are three firing alerts.",
  "trace": [
    { "type": "observation", "content": "..." },
    { "type": "answer", "content": "There are three firing alerts." }
  ],
  "metrics": {
    "llmCalls": 1,
    "latencyMs": 125
  }
}
```

The response contains exactly `answer`, `trace`, and `metrics`.

### Invalid request: `400 Bad Request`

Returns Zod-style issues for invalid fields. Malformed JSON is also returned as a 400 in this error family.

```json
{
  "issues": [
    {
      "code": "invalid_type",
      "path": ["message"],
      "message": "Expected string"
    }
  ]
}
```

### Unknown strategy: `422 Unprocessable Entity`

The body is structurally valid but the requested base strategy is not registered. No strategy is invoked.

```json
{
  "error": "Unknown strategy",
  "strategy": "unknown"
}
```

### Strategy deadline exceeded: `504 Gateway Timeout`

The route returns this response when strategy execution has not settled within 180 seconds:

```json
{
  "error": "Request timed out"
}
```

The response deadline does not currently cancel the underlying strategy execution.
