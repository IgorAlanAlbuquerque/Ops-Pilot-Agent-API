# Implementation Plan: Request State Analytics

**Branch**: `018-request-state-analytics` | **Date**: 2026-12-02 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/018-request-state-analytics/spec.md`

## Summary

Add `GET /state` to summarize persisted chat request volume, errors, known prompt-token totals, cost availability, and request-duration p50/p95 over a validated `since` window. Return overall, route, and model aggregates without exposing request content or trace payloads. Reuse the existing SQLite request records, indexed time-window lookup, and a pure aggregation function; unknown paid-model costs remain `null`.

## Technical Context

**Language/Version**: TypeScript ESM, strict mode, Node.js 22 LTS

**Primary Dependencies**: Express, Zod, Node.js `node:sqlite`; no new packages

**Storage**: Existing `requests` table in `OPSPILOT_DB` (`data/opspilot.db` by default); add an idempotent index on `started_at`

**Testing**: `node:test` via `tsx`; focused time-window/store, aggregation, HTTP contract, and typecheck tests; `npm run typecheck` and `npm run test`

**Target Platform**: Node.js HTTP service

**Project Type**: TypeScript backend/web service

**Performance Goals**: Bound the query to a validated window of at most 30 days and use an index on request start time; no separate latency SLO or maximum request volume was specified.

**Constraints**: Use prepared statements and idempotent DDL; validate `since` and response data with Zod; use one injected-clock snapshot for both time bounds; include records at both inclusive boundaries; sum only persisted provider-reported first-call `promptTokens`; calculate nearest-rank percentiles over `durationMs`; never invent prices; return aggregates only.

**Scale/Scope**: One read-only endpoint and an additive index over existing request records. No new request fields, price catalog, output-token collection, retention policy, user-level breakdown, or per-request trace exposure.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Status | Application |
|---|---|---|
| I. Explicit layers and boundary validation | PASS | Validate `since` and response shape at the HTTP boundary; keep window lookup in the SQLite adapter and aggregation in a pure service. |
| II. Explicit errors and edge effects | PASS | Clock and SQLite reads remain injected/boundary effects; malformed ranges return a clear client error; pure aggregation has no I/O. |
| III. Tests and types are part of delivery | PASS | Add deterministic `node:test` coverage for window validation, aggregation, ordering, HTTP responses, and run typecheck/full tests. |
| IV. Security by default | PASS | The endpoint returns aggregate metadata only, never messages, answers, or traces; deployment ingress continues to restrict operational endpoints. |
| V. Spec Kit and controlled changes | PASS | The plan follows the approved specification and limits changes to the state-summary contract, request-store query, service, and endpoint. |

No constitution gate failures or unresolved decisions remain.

## Phase 0: Research

See [research.md](./research.md). The existing request store already persists route, selected model, first-call real prompt-token count, request status, start time, and elapsed duration. The design extends this store with a bounded `started_at` query and index, then uses a pure aggregator for deterministic nearest-rank percentiles and safe unknown-cost handling.

## Phase 1: Design

See [data-model.md](./data-model.md), [contracts/http-api.md](./contracts/http-api.md), and [quickstart.md](./quickstart.md).

### Key design decisions

1. **Time-window parsing**: Accept integer minute/hour/day durations from 1 minute to 30 days; default to 24 hours. Parse at the HTTP boundary and compute one UTC `to` snapshot and its `from` lower boundary from the injected clock. The query includes `started_at >= from AND started_at <= to`.
2. **Minimal store projection**: Extend the request-store contract with a `listInRange(from, to)` read returning only `route`, `modelUsed`, `promptTokens`, `status`, `durationMs`, and `startedAt`. Add an idempotent index on `requests.started_at`; use a prepared statement and do not load metrics JSON or trace events.
3. **Pure aggregation**: Add a typed request-state summary model and pure service that builds overall, route, and model groups. Count `status === "error"`, sum non-null prompt token counts, and separately count requests contributing token values.
4. **Cost semantics**: A model ID ending in `:free` has numeric cost `0`, regardless of missing prompt-token data. No paid price catalog exists, so any group with paid or unknown-model records reports `cost: null`; the overall cost is `null` if any included record makes the total unknowable. An empty window costs `0`.
5. **Percentiles**: Calculate p50 and p95 from all included `durationMs` values, including failures, with nearest rank `ceil(p*n)` using one-based sorted positions. Empty windows return `null` percentiles.
6. **Grouping and deterministic output**: Group separately by route and model. Keep `null` as the explicit unknown key, include it in overall metrics, sort known group keys lexicographically, and put the unknown group last.
7. **Privacy and errors**: `GET /state` returns only validated aggregate fields. Invalid `since` values return 400; database failures go through the existing HTTP error path and are not represented as a successful empty summary.
8. **Testing**: Use in-memory SQLite and a fixed clock; test exact inclusive boundaries, 30-day range limits, missing token values, paid/free/unknown models, nearest-rank cases, group ordering, and response validation without provider calls.

### Post-design Constitution Check

| Principle | Status | Evidence |
|---|---|---|
| I. Explicit layers and boundary validation | PASS | `since` and output are Zod-validated; SQLite lookup and pure summarization remain distinct layers. |
| II. Explicit errors and edge effects | PASS | The clock is injected, DB access stays in the store, and database failures are surfaced rather than silently becoming empty statistics. |
| III. Tests and types are part of delivery | PASS | Deterministic store/service/controller tests cover window, grouping, cost, token, and percentile contracts. |
| IV. Security by default | PASS | Only aggregate request metadata leaves the service; event payloads and conversation data are not selected or returned. |
| V. Spec Kit and controlled changes | PASS | The design is confined to the active feature and follows the required workflow. |

## Project Structure

### Documentation (this feature)

```text
specs/018-request-state-analytics/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   └── http-api.md
└── tasks.md
```

### Source Code (repository root)

```text
src/
├── http/
│   ├── server.ts
│   └── server.test.ts
├── models/
│   ├── request-store.ts
│   └── request-state.ts
├── services/
│   ├── request-state.ts
│   └── request-state.test.ts
└── store/
    ├── sqlite-request-store.ts
    └── sqlite-request-store.test.ts
```

**Structure Decision**: Extend the existing single `src/` service. Keep the summary schema/types in `src/models/request-state.ts`, deterministic aggregation in `src/services/request-state.ts`, the indexed time-window query in the existing SQLite request store, and HTTP parameter/response handling in the existing server and tests.

## Complexity Tracking

No constitution violations or additional architectural projects require justification.
