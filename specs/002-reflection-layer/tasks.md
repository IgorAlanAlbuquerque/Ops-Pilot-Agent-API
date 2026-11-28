---
description: "Task list for the Reflection layer"
---

# Tasks: Camada Reflection

**Input**: Design documents from `specs/002-reflection-layer/`

**Prerequisites**: `plan.md`, `spec.md`, `research.md`, `data-model.md`, and `contracts/`

**Tests**: Required by FR-010 and the project constitution. All feature tests use deterministic fakes; no live OpenRouter calls.

**Organization**: Tasks are grouped by the two user stories in `spec.md`.

## Phase 1: Setup

**Purpose**: Project initialization and basic structure.

No setup tasks are needed: the existing TypeScript project, test runner, Zod, LangChain dependencies, and arena scripts already support this feature.

---

## Phase 2: Foundational

**Purpose**: Shared infrastructure that must be completed before user stories.

No separate foundational tasks are needed. The shared structured-output and trace changes are specific prerequisites of User Story 1 and are included there.

---

## Phase 3: User Story 1 - Revisar e aprimorar uma resposta operacional (Priority: P1) - MVP

**Goal**: Decorate a reasoning strategy with bounded, evidence-based critique and answer regeneration without rerunning operational tools.

**Independent Test**: Use a fake base strategy and injected model responses to verify approval, feedback-based regeneration, the final unapproved answer at the cap, zero reflections, trace order, model-call metrics, explicit errors, and exactly-once base execution.

### Tests for User Story 1

- [X] T001 [P] [US1] Add deterministic decorator tests in `src/agents/reflection.test.ts` for default `maxReflections` of 2, approval without regeneration, rejected feedback and observations in regeneration context, final-cycle regeneration marked unapproved, zero reflections without invoking the Reflection model, invalid limits, invalid critic output, explicit model failures, metrics, and one base-strategy invocation.
- [X] T002 [P] [US1] Add a structured-output helper regression test in `src/agents/strategies.test.ts` using a fake model to verify function-calling/JSON fallback attempts, stage-specific errors, and accurate call counts.

### Implementation for User Story 1

- [X] T003 [US1] Extract the structured-output invocation and fallback into `src/agents/structured-output.ts` and update `src/agents/plan-and-execute.ts` to use it, preserving stage-specific errors and counting every attempt; satisfy T002.
- [X] T004 [US1] Extend `TraceEvent` in `src/agents/types.ts` with source-discriminated replanner and Reflection critique variants and optional `approved` metadata on answer events; populate `source: "replanner"` in `src/agents/plan-and-execute.ts` and narrow critique assertions by source in `src/agents/strategies.test.ts`.
- [X] T005 [US1] Implement `withReflection` and `ReflectionOptions` in `src/agents/reflection.ts`: default `maxReflections` to 2 and reject values unless they are non-negative integers; do not invoke the Reflection model when the limit is 0; require `approved` to be boolean and `feedback` to be a string that is non-empty after trimming when `approved` is false; support the injectable model factory; evaluate only the request, candidate answer, and visible observations; regenerate without tools; preserve the trace and append regenerated answer events; mark the final answer approved or unapproved; keep `llmCalls` non-negative and equal to base calls plus every critic, regeneration, and structured-output fallback attempt; and set `latencyMs` to the entire decorated run duration.

**Checkpoint**: The generic decorator works offline with deterministic tests, including the final unapproved response, and the base strategy executes only once.

---

## Phase 4: User Story 2 - Comparar estratégias com reflexão na arena (Priority: P2)

**Goal**: Make `reflect:react` and `reflect:plan-and-execute` selectable while preserving the existing defaults and base strategy behavior.

**Independent Test**: Parse both reflected strategy names and run them through the arena's injectable strategy factory; verify the selected names, common input, result traces, and metrics without making network calls.

### Tests for User Story 2

- [X] T006 [P] [US2] Extend CLI parsing tests in `src/arena-cli.test.ts` to accept `reflect:react` and `reflect:plan-and-execute`, including comma-separated selections, and continue rejecting unknown names.
- [X] T007 [P] [US2] Extend arena runner tests in `src/arena-runner.test.ts` to dispatch both reflected names with the same input and isolated stores while retaining the existing base strategy behavior.

### Implementation for User Story 2

- [X] T008 [US2] Update strategy-name validation, reflected-strategy construction, and dispatch in `src/arena.ts` to wrap ReAct and Plan-and-Execute with `withReflection`, expose the two reflected names, and leave the default strategy list unchanged; satisfy T006 and T007.

**Checkpoint**: Both reflected strategies are selectable and report their trace and metrics; selecting an unreflected strategy keeps its existing behavior.

---

## Phase 5: Polish & Cross-Cutting Concerns

**Purpose**: Validate the complete feature and its documented scenarios.

- [X] T009 Run the focused and full deterministic test commands and `npm run typecheck` from `specs/002-reflection-layer/quickstart.md`; resolve feature-related failures in the affected source and test files.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: No tasks; the existing project setup is sufficient.
- **Foundational (Phase 2)**: No separate tasks; prerequisites are owned by User Story 1.
- **User Story 1 (Phase 3)**: Starts immediately; supplies the decorator required by the arena integration.
- **User Story 2 (Phase 4)**: Depends on User Story 1 so the arena can construct working reflected strategies.
- **Polish (Phase 5)**: Depends on both user stories.

### User Story Dependencies

- **User Story 1 (P1)**: No dependency on another feature story.
- **User Story 2 (P2)**: Depends on User Story 1's `withReflection` implementation in `src/agents/reflection.ts`.

### Task Dependency Graph

```text
T001 -> T005
T002 -> T003 -> T004 -> T005
T005 -> T006 -> T008 -> T009
T005 -> T007 -> T008
```

T006 and T007 may be authored in parallel after the User Story 1 checkpoint; T008 integrates them with the decorator. T009 runs after all implementation tasks.

### Parallel Opportunities

- **User Story 1**: T001 and T002 touch separate test files and can be authored in parallel. T003 follows T002; T004 follows T003; T005 follows T001 and T004.
- **User Story 2**: T006 and T007 touch separate test files and can be authored in parallel. T008 follows both tests and the User Story 1 decorator.
- User stories are not parallelizable end-to-end because the arena needs the decorator delivered by User Story 1.

---

## Parallel Example: User Story 1

```text
Task: T001 - Add decorator tests in src/agents/reflection.test.ts
Task: T002 - Add structured-output tests in src/agents/strategies.test.ts

After both tests are authored:
Task: T003 - Extract the helper in src/agents/structured-output.ts and migrate src/agents/plan-and-execute.ts
Task: T004 - Extend trace types in src/agents/types.ts and update Plan-and-Execute trace
Task: T005 - Implement src/agents/reflection.ts
```

## Parallel Example: User Story 2

```text
Task: T006 - Add reflected CLI selection tests in src/arena-cli.test.ts
Task: T007 - Add reflected arena dispatch tests in src/arena-runner.test.ts

After both tests and User Story 1 are complete:
Task: T008 - Integrate reflected strategies in src/arena.ts
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete T001 and T002, then implement the shared structured-output helper and typed trace changes.
2. Implement `withReflection` in T005.
3. **Stop and validate** the decorator independently with deterministic tests and typecheck.
4. The P1 story is the MVP; it delivers Reflection without requiring arena selection changes.

### Incremental Delivery

1. Deliver User Story 1 and verify the decorator, trace, and metrics offline.
2. Add User Story 2 and verify both arena selections while preserving base behavior.
3. Run all validation commands in the quickstart.

---

## Format Validation

All task entries use `- [ ] Tnnn`, include `[P]` only for independent parallel work, include the appropriate story label in user-story phases, and identify the affected file path(s).
