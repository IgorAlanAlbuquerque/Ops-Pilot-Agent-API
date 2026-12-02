---

description: "Implementation tasks for Team Incident Orchestration"
---

# Tasks: Team Incident Orchestration

**Input**: Design documents from `specs/022-team-orchestration/`

**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/)

**Tests**: Included because the specification defines deterministic independent test criteria and the project constitution requires tests for new logic.

**Organization**: Tasks are grouped by user story so each increment can be implemented and validated independently.

## Phase 1: Setup

**Purpose**: Project initialization and basic structure.

No setup tasks are needed: `package.json` already provides Node.js/TypeScript, LangGraph, Zod, and `node:test` scripts; `web/package.json` already provides the React test/build scripts. No dependencies or database migrations are planned.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Establish shared types and boundary validation required by both user stories.

- [X] T001 Add the `team` route/node and typed `handoff` event to `src/agents/types.ts`, preserving these constraints from `specs/022-team-orchestration/data-model.md`: `from` is exactly `supervisor`; `to` is `analista | planejador | executor | done`; `brief` is non-empty; and `node` is `team`. Add the `"Team supervisor"` stage to `src/agents/structured-output.ts`.
- [X] T002 Extend runtime route, node, and trace validation in `src/http/server.ts`, `src/models/request-store.ts`, `src/models/request-state.ts`, and `src/obs/logger.ts`; accept route/node exactly `"team"` and enforce a handoff event whose `type` is exactly `handoff`, whose `from` is exactly `supervisor`, whose `to` is `analista | planejador | executor | done`, and whose `brief` is non-empty.

**Checkpoint**: Shared route/event types and backend validation boundaries accept the team contract.

---

## Phase 3: User Story 1 - Coordinate incident work through a team (Priority: P1) 🎯 MVP

**Goal**: Provide a selectable team strategy with an ephemeral shared blackboard, constrained roles, supervisor decisions, ordered handoffs, and a final answer.

**Independent Test**: Run a deterministic team turn with mocked model outputs and an in-memory operational store; verify the selected role receives current blackboard state, each role stays within its capability boundary, the `team` route works, handoffs survive API/request trace validation and render in “Ver raciocínio”, and `done` returns a final answer without another role.

### Tests for User Story 1

- [X] T003 [P] [US1] Add deterministic supervisor, blackboard, role-boundary, final-answer, and explicit-error tests in `src/team/team-strategy.test.ts`; use fake model outputs and an in-memory `OpsStore`, and verify `analista` read-only tools/factual-only output, `planejador` no-tools behavior, and `executor`'s incident-only allowlist.
- [X] T004 [P] [US1] Add tests for `team` route availability, client override, automatic router selection, and node tagging in `src/agents/production-graph.test.ts` and `src/agents/strategy-router.test.ts`.
- [X] T005 [P] [US1] Add API and persistence contract tests proving `team` route/node and ordered `handoff` fields are accepted and round-trip through `src/http/server.test.ts`, `src/store/sqlite-request-store.test.ts`, and `src/models/request-state.test.ts`.
- [X] T006 [P] [US1] Add a trace viewer test proving a `handoff` event is labeled and displayed in order in `web/src/components/TraceViewer.test.tsx`.

### Implementation for User Story 1

- [X] T007 [US1] Implement the per-turn blackboard graph and `blackboardAsText(state)` in `src/team/team-strategy.ts`; use a supervisor prompt listing available roles and sequencing criteria, with `next` exactly `analista | planejador | executor | done`; use the supplied Portuguese `analista` prompt requirements: diagnose factually from observations, cover firing alerts with date/severity, recent open/resolved incidents, relevant runbooks, provider status, and known team windows/facts, do not propose solutions or incident operations, and never assert a fact absent from observations; keep `planejador` tool-free and `executor` limited to `list_incidents`, `open_incident`, and `resolve_incident` through `invokeOpsTool`; emit a `handoff` from `supervisor` to the selected role or `done` with the same `brief`; preserve the remaining blackboard constraints in `specs/022-team-orchestration/data-model.md`.
- [X] T008 [US1] Register the team strategy and expose direct override, available route, production graph node/edge, and automatic router guidance in `src/agents/index.ts`, `src/agents/production-graph.ts`, and `src/agents/strategy-router.ts`; preserve existing reflection-base behavior.
- [X] T009 [P] [US1] Add the `team` node type and render the `handoff` event label in `web/src/types/trace.ts` and `web/src/components/TraceViewer.tsx`.

**Checkpoint**: User Story 1 works independently through the API and UI, with tests passing before proceeding to the dispatch cap story.

---

## Phase 4: User Story 2 - Keep team turns bounded and observable (Priority: P2)

**Goal**: Guarantee a maximum of eight role dispatches and return an explicit outcome if the supervisor requests a ninth.

**Independent Test**: Drive the supervisor with repeated role decisions; assert no more than eight roles run, the ninth role is never invoked, the explicit limit outcome is returned, and prior handoffs remain ordered in the trace. Also verify `done` after the eighth role is honored without another dispatch.

### Tests for User Story 2

- [X] T010 [US2] Add repeated-dispatch, ninth-role rejection, explicit limit outcome, and done-after-eight tests in `src/team/team-strategy.test.ts`; assert the constraint “Starts at 0; increments immediately before a role runs; cannot exceed 8.” and verify a `done` handoff is emitted without incrementing the role count.

### Implementation for User Story 2

- [X] T011 [US2] Enforce the role-dispatch guard in `src/team/team-strategy.ts` using the constraint “Starts at 0; increments immediately before a role runs; cannot exceed 8”: do not invoke a ninth role and return an explicit bounded outcome, while still allowing a `done` decision after the eighth role and emitting its final handoff.

**Checkpoint**: User Stories 1 and 2 work together; no LangGraph recursion setting substitutes for the explicit role counter.

---

## Phase 5: Polish & Cross-Cutting Concerns

**Purpose**: Reconcile design documentation and validate the complete implementation.

- [X] T012 [P] Align the implemented route, role allowlists, handoff payload, eight-role limit, and validation commands with `specs/022-team-orchestration/contracts/chat-team-trace.md` and `specs/022-team-orchestration/quickstart.md`.
- [X] T013 [P] Run the validation commands `npm run test`, `npm run typecheck`, `npm run test --prefix web`, and `npm run build --prefix web` from the scripts in `package.json` and `web/package.json`; resolve only failures caused by this feature.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: No tasks; existing scripts and dependencies are sufficient.
- **Foundational (Phase 2)**: T001 precedes T002; both block user-story work.
- **User Story 1 (Phase 3)**: Depends on the foundational phase. T003–T006 are independent test tasks and can run in parallel. T007 follows the team strategy tests; T008 follows T007; T009 can run in parallel with backend implementation after T006.
- **User Story 2 (Phase 4)**: Depends on User Story 1 because the dispatch guard extends the team graph in `src/team/team-strategy.ts`. T010 precedes T011.
- **Polish (Phase 5)**: Depends on both user stories. T012 and T013 can run in parallel because one updates documentation while the other validates code.

### User Story Dependencies

- **User Story 1 (P1)**: Starts after the foundational phase; no dependency on another user story.
- **User Story 2 (P2)**: Depends on User Story 1's team strategy and handoff trace; it adds and verifies the explicit dispatch bound.

### Parallel Opportunities

- After T001 and T002, run T003, T004, T005, and T006 in parallel; they touch separate test files.
- After T006, implement T007 and T009 in parallel; they touch backend strategy and frontend trace files respectively.
- After T007, complete T008 route integration.
- After T010 and T011, run T012 and T013 in parallel.

---

## Parallel Examples

### User Story 1

```text
Task: T003 - team strategy unit tests in src/team/team-strategy.test.ts
Task: T004 - route/router tests in src/agents/production-graph.test.ts and src/agents/strategy-router.test.ts
Task: T005 - API/storage tests in src/http/server.test.ts, src/store/sqlite-request-store.test.ts, and src/models/request-state.test.ts
Task: T006 - trace viewer test in web/src/components/TraceViewer.test.tsx
```

After those tests are in place and T001–T002 are complete:

```text
Task: T007 - team graph implementation in src/team/team-strategy.ts
Task: T009 - web handoff rendering in web/src/types/trace.ts and web/src/components/TraceViewer.tsx
```

### User Story 2

```text
Task: T010 - bounded dispatch tests in src/team/team-strategy.test.ts
After T010 passes:
Task: T011 - eight-dispatch guard in src/team/team-strategy.ts
```

No parallel pair exists for User Story 2: write the tests in `src/team/team-strategy.test.ts` first, then implement the guard in `src/team/team-strategy.ts`.

---

## Implementation Strategy

### MVP First (User Story 1)

1. Complete T001–T002.
2. Add and run the User Story 1 tests (T003–T006).
3. Implement the team strategy and route (T007–T008), plus UI rendering (T009).
4. Validate the P1 workflow independently before starting the bounded-turn increment.

### Incremental Delivery

1. Deliver the P1 team workflow, route, role boundaries, and handoff rendering.
2. Add the P2 eight-dispatch guard and explicit limit outcome.
3. Reconcile contracts/quickstart and run the complete root/web validation commands.

---

## Notes

- Every task uses the required checkbox, sequential ID, optional `[P]`, story label for story phases, and concrete file path(s).
- `[P]` means files can be changed independently with no dependency on an incomplete task.
- Tests are included to satisfy the spec's independent test criteria and the project constitution; they are deterministic and require no live OpenRouter or operational service.
- The implementation must preserve unrelated existing workspace changes.
