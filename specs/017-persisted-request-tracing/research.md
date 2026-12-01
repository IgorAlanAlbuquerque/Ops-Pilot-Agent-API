# Research: Persisted Request Tracing

## Decision 1: Own correlation at the HTTP boundary

**Decision**: Generate a UUID for each `POST /chat` before the JSON body parser, retain it in request-scoped response state, and add it to both success and handled-error response bodies and the `X-request-Id` header.

**Rationale**: `src/http/server.ts` owns `/chat`, its Zod request/result validation, and the final error mapping. It is the only layer that can consistently correlate parser failures, request validation errors, service failures, and successful results without putting HTTP concerns into the agent graph or chat service.

**Alternatives considered**:

- Generate the ID in `src/services/chat.ts`: rejected because malformed JSON and HTTP validation failures happen before the service is called, and the service should not own HTTP headers.
- Accept an ID from the caller: rejected because the feature needs a dependable unique identifier and caller-provided values can collide or be misleading.

## Decision 2: Use a dedicated SQLite request store

**Decision**: Add a request store contract and a SQLite adapter that writes a `requests` parent row and ordered `trace_events` rows in the configured `OPSPILOT_DB` file.

**Rationale**: `src/store/sqlite-conversation-store.ts` and `src/store/sqlite-ops-store.ts` establish the local conventions: idempotent DDL, prepared statements, foreign keys, `DatabaseSync`, and a closeable store. A dedicated adapter keeps request observability separate from conversation and operational-domain storage while still using the same database file.

**Alternatives considered**:

- Add observability tables to the conversation store: rejected because request metrics and graph traces have a distinct lifecycle and should not become conversation-domain responsibilities.
- Write JSON files or logs instead of SQLite: rejected because the required lookup needs a durable indexed record and ordered event relationship.

## Decision 3: Persist the validated full event with an explicit order

**Decision**: Store each validated `ChatTraceEvent` as its structured payload, store its `node` in a dedicated column, and assign a monotonically increasing per-request sequence. Return events ordered by that sequence.

**Rationale**: `src/agents/types.ts` already defines chat-level trace events, including `node`; the HTTP boundary in `src/http/server.ts` validates the event union. An explicit sequence avoids relying on timestamp resolution and preserves emission order when timestamps tie.

**Alternatives considered**:

- Order only by timestamp: rejected because multiple events can share a timestamp and the requested order must remain deterministic.
- Store only selected event summaries: rejected because the requirement asks for trace payloads, and operators need the same event details the chat response exposes.

## Decision 4: Finalize request records before responding

**Decision**: Persist status, duration, available metrics, and trace before sending the corresponding response. For handled errors, persist the status with nullable metrics and an empty trace if no trace was produced. Surface persistence failures rather than silently returning a success response without its record.

**Rationale**: The successful response must have a retrievable persisted record. Existing handlers use explicit error mapping rather than success-shaped fallbacks. For failed request paths, the request ID still provides a searchable operational record even when strategy output is unavailable.

**Alternatives considered**:

- Fire-and-forget persistence after the response: rejected because a caller could immediately query an absent record and because write errors would be hidden.
- Fail the chat response for a trace-store failure but omit the request ID: rejected because the ID remains the useful correlation handle even when observability persistence fails.

## Decision 5: Introduce a payload-free structured logger

**Decision**: Add `src/obs/logger.ts` that emits one newline-delimited JSON object to stderr per logger event, with a fixed set of metadata fields. Replace request-path logging that currently emits free-form strings or raw errors; do not serialize chat content, event payloads, error messages, or stacks.

**Rationale**: Existing request-path diagnostics in `src/http/server.ts` use `console.error`, including raw errors. A narrow, allow-listed logger provides the requested consistent format and enforces the metadata-only boundary. Keeping stderr aligns with existing diagnostics and avoids changing CLI output or MCP stdio behavior.

**Alternatives considered**:

- Serialize arbitrary objects passed to a generic logger: rejected because error and payload objects could contain prompts, responses, tool data, or secrets.
- Route CLI, arena, bench, and MCP output through the new logger: rejected because those have established user-facing or protocol-specific output and are outside this HTTP feature.

## Decision 6: Keep access control at deployment ingress

**Decision**: Do not add a new application authentication scheme. Restrict `GET /requests/:id` through the deployment network/ingress boundary, as documented in the feature assumptions.

**Rationale**: The current HTTP service has no application auth layer. Adding authentication would require selecting credentials, identity, authorization, configuration, and error semantics beyond this request-tracing feature. The endpoint returns payload-bearing traces, so it must not be exposed outside the operator trust boundary.

**Alternatives considered**:

- Add a new auth mechanism as part of this feature: rejected pending a separate product/security design.
- Return payload-free trace summaries: rejected because the request explicitly requires trace payloads.
