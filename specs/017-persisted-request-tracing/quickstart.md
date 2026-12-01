# Quickstart: Persisted Request Tracing

## Prerequisites

- Node.js 22 LTS and the repository's installed dependencies.
- Tests use fake chat strategies and SQLite `:memory:` or isolated temporary files; no provider credentials or live model calls are required.
- For a deployed service, restrict `GET /requests/:id` at the deployment ingress/network boundary because the returned trace includes event payloads.

## Validation scenarios

1. **Successful correlation and retrieval**
   - Submit a valid `POST /chat`.
   - Confirm `requestId` in the JSON body equals the `X-request-Id` header.
   - Retrieve `GET /requests/{requestId}`.
   - Confirm the request metrics are present and trace events match the response trace order.

2. **Handled errors**
   - Submit malformed JSON, an invalid request body, and a request that produces a handled service error.
   - Confirm each response includes the same request ID in its body and header.
   - Retrieve each ID and confirm its status and duration are present; metrics may be `null` when no valid result was produced.

3. **Ordering and empty traces**
   - Persist multiple events with equal timestamps and confirm retrieval follows recorded sequence.
   - Persist a request with no trace events and confirm retrieval returns `trace: []`.
   - Query an unknown UUID and confirm a 404 with no unrelated data.

4. **Log safety and persistence**
   - Capture emitted log lines, parse each line as one JSON object, and assert no message, answer, tool payload, raw error, stack, or credential appears.
   - Close and reopen a temporary SQLite database; confirm the request and its ordered trace remain available.

## Commands

Run the repository checks after implementation:

```powershell
npm run typecheck
npm run test
```

Focused coverage belongs in `src/obs/logger.test.ts`, `src/store/sqlite-request-store.test.ts`, and `src/http/server.test.ts`. Existing project test conventions use `node:test` via `tsx`; all HTTP tests should use injected fakes and avoid live model calls.

## Contract references

- HTTP requests and response shapes: [contracts/http-api.md](./contracts/http-api.md)
- Metadata-only line-oriented logging: [contracts/operational-logs.md](./contracts/operational-logs.md)
- Persisted records and validation rules: [data-model.md](./data-model.md)
