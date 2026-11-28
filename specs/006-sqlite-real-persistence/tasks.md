# Tasks: SQLite Real Persistence

**Input**: Design documents from `/specs/006-sqlite-real-persistence/`

**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md),
[data-model.md](./data-model.md), [contracts/sqlite-store-tools.md](./contracts/sqlite-store-tools.md)

**Tests**: Tests are required by the specification and project constitution. Use `:memory:` stores and fake
models; do not require MySQL, Sequelize, OpenRouter, or a live network database.

**Organization**: Tasks are grouped by user story so each persistence and tool capability can be verified independently.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel because files and dependencies do not overlap
- **[Story]**: Maps a task to US1, US2, or US3
- Every task includes an exact file path

## Phase 1: Setup

- [X] T001 Add `src/store/` and `src/store/sqlite-ops-store.test.ts` to the project structure in `src/store/`.
- [X] T002 Remove MySQL/Sequelize runtime and migration dependencies from `package.json` and `package-lock.json`;
  keep only dependencies required by Express, LangChain, Zod, and TypeScript/tsx.
- [X] T003 [P] Ensure `data/` is ignored and add the SQLite database directory policy to `.gitignore`.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Establish the shared domain contract and SQLite primitives required by every story.

- [X] T004 [P] Extend `src/models/ops-store.ts` with incident status filters, nullable incident `summary`,
  runbook records, service tier fields, and runbook lookup methods needed by `OpsStore`.
- [X] T005 [P] Add canonical service-tier and closed-domain Zod types to `src/models/ops-store.ts`;
  enforce service tiers as `tier1`, `tier2`, `tier3`, `tier4`, or `tier5`.
- [X] T006 [P] Update `src/models/in-memory-ops-store.ts` with incident summary support and runbook state;
  preserve benchmark isolation and existing alert/incident behavior.
- [X] T007 [P] Update the primary seed parser in `src/services/seed-data.ts` to validate the new service tier,
  incident summary, and runbook entities with Zod.
- [X] T008 Add `src/store/sqlite-ops-store.ts` skeleton using `DatabaseSync`; resolve the path from
  `OPSPILOT_DB` or default to `data/opspilot.db`, and accept `:memory:` unchanged.
- [X] T009 Implement idempotent `CREATE TABLE IF NOT EXISTS` DDL and domain `CHECK` constraints for
  `services`, `alerts`, `incidents`, and `runbooks` in `src/store/sqlite-ops-store.ts`.

**Checkpoint**: The shared contract and SQLite schema foundation are ready.

---

## Phase 3: User Story 1 - Preserve operational state after restart (Priority: P1) 🎯 MVP

**Goal**: Add a production SQLite store that persists services, alerts, incidents, and runbooks across process restarts.

**Independent Test**: Open a temporary file-backed store, seed data, open and resolve an incident with a summary,
close and reopen it, and verify services, alerts, and the incident remain readable.

### Tests for User Story 1

- [X] T010 [P] [US1] Add file reopen and `:memory:` tests in `src/store/sqlite-ops-store.test.ts` covering
  idempotent constructor DDL and preservation of open/resolved incidents.
- [X] T011 [P] [US1] Add prepared-operation and closed-domain tests in `src/store/sqlite-ops-store.test.ts`
  covering invalid tiers, severities, alert statuses, incident statuses, and partial-mutation prevention.

### Implementation for User Story 1

- [X] T012 [US1] Implement `listServices`, `listAlerts`, `listIncidents`, `openIncident`, and
  `resolveIncident` as parameterized prepared statements in `src/store/sqlite-ops-store.ts`.
- [X] T013 [US1] Implement incident identifier generation, nullable `resolved_at`, nullable `summary`,
  idempotent re-resolution, and explicit unknown-incident errors in `src/store/sqlite-ops-store.ts`.
- [X] T014 [US1] Implement foreign-key enforcement and explicit transaction boundaries for SQLite mutations in `src/store/sqlite-ops-store.ts`.
  in `src/store/sqlite-ops-store.ts`.
- [X] T015 [US1] Replace Sequelize composition in `src/index.ts` with `SqliteOpsStore`, start from
  `OPSPILOT_DB`/`data/opspilot.db`, and remove `DATABASE_URL` startup requirements.
- [X] T016 [US1] Add clean SQLite store shutdown and remove legacy Sequelize/MySQL shutdown hooks in `src/index.ts`.

**Checkpoint**: Production API state persists locally and independent file-backed restart tests pass.

---

## Phase 4: User Story 2 - Reproduce and validate operational scenarios deterministically (Priority: P2)

**Goal**: Provide an idempotent Mercadinho seed and preserve isolated benchmark/test state.

**Independent Test**: Seed an in-memory store twice and seed SQLite `:memory:` twice; verify exactly five
services, six alerts (three firing and three resolved), and three runbooks with no duplicate rows.

### Tests for User Story 2

- [X] T017 [P] [US2] Update `src/models/ops-store.test.ts` to verify exact five-service/five-seed counts,
  the three firing and three resolved split, and idempotent seeding in memory.
- [X] T018 [P] [US2] Add SQLite seed-count, foreign-key, and duplicate-seed tests in `src/store/sqlite-ops-store.test.ts`.

### Implementation for User Story 2

- [X] T019 [US2] Update `src/data/ops-seed.json` to the canonical Mercadinho scenario with exactly five
  services, six alerts (three firing/three resolved), no initial incidents, and checkout/payments/auth runbooks.
- [X] T020 [US2] Implement idempotent seed upserts for services, alerts, incidents, and runbooks using primary-key prepared statements in `src/store/sqlite-ops-store.ts`.
- [X] T021 [P] [US2] Update `src/services/seed-data.ts` and `src/data/ops-seed.json` validation to reject
  duplicate IDs, unknown service references, invalid timestamps, and seed counts outside the canonical scenario.
- [X] T022 [US2] Add an application seed entrypoint or update `src/seed.ts` so the SQLite store can be
  initialized and seeded explicitly, while benchmarks continue constructing `InMemoryOpsStore(primarySeed)`.
- [X] T023 [US2] Update benchmark composition so every C1/C2/C3 run starts from a fresh `InMemoryOpsStore(primarySeed)` in `src/bench.ts`; ensure no production SQLite file is opened.

**Checkpoint**: Seeded state is reproducible, idempotent, and benchmark scenarios remain isolated.

---

## Phase 5: User Story 3 - Operate incidents and runbooks through tools (Priority: P3)

**Goal**: Add read-only incident and runbook tools and improve every operational tool description with
purpose, usage, fields, enums/defaults, result, and mutation/safety behavior.

**Independent Test**: Invoke the tools against `:memory:` state with open/resolved incidents and seeded
runbooks; verify open default filtering, all/resolved filtering, runbook lookup, and explicit not-found results.

### Tests for User Story 3

- [X] T024 [P] [US3] Update `src/agents/tools.test.ts` with `list_incidents` default/open/resolved/all cases
  and invalid status rejection over `InMemoryOpsStore`.
- [X] T025 [P] [US3] Update `src/agents/tools.test.ts` with `consult_runbook` found/not-found behavior,
  service ID/name lookup, and no-mutation assertions.
- [X] T026 [P] [US3] Update `src/agents/strategies.test.ts` to verify the two new tool names are available
  to ReAct and Plan-and-Execute tool composition.

### Implementation for User Story 3

- [X] T027 [US3] Extend `src/models/ops-store.ts` and `src/models/in-memory-ops-store.ts` with
  `listIncidents(status?)`, `consultRunbook(service)`, and runbook records.
- [X] T028 [US3] Implement incident/runbook methods with parameterized prepared statements in `src/store/sqlite-ops-store.ts`.
- [X] T029 [US3] Add Zod schemas and tools `listIncidents`/`consultRunbook` in `src/agents/tools.ts`;
  default incident status to `open` and use explicit structured not-found output.
- [X] T030 [US3] Add the new tools to `createOpsTools` and `invokeOpsTool` dispatch in `src/agents/tools.ts`,
  and add names to `OperationalToolName` in `src/agents/types.ts`.
- [X] T031 [US3] Rewrite tool descriptions and add `.describe()` text to every field in `src/agents/tools.ts`
  following the six-rule format: purpose, when, fields, enum/default, result, and side-effect boundary.

**Checkpoint**: Existing tools remain operational and the two new tools pass deterministic in-memory tests.

---

## Phase 6: Polish & Cross-Cutting Concerns

- [X] T032 [P] Remove legacy MySQL/Sequelize source modules and migration files no longer used by production: `src/models/database.ts`, `src/models/sequelize-ops-store.ts`, `src/migrations/`, and `src/models/*.test.ts`.
- [X] T033 [P] Update `package.json` scripts and documentation for SQLite startup,
  seeding, and test commands.
- [X] T034 [P] Update `specs/006-sqlite-real-persistence/quickstart.md` with verified file-backed, in-memory,
  API, arena, and benchmark commands.
- [X] T035 Run `node --import tsx --test "src/**/*.test.ts"` and `npm run typecheck`;
  resolve regressions across `src/**/*.test.ts`, `src/store/`, `src/agents/`, `src/models/`, and `src/index.ts`.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: No dependencies; project structure/dependencies can start immediately.
- **Foundational (Phase 2)**: Depends on Setup; blocks all user stories.
- **US1 (Phase 3)**: Depends on Foundational; no dependency on US2/US3 for file persistence.
- **US2 (Phase 4)**: Depends on the store foundation and is independently testable over memory/SQLite.
- **US3 (Phase 5)**: Depends on the store contract and in-memory/store implementations.
- **Polish (Phase 6)**: Depends on all desired user stories.

### User Story Dependencies

- **US1 (P1)**: After Foundational; owns SQLite file persistence and API composition.
- **US2 (P2)**: After Foundational; owns seed and benchmark reproducibility.
- **US3 (P3)**: After Foundational; requires incident/runbook records but remains independent of US1 file restart behavior.

### Within Each User Story

- Tests before implementation.
- Shared types/records before store and tool implementations.
- Store implementation before API composition.
- Tool schemas before strategy integration.

### Parallel Opportunities

- T003-T007 can proceed in parallel once setup is complete.
- T010-T011 can be authored in parallel.
- T017-T018 can be authored in parallel.
- T024-T026 can be authored in parallel.
- T032-T034 are independent cleanup/documentation tasks after implementation.

---

## Parallel Example: User Story 1

```text
Task: "Add file reopen and :memory: tests in src/store/sqlite-ops-store.test.ts"
Task: "Add invalid closed-domain tests in src/store/sqlite-ops-store.test.ts"
```

## Parallel Example: User Story 2

```text
Task: "Update src/models/ops-store.test.ts seed counts"
Task: "Add SQLite seed-count tests in src/store/sqlite-ops-store.test.ts"
Task: "Update benchmark isolation in src/bench.ts"
```

## Parallel Example: User Story 3

```text
Task: "Add list_incidents tool tests in src/agents/tools.test.ts"
Task: "Add consult_runbook tool tests in src/agents/tools.test.ts"
Task: "Verify tool availability in src/agents/strategies.test.ts"
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete Setup and Foundational.
2. Implement and test T010-T016.
3. Start the API from SQLite and validate one file-backed incident lifecycle.

### Incremental Delivery

1. Complete US1 for durable production state.
2. Complete US2 for canonical seed and benchmark isolation.
3. Complete US3 for incident/runbook tools and descriptions.
4. Complete cleanup and full deterministic validation.

## Notes

- `[P]` means separate files or no dependency on incomplete tasks.
- `[US1]`, `[US2]`, `[US3]` appear only in user-story phases.
- Keep benchmark and test state on `InMemoryOpsStore(primarySeed)`.
- Do not use SQL concatenation or external database calls.
- Keep `data/` ignored and never commit SQLite database files.

## Phase 7: Convergence

- [X] T036 Enforce the canonical Mercadinho seed invariants in `src/store/sqlite-ops-store.ts` and `src/services/seed-data.ts`: exactly five services, six alerts with three firing and three resolved, and three runbooks, with no duplicate IDs or unknown service references (FR-007, SC-002, T021 - partial).
- [X] T037 Centralize closed-domain Zod validation for service tiers, alert status/severity, and incident status/severity in `src/models/ops-store.ts` and apply it to `src/models/in-memory-ops-store.ts` and `src/store/sqlite-ops-store.ts` (FR-005, SC-003, T005, T011 - partial).
- [X] T038 Add explicit memory and SQLite assertions for exactly three runbook rows and zero duplicate runbooks after repeated seeding in `src/models/ops-store.test.ts` and `src/store/sqlite-ops-store.test.ts` (SC-002, T017, T018 - partial).
