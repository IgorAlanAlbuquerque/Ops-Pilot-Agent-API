---
description: "Task list for the operational benchmark"
---

# Tasks: Operational Benchmark

**Input**: Design documents from `specs/003-operational-benchmark/`

**Prerequisites**: `plan.md`, `spec.md`, `research.md`, `data-model.md`, and `contracts/`

**Tests**: Required by the feature's deterministic verification requirements and project constitution. Use injected fake strategies/models; no live network calls.

**Organization**: Tasks are grouped by the two user stories in `spec.md`.

## Phase 1: Setup

**Purpose**: Project initialization and basic structure.

No setup tasks are required; the project already has the benchmark npm script, TypeScript, Zod, stores, seeds, strategies, and test runner.

---

## Phase 2: Foundational

**Purpose**: Shared infrastructure blocking all stories.

No separate foundational work is needed. The benchmark runner and optional replanner control are story-specific and belong in their respective phases.

---

## Phase 3: User Story 1 - Compare operational strategies against scenarios (Priority: P1) - MVP

**Goal**: Run all three scenarios against both strategies, score against isolated store states, and print the consolidated five-column table.

**Independent Test**: Use deterministic fake strategies to run all six pairs and verify initial-state-derived counts, C2 incident sequence/status/severity, C3 oldest-alert choice/tie-breaking, store isolation, correctness values, model metrics, and exact table columns.

### Tests for User Story 1

- [X] T001 [P] [US1] Add deterministic benchmark runner and scoring tests in `src/bench.test.ts` for C1 count/state checks, C2 ordered incident state with `high` severity, C3 oldest-alert selection and remaining count, fresh stores, six default rows, exact five output columns, and explicit failed-run reporting.

### Implementation for User Story 1

- [X] T002 [US1] Create `src/bench.ts` with exported scenario/result types and an injectable strategy factory; implement C1-C3 prompts and initial/final store snapshots; score counts from initial state and action outcomes from final incidents/alerts; derive C3 ordering by `createdAt` then ascending alert ID; construct a fresh `InMemoryOpsStore(primarySeed)` per pair; run both base strategies for all scenarios; and format exactly `cenario`, `estrategia`, `acerto`, `LLcalls`, and `latencyMs` columns.

**Checkpoint**: The default benchmark produces six deterministic rows whose correctness follows state assertions rather than strategy prose alone.

---

## Phase 4: User Story 2 - Select scenarios and replanning behavior (Priority: P2)

**Goal**: Filter benchmark runs to one scenario and optionally disable Plan-and-Execute replanning without changing ReAct.

**Independent Test**: Verify case-insensitive scenario selection produces two rows, invalid selectors/options fail explicitly, and disabling replanning removes replanner model calls while existing default Plan-and-Execute behavior stays unchanged.

### Tests for User Story 2

- [X] T003 [P] [US2] Extend `src/agents/strategies.test.ts` with deterministic tests proving `enableReplanner: false` executes the original planned steps without replanner calls, and the default `true` behavior still calls the replanner.
- [X] T004 [P] [US2] Extend `src/bench.test.ts` to cover `--scenario C1|C2|C3`, case-insensitive selectors, unknown/missing options, `--no-replanner`, exactly two rows for one selected scenario, and unchanged ReAct selection.

### Implementation for User Story 2

- [X] T005 [US2] Add optional `enableReplanner` to Plan-and-Execute dependencies in `src/agents/plan-and-execute.ts`, default it to enabled, and route executor directly to the next planned executor step or finish when disabled; preserve iteration/eight-step limits and existing replanner behavior when enabled; satisfy T003.
- [X] T006 [US2] Complete the CLI in `src/bench.ts`: validate scenario and boolean flags with Zod, select all scenarios by default or only the requested one, pass the replanner setting only to Plan-and-Execute, continue independent runs after a strategy error while marking that row incorrect with unavailable metrics and logging the error to stderr, and print the final consolidated table; satisfy T004.

**Checkpoint**: Scenario filtering and `--no-replanner` work while the original strategy defaults remain unchanged.

---

## Phase 5: Polish & Cross-Cutting Concerns

**Purpose**: Validate the complete benchmark and its documented usage.

- [X] T007 Run benchmark-focused and full validation from `specs/003-operational-benchmark/quickstart.md`; resolve feature-related test and typecheck failures in the affected files.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: No tasks; existing project setup is sufficient.
- **Foundational (Phase 2)**: No tasks; no shared setup blocks the stories.
- **User Story 1 (Phase 3)**: Starts immediately and provides the benchmark runner/scoring MVP.
- **User Story 2 (Phase 4)**: Builds on the runner from User Story 1 and adds CLI options plus optional replanner control.
- **Polish (Phase 5)**: Depends on both stories.

### User Story Dependencies

- **User Story 1 (P1)**: No dependency on another feature story.
- **User Story 2 (P2)**: Depends on the `runBenchmark` runner and strategy factory contract from User Story 1.

### Task Dependency Graph

```text
T001 -> T002 -> T004 -> T006 -> T007
T003 -> T005 ---------> T006
```

T001 and T003 can start in parallel because they touch separate test files. T004 follows T002 because it extends the benchmark test file. T005 follows T003 and can proceed independently from T004; T006 integrates both.

### Parallel Opportunities

- **User Story 1**: T001 is independently test-authored before T002.
- **User Story 2**: T003 and T004 are parallelizable across `strategies.test.ts` and `bench.test.ts` once their respective test targets are ready; T005 is independent of T004's file changes.
- The two user stories are sequential because CLI filtering and replanner settings build on the benchmark runner.

---

## Parallel Example: User Story 1 and User Story 2 Tests

```text
Task: T001 - Add state-oracle tests in src/bench.test.ts
Task: T003 - Add no-replanner strategy tests in src/agents/strategies.test.ts
```

## Parallel Example: User Story 2

```text
Task: T004 - Add CLI selection tests in src/bench.test.ts
Task: T005 - Add enableReplanner to src/agents/plan-and-execute.ts

After both are complete:
Task: T006 - Integrate CLI options and replanner selection in src/bench.ts
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Write T001 and confirm it fails before the benchmark runner exists.
2. Implement T002 and validate six state-scored rows with injected strategies.
3. **Stop and validate** the MVP independently.

### Incremental Delivery

1. Deliver the all-scenarios benchmark with isolated state verification.
2. Add scenario filtering and optional replanner control.
3. Run focused tests, the full test suite, and typecheck.
