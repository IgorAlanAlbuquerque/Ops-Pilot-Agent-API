# Implementation Plan: Persisted Request Tracing

**Branch**: `017-persisted-request-tracing` | **Date**: 2026-12-01 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/017-persisted-request-tracing/spec.md`

## Summary

Add request correlation and durable operational evidence to the existing `/chat` flow. The HTTP boundary will assign a UUID before parsing the request, include it in success and handled-error responses, and persist the final status, duration, existing metrics, and ordered trace before sending the response. A new read endpoint will return the request record and trace. Request/trace persistence uses the existing SQLite file and prepared-statement conventions; request-path operational logs use a metadata-only, newline-delimited JSON logger.

## Technical Context

**Language/Version**: TypeScript ESM, strict mode, Node.js 22 LTS

**Primary Dependencies**: Express, Zod, Node.js `node:sqlite`; no new package dependencies

**Storage**: Existing local SQLite database at `OPSPILOT_DB` (default `data/opspilot.db`), with new `requests` and `trace_events` tables

**Testing**: `node:test` via `tsx`; focused logger, persistence, HTTP contract, and integration tests; `npm run typecheck` and `npm run test`

**Target Platform**: Node.js HTTP service

**Project Type**: TypeScript backend/web service

**Performance Goals**: No new latency SLO is specified. Request lookup reads one record and its ordered trace, with an index on the trace's request identifier.

**Constraints**: Use idempotent DDL and prepared statements; validate external inputs and persisted shapes with Zod; generate UUIDs at the HTTP edge; preserve trace order with a sequence independent of timestamps; do not include content, trace payloads, or raw errors in logs; persist before returning a successful response; surface persistence failures instead of silently omitting evidence.

**Scale/Scope**: Capture all `POST /chat` responses, including handled validation and processing errors; support retrieval of one request and its trace. No retention policy, analytics endpoint, authentication mechanism, or changes to CLI/arena/bench/MCP output are introduced. Deployment network controls are responsible for restricting operational lookups.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Status | Application |
|---|---|---|
| I. Explicit layers and boundary validation | PASS | Request IDs and HTTP contracts stay at the Express boundary; record/trace shapes are Zod-validated; SQLite I/O stays in an injected store adapter. |
| II. Explicit errors and edge effects | PASS | Persistence and logging are boundary effects. A failed persistence operation is surfaced; it is not converted into a successful response with missing trace data. |
| III. Tests and types are part of delivery | PASS | Add deterministic `node:test` coverage for store ordering/reopen behavior, HTTP success/error contracts, and log safety; run typecheck and tests. |
| IV. Security by default | PASS WITH DEPLOYMENT ASSUMPTION | Logs exclude request content, trace payloads, and raw errors. The service currently has no application authentication; deployment ingress/network policy must restrict `GET /requests/:id` to operational callers. Trace payloads are persisted and retrievable as explicitly requested. |
| V. Spec Kit and controlled changes | PASS | Work is scoped to the active feature and follows the required specify → plan → tasks → implement sequence. |

No constitution gate failure remains under the access-boundary assumption documented in the spec.

## Phase 0: Research

See [research.md](./research.md). Repository evidence confirms the HTTP boundary is the appropriate owner of request IDs and response shaping, while the SQLite adapters and their tests provide established patterns for idempotent schema creation, prepared statements, and in-memory/file-backed validation. Existing trace events already carry a typed `node`; persistence therefore records the validated event without changing strategy behavior.

## Phase 1: Design

See [data-model.md](./data-model.md), [contracts/http-api.md](./contracts/http-api.md), [contracts/operational-logs.md](./contracts/operational-logs.md), and [quickstart.md](./quickstart.md).

### Key design decisions

1. **Request identity and lifecycle**: Generate a UUID for each `POST /chat` before JSON parsing so malformed JSON and schema-validation responses also carry the identifier in the body and `X-request-Id` header. Keep the ID in request-scoped response locals; do not trust a client-supplied identifier.
2. **Capture at the HTTP boundary**: Inject a request-record store into `createChatApp`. Record `id`, optional `userId`, selected `route`, `modelUsed`, real `promptTokens`, chat `latencyMs`, `ok`/`error` status, HTTP status code, elapsed duration, full validated metrics when available, and trace before sending the response. Handled errors receive a record with nullable metrics and an empty trace when the strategy did not return one.
3. **SQLite schema and ordering**: Add `requests` and `trace_events` to the same configured database. Store metric and event payloads as JSON, store `node` separately for querying, and add an integer per-request sequence plus an index. Insert/finalize the parent and its trace atomically; retrieve events with `ORDER BY sequence`.
4. **Read contract**: Add `GET /requests/:id` with UUID parameter validation. Return the record and ordered trace for a known ID; return 404 for an unknown ID. The response exposes the trace payloads as requested. This endpoint relies on deployment ingress/network restrictions; this feature does not invent an application authentication scheme.
5. **Structured logs**: Add `src/obs/logger.ts` for one JSON object per line on stderr. The request-path log contract accepts only allow-listed event names and metadata fields (`requestId`, `node`, `type`, `route`, prompt tokens, status, duration, and fixed error category), never arbitrary error objects or event payloads. Replace request-path text/error logging with structured events; preserve non-HTTP CLI and MCP output behavior.
6. **Failure behavior**: A store failure must not be hidden. Do not send a success response until the record and trace commit; if that commit fails, return the existing generic processing failure shape with the request ID where possible and emit only a safe failure category.
7. **Dependencies and tests**: Reuse the current Node, Express, Zod, and `node:sqlite` stack. Tests use in-memory SQLite or temporary database files and injected fake chat services; they make no provider network calls.

### Post-design Constitution Check

| Principle | Status | Evidence |
|---|---|---|
| I. Explicit layers and boundary validation | PASS | The HTTP controller owns correlation and HTTP status; the typed store contract separates persistence from the request handler; request IDs, route parameters, metrics, and trace shapes are validated. |
| II. Explicit errors and edge effects | PASS | SQLite writes occur in the store adapter; the handler awaits finalization before responding; write failures are surfaced and logged without raw payloads. |
| III. Tests and types are part of delivery | PASS | The design includes focused persistence, HTTP, logger, and ordering tests, plus full project typecheck/test commands. |
| IV. Security by default | PASS WITH DEPLOYMENT ASSUMPTION | Log fields are allow-listed and payload-free. The deployment boundary must restrict the payload-bearing lookup route because the application has no auth layer. |
| V. Spec Kit and controlled changes | PASS | Changes remain limited to request observability, its contracts, and the HTTP startup wiring. |

## Project Structure

### Documentation (this feature)

```text
specs/017-persisted-request-tracing/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── http-api.md
│   └── operational-logs.md
└── tasks.md
```

### Source Code (repository root)

```text
src/
├── http/
│   ├── server.ts
│   └── server.test.ts
├── models/
│   └── request-store.ts
├── obs/
│   ├── logger.ts
│   └── logger.test.ts
├── store/
│   ├── sqlite-request-store.ts
│   └── sqlite-request-store.test.ts
└── index.ts
```

**Structure Decision**: Extend the existing single `src/` TypeScript service. Keep HTTP request orchestration at `src/http/`, define the persistence contract under `src/models/`, implement SQLite persistence under `src/store/`, and isolate structured log output under the requested `src/obs/` module. Update `src/index.ts` only to wire and close the additional store.

## Complexity Tracking

No constitution violations or additional architectural projects require justification.
