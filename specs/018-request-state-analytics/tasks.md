---

description: "Implementation tasks for request state analytics"
---

# Tasks: Request State Analytics

**Input**: Design documents from `specs/018-request-state-analytics/`

**Prerequisites**: `plan.md`, `spec.md`, `research.md`, `data-model.md`, `contracts/http-api.md`

**Tests**: Tests are included because the project constitution requires tests for all new logic, and the plan specifies deterministic store, service, and HTTP coverage.

**Organization**: Tasks are grouped by user story so each story can be implemented and verified as an incremental deliverable.

## Phase 1: Setup

**Purpose**: Project initialization and basic structure.

No setup changes or new dependencies are required; the existing TypeScript, Express, Zod, SQLite, and `node:test` setup is used.

---

## Phase 2: Foundational

**Purpose**: Define shared contracts and the bounded request lookup required by both user stories. Complete this phase before story implementation.

- [X] T001 [P] Add tests for `since` validation and request-state response schemas in `src/models/request-state.test.ts`, covering the required integer `m`/`h`/`d` duration from 1 minute through 30 days and the documented nullable/non-negative aggregate fields.
- [X] T002 [P] Add SQLite request-range tests in `src/store/sqlite-request-store.test.ts` for inclusion at both `from` and `to`, exclusion immediately outside `[from, to]`, and selection of request metadata only.
- [X] T003 Define strict request-state types and Zod schemas in `src/models/request-state.ts`. Preserve the data-model constraints verbatim: `since`: “Required; `1m` through `30d`, integer amount with `m`, `h`, or `d`”; `from`: “Required; inclusive lower boundary computed from the current time”; `to`: “Required; request-time snapshot used to compute `from`”; `total`: “Non-negative integer. Count of persisted requests whose `startedAt` is within `[from, to]`”; `errors`: “Non-negative integer. Count of included requests whose status is `error`”; `promptTokens`: “Non-negative integer. Sum of non-null persisted provider-reported prompt-token counts; `0` if none are recorded”; `requestsWithPromptTokens`: “Non-negative integer. Number of included requests contributing a prompt-token value”; `cost`: “Non-negative number or `null`. `0` for an empty window or all-free usage; `null` if any included paid or unknown model has unpriced usage”; `p50DurationMs`: “Non-negative number or `null`. Nearest-rank p50 over all included request durations; `null` for no requests”; `p95DurationMs`: “Non-negative number or `null`. Nearest-rank p95 over all included request durations; `null` for no requests”.
- [X] T004 Extend the request-store contract with a typed inclusive range lookup in `src/models/request-store.ts`, accepting the captured `from` and `to` timestamps and returning only fields needed for aggregation.
- [X] T005 Add an idempotent `requests.started_at` index and a prepared, inclusive `[from, to]` query to `src/store/sqlite-request-store.ts`; return only request metadata and propagate SQLite errors.

**Checkpoint**: Shared schemas and the bounded, privacy-preserving persistence query are ready for story work.

---

## Phase 3: User Story 1 - Review Recent Request Health (Priority: P1) 🎯 MVP

**Goal**: Expose overall request totals, errors, recorded prompt-token usage, known/unknown cost, and nearest-rank duration percentiles over the selected time window.

**Independent Test**: With a fixed clock and seeded in-memory request records, call `GET /state` and verify the default and explicit windows, overall aggregates, empty-window behavior, and a clear 400 response for invalid durations.

### Tests for User Story 1

- [X] T006 [P] [US1] Add deterministic overall-aggregation tests in `src/services/request-state.test.ts` for request/error counts, recorded prompt-token sums and contributor counts, free/paid/unknown cost semantics, empty input, and nearest-rank p50/p95 including failed requests.
- [X] T007 [P] [US1] Add HTTP tests in `src/http/server.test.ts` for `GET /state`, the `24h` default, valid explicit `since`, invalid/out-of-range `since` returning 400, and the absence of request or conversation payloads.

### Implementation for User Story 1

- [X] T008 [US1] Implement the injected-clock request-state service in `src/services/request-state.ts`: capture one `to` timestamp, derive `from`, query the request store, and calculate overall counts, recorded prompt-token measures, cost availability, and nearest-rank duration percentiles.
- [X] T009 [US1] Add `GET /state` handling in `src/http/server.ts`, validate/default `since` and validate the response with the request-state Zod schemas from `src/models/request-state.ts`, delegate to the service, and surface storage failures through the existing error path.

**Checkpoint**: User Story 1 is independently usable for overall recent request health without provider calls or exposure of request-level content.

---

## Phase 4: User Story 2 - Compare Routes and Models (Priority: P2)

**Goal**: Add route and model breakdowns with the same aggregate measures as the overall summary, including explicit unknown groups.

**Independent Test**: Seed requests across multiple routes and models, including missing keys, and verify each group independently, with known keys in lexical order and `null` last.

### Tests for User Story 2

- [X] T010 [P] [US2] Add service tests in `src/services/request-state.test.ts` for per-route and per-model counts, errors, tokens, costs, and percentiles, including explicit `null` groups and lexical ordering with unknown groups last.
- [X] T011 [P] [US2] Add HTTP contract tests in `src/http/server.test.ts` verifying `byRoute` and `byModel` contain the service aggregates and preserve explicit JSON `null` group keys.

### Implementation for User Story 2

- [X] T012 [US2] Extend the request-state aggregation in `src/services/request-state.ts` to return `byRoute` and `byModel` aggregates using the same metrics and cost rules as the overall summary, sorting known keys lexically and placing a `null` group last.

**Checkpoint**: Both stories are independently verifiable; the endpoint provides overall and grouped aggregates without returning request identifiers or trace data.

---

## Phase 5: Polish & Cross-Cutting Validation

**Purpose**: Verify the full implementation and its documented usage.

- [X] T013 Run `npm run typecheck` and `npm run test` from `package.json`, then validate the default, range-boundary, grouping, empty-window, and invalid-input scenarios in `specs/018-request-state-analytics/quickstart.md`.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: No changes required.
- **Foundational (Phase 2)**: No dependency on story work; blocks both user stories.
- **User Stories (Phase 3+)**: Start after the foundational phase. US2 depends on US1 because it extends the service and response introduced there.
- **Polish (Phase 5)**: Depends on both user stories being complete.

### User Story Dependencies

- **User Story 1 (P1)**: Starts after Phase 2; no dependency on another story.
- **User Story 2 (P2)**: Starts after User Story 1 because grouped results extend the P1 endpoint and aggregator.

### Within Each User Story

- Write the story's tests before implementing its service or endpoint behavior.
- Keep SQLite access in the request store and aggregation in the service; keep HTTP validation and error translation at the HTTP boundary.
- Complete service behavior before endpoint integration, then verify the story's independent test criteria.

### Parallel Opportunities

- T001 and T002 can be authored in parallel because they modify different test files.
- After Phase 2, T006 and T007 can be authored in parallel; T010 and T011 can also be authored in parallel.
- US2 must follow US1; the stories are not parallelizable because US2 extends the service and endpoint contract delivered by US1.

## Parallel Example: User Story 1

```text
Task: T006 - Add deterministic aggregate tests in src/services/request-state.test.ts
Task: T007 - Add endpoint tests in src/http/server.test.ts
```

## Implementation Strategy

### MVP First (User Story 1)

1. Complete Phase 2: Foundational schemas and bounded request lookup.
2. Complete Phase 3: User Story 1 overall summary and endpoint.
3. Validate its independent test criteria and run the focused tests.
4. Deliver the overall request-health summary as the MVP.

### Incremental Delivery

1. Complete shared foundation.
2. Deliver US1 and verify overall totals, tokens, cost semantics, and percentiles.
3. Add US2 breakdowns and verify route/model groups independently.
4. Run typecheck, the full test suite, and the quickstart scenarios.

## Notes

- `[P]` marks tasks that can proceed concurrently because they touch different files and have no unmet task dependency.
- `[US1]` and `[US2]` map directly to the prioritized stories in `spec.md`.
- The request query uses the inclusive `[from, to]` interval required by the specification and data model.
