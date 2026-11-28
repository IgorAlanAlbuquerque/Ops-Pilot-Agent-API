# Tasks: Human-Readable Ops Output

**Input**: Design documents from `/specs/005-human-readable-output/`

**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/presentation-output.md](./contracts/presentation-output.md)

**Tests**: Tests are required by the specification and project constitution. Use pure formatters and fake models; do not make OpenRouter calls or connect to MySQL.

**Organization**: Tasks are grouped by user story so each presentation surface remains independently testable.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel because files and prerequisites do not overlap
- **[Story]**: Maps a task to its user story
- Every task names its target file path

## Phase 1: Setup

The existing Node.js project already has the required dependencies and test tooling. No setup or dependency changes are needed.

---

## Phase 2: Foundational (Blocking Prerequisites)

No shared blocking work is needed: the current arena runner, benchmark formatter, chat service, and reasoning strategy interface provide the integration points. User stories can proceed independently after the tests are written.

---

## Phase 3: User Story 1 - Read arena strategy results (Priority: P1) 🎯 MVP

**Goal**: Replace raw JSON console output with readable per-strategy blocks while preserving the complete result and ordered trace.

**Independent Test**: Pass deterministic arena results to the formatter and verify headings, answer, both metrics, all trace event labels/content in order, action tool arguments, empty traces, and multiple separated strategy blocks.

### Tests for User Story 1

- [X] T001 [P] [US1] Add deterministic formatter tests for all trace event variants, empty traces, multiple strategies, and complete action arguments in `src/arena-output.test.ts`.

### Implementation for User Story 1

- [X] T002 [US1] Implement a pure arena report formatter and replace raw JSON printing in `src/arena.ts`, preserving answer, metrics, and every trace event without truncation.

**Checkpoint**: Arena output is readable and the returned `ArenaRunResult` values remain unchanged.

---

## Phase 4: User Story 2 - Scan benchmark results (Priority: P2)

**Goal**: Make benchmark rows easier to scan while retaining the existing five semantic columns and unchanged scoring.

**Independent Test**: Format deterministic successful, incorrect, failed, and empty result sets; verify title, aligned Portuguese headers, readable statuses, latency units, and unavailable metrics distinct from zero.

### Tests for User Story 2

- [X] T003 [P] [US2] Update benchmark formatter tests for a titled five-column table, correct/incorrect/error statuses, unavailable metrics, and empty rows in `src/bench.test.ts`.

### Implementation for User Story 2

- [X] T004 [US2] Update `formatBenchmarkTable` and CLI presentation in `src/bench.ts` with a title, Portuguese labels, explicit status values, and `ms` latency while preserving the five semantic columns and scoring values.

**Checkpoint**: Benchmark reports make outcomes and unavailable metrics obvious without changing benchmark rows or scoring.

---

## Phase 5: User Story 3 - Read the API answer easily (Priority: P3)

**Goal**: Request a conclusion-first, language-matched answer for API calls only, with useful findings and recommendations separated while preserving the existing JSON contract.

**Independent Test**: Use fake strategies and models to verify the API selects structured response style, each strategy's final-answer prompt receives the style guidance, a simple answer has no unnecessary sections, and successful HTTP responses retain exactly `answer`, `trace`, and `metrics`.

### Tests for User Story 3

- [X] T005 [P] [US3] Add deterministic tests for API response-style propagation, conditional strategy prompt guidance, reflection regeneration, and unchanged HTTP response fields in `src/agents/strategies.test.ts`, `src/agents/reflection.test.ts`, and `src/http/server.test.ts`.

### Implementation for User Story 3

- [X] T006 [US3] Add internal `responseStyle` to `ReasoningInput` with exactly the values `"plain"` and `"structured"` and default `"plain"`, and define shared answer-style guidance in `src/agents/types.ts` and `src/agents/answer-style.ts`.
- [X] T007 [P] [US3] Set `responseStyle: "structured"` only for API-originated strategy runs in `src/services/chat.ts`; keep arena and benchmark callers on the default `"plain"` mode.
- [X] T008 [P] [US3] Apply structured answer guidance conditionally to ReAct, the Plan-and-Execute final-answer prompt, and Reflection regeneration in `src/agents/react.ts`, `src/agents/plan-and-execute.ts`, and `src/agents/reflection.ts`.

**Checkpoint**: API answers are organized without adding model calls, changing CLI/benchmark prompting, or altering `answer`, `trace`, and `metrics` fields.

---

## Phase 6: Polish & Cross-Cutting Concerns

**Purpose**: Keep validation guidance accurate and verify all surfaces together.

- [X] T009 Update expected arena, benchmark, and API presentation outcomes in `specs/005-human-readable-output/quickstart.md`.
- [X] T010 Run the quickstart test command and `npm run typecheck`; resolve presentation regressions in `src/arena.ts`, `src/bench.ts`, `src/agents/types.ts`, `src/agents/answer-style.ts`, `src/agents/react.ts`, `src/agents/plan-and-execute.ts`, `src/agents/reflection.ts`, `src/services/chat.ts`, `src/arena-output.test.ts`, `src/bench.test.ts`, `src/agents/strategies.test.ts`, `src/agents/reflection.test.ts`, or `src/http/server.test.ts`.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: No changes required; project dependencies and test tools already exist.
- **Foundational (Phase 2)**: No shared blocking tasks; the current integration points are sufficient.
- **User Stories (Phase 3+)**: All depend only on the current codebase. They can be developed independently after their respective tests are added.
- **Polish (Phase 6)**: Depends on all desired stories being complete.

### User Story Dependencies

- **User Story 1 (P1)**: Independent; modifies the arena formatter and its tests.
- **User Story 2 (P2)**: Independent; modifies the benchmark formatter and its tests.
- **User Story 3 (P3)**: Independent; API-only `responseStyle` defaults to `"plain"` for existing CLI and benchmark callers.
- No user story depends on another story's output or changes shared scoring/persistence behavior.

### Within Each User Story

- Add and run deterministic tests before the corresponding implementation.
- Keep formatting separate from execution and scoring logic.
- In User Story 3, define the response-style type and guidance before wiring the service and strategy prompts.
- Run all tests and type checking after the complete integration.

### Parallel Opportunities

- T001, T003, and T005 are test tasks in separate files and can be authored in parallel.
- After their respective tests exist, T002 and T004 operate on disjoint source files and can be implemented in parallel. T006 can also proceed independently once T005 is complete.
- After T006, T007 (`src/services/chat.ts`) and T008 (agent prompt call sites) touch separate files and can proceed in parallel.

---

## Parallel Example: Formatter Tests

```text
Task: "Add arena formatter tests in src/arena-output.test.ts"
Task: "Update benchmark formatter tests in src/bench.test.ts"
Task: "Add API response-style tests in src/agents/strategies.test.ts and src/http/server.test.ts"
```

## Parallel Example: Presentation Implementations

```text
Task: "Implement arena report formatting in src/arena.ts"
Task: "Update the benchmark table formatter in src/bench.ts"
Task: "Add the internal responseStyle and shared prompt guidance in src/agents/types.ts and src/agents/answer-style.ts"
```

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Add and run T001 against the current arena output path.
2. Implement T002 and validate arena result blocks and complete trace rendering.
3. This delivers the highest-priority readable presentation independently.

### Incremental Delivery

1. Complete User Story 1 for arena reports.
2. Complete User Story 2 for benchmark comparisons without changing scores.
3. Complete User Story 3 for API-only structured answers and preserve the JSON contract.
4. Update the quickstart and run the complete deterministic test suite and type check.

## Notes

- The API style option is internal; do not add a request or response field.
- Use exact `"plain"` default and `"structured"` API mode values from [data-model.md](./data-model.md).
- Keep benchmark semantic columns exactly: scenario, strategy, accuracy, model-call count, and latency.
- Do not add a model call for formatting and do not truncate arena trace details.
- Do not read `.env` or require live OpenRouter/MySQL access for tests.
