# Operational Log Contract

Each event emitted through `src/obs/logger.ts` is one JSON object followed by exactly one newline, written to stderr. A typical entry has the following shape:

```json
{
  "timestamp": "2026-12-01T12:00:00.000Z",
  "level": "error",
  "event": "chat.request.failed",
  "requestId": "7ebd8a12-75ce-4a2d-b1ab-a97d50e5f91a",
  "metadata": {
    "statusCode": 503,
    "errorType": "ModelUnavailableError"
  }
}
```

The logger accepts stable event names and allow-listed scalar metadata only. It MUST NOT serialize the request body, user message, assistant answer, trace event or payload, tool arguments/results, raw error message, stack, provider response, or credentials. A logging call emits one line; errors in request processing are represented by safe error categories rather than arbitrary error objects.

This contract applies to HTTP request-path operational events introduced or changed by this feature. Existing CLI, arena, bench, and MCP protocol output remains unchanged.
