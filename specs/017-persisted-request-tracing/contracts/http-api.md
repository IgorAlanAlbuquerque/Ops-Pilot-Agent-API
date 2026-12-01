# HTTP API Contract

## `POST /chat`

Every response to a `POST /chat` request includes a server-generated UUID in the `requestId` JSON field and the `X-request-Id` response header. The header and body values are identical. The identifier is created before JSON parsing so handled malformed-body and validation errors also receive it.

### Successful response

The existing response fields remain unchanged, with the additional `requestId` field:

```json
{
  "requestId": "7ebd8a12-75ce-4a2d-b1ab-a97d50e5f91a",
  "conversationId": "d91ed654-a15d-4435-9f22-1357f1a6097f",
  "answer": "Example answer",
  "trace": [],
  "metrics": {}
}
```

The abbreviated `trace` and `metrics` values above stand for the existing validated `/chat` shapes; this feature does not redefine their fields.

### Handled errors

Existing status codes and error fields are preserved. Add `requestId` to each error response body, including malformed JSON, Zod validation failures, unknown strategies, missing conversations, timeouts, unavailable models, and generic processing failures. Persist the final status and duration; metrics are `null` when no validated chat result exists.

## `GET /requests/:id`

The `:id` path parameter must be a UUID.

### `200 OK`

Return the request record and its full ordered trace:

```json
{
  "request": {
    "id": "7ebd8a12-75ce-4a2d-b1ab-a97d50e5f91a",
    "userId": "operator-1",
    "route": "react",
    "modelUsed": "test-model",
    "promptTokens": 23,
    "latencyMs": 250,
    "status": "ok",
    "startedAt": "2026-12-01T12:00:00.000Z",
    "completedAt": "2026-12-01T12:00:00.250Z",
    "statusCode": 200,
    "durationMs": 251,
    "metrics": {}
  },
  "trace": [
    {
      "sequence": 0,
      "node": "router",
      "payload": {
        "type": "route",
        "node": "router",
        "route": "react",
        "reason": "Example reason",
        "override": false
      }
    }
  ]
}
```

Trace events are returned in ascending `sequence` order. A valid request with no trace events returns an empty `trace` array.

### Errors

- `400 Bad Request`: invalid UUID path parameter, with the standard validation error shape.
- `404 Not Found`: no request record exists for the UUID; the response does not disclose other request data.

The endpoint returns trace payloads. The deployment ingress/network boundary MUST restrict it to operational callers; application-level authentication is outside this feature.
