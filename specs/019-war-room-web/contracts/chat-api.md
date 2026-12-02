# Chat API Contract for the Web UI

The browser calls:

```text
POST <configured-origin>/opspilot/chat
```

For `https://ops.example.com`, the effective endpoint is `https://ops.example.com/opspilot/chat`.

## Chat Request

```json
{
  "message": "List active incidents",
  "conversationId": "optional UUID",
  "userId": "optional user identifier",
  "strategy": "optional",
  "reflect": false
}
```

The UI sends a trimmed non-empty message and omits optional fields when not applicable.

## Success: 200

Validate and render:

- `conversationId`
- `answer`
- `trace`
- `metrics`

## Pending: 202

A 202 response renders a pending approval card. Its example shape is:

```json
{
  "pending": true,
  "prompt": "Review the proposed action",
  "trace": []
}
```

The existing API has no decision endpoint. Approval and denial therefore update only the local card state until a decision contract is implemented.

## Errors

Handle 400, 422, 404, 503, 504, and network/CORS failures with concise messages and a recovery action. Preserve valid configuration and usable conversation state.

## CORS

When `OPSPILOT_CORS_ORIGINS` contains the Vite origin, the server permits:

- `Access-Control-Allow-Origin: <exact allowlisted origin>`
- `Access-Control-Allow-Methods: GET,POST,OPTIONS`
- `Access-Control-Allow-Headers: Content-Type,Authorization,X-Request-Id`
- Successful `OPTIONS` preflight responses
