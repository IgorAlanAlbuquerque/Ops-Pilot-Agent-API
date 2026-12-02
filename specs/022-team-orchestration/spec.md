# Feature Specification: Team Incident Orchestration

**Feature Branch**: `[022-team-orchestration]`

**Created**: 2026-12-02

**Status**: Draft

**Input**: User description: "Modo equipe em src/team/: supervisor com withStructuredOutput({ next, brief}) sobre um blackboard no estado. Papeis: analista (só leitura, não propoe), planejador (sem tools), executor (incidentes, sem bypass). Evento \"handoff\" no trace, renderizado no \"ver raciocinio\". Rota \"team\", teto 8"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Coordinate incident work through a team (Priority: P1)

An operator selects the `team` strategy for an incident request. A supervisor uses the shared turn context to dispatch `analista`, `planejador`, or `executor` with a concise brief, then signals completion with `done`. Roles contribute only within their assigned permissions.

**Why this priority**: The coordinated workflow is the primary value of team mode; the role boundaries prevent read-only analysis and planning from accidentally executing incident operations.

**Independent Test**: Run a deterministic team turn with mocked role outputs and verify supervisor decisions, blackboard updates, role restrictions, and a final response without live model or operational-tool calls.

**Acceptance Scenarios**:

1. **Given** a request is routed to `team`, **When** the supervisor chooses `analista`, `planejador`, or `executor` and a brief, **Then** only that role runs with the current blackboard context.
2. **Given** `analista` is selected, **When** it returns its findings, **Then** it contributes factual observations only and cannot propose a solution or perform incident operations.
3. **Given** `planejador` is selected, **When** it creates a plan, **Then** it does not invoke tools.
4. **Given** the executor is selected, **When** it performs an incident operation, **Then** it uses the existing incident tools and their safeguards without bypassing validation or approval requirements.
5. **Given** a role finishes its turn, **When** control moves to another role, **Then** the handoff is recorded in the trace and displayed in “Ver raciocínio”.
6. **Given** the supervisor selects `done`, **When** the team turn ends, **Then** the final brief reflects the shared state and no additional role is dispatched.

---

### User Story 2 - Keep team turns bounded and observable (Priority: P2)

An operator receives a clear outcome even if the supervisor continues handing work between roles, and can inspect the handoff sequence in the reasoning trace.

**Why this priority**: A fixed bound prevents a team turn from running indefinitely, while trace events make coordination understandable and auditable.

**Independent Test**: Provide a supervisor that repeatedly dispatches roles and verify that no more than eight roles run, the turn terminates with an explicit limit outcome, and all completed handoffs are visible in the trace.

**Acceptance Scenarios**:

1. **Given** a team turn has dispatched eight roles, **When** the supervisor requests another role, **Then** the system stops dispatching and returns an explicit bounded outcome.
2. **Given** the supervisor returns an invalid role or malformed decision, **When** the team processes it, **Then** the turn fails explicitly rather than dispatching an unapproved role.
3. **Given** multiple handoffs occur, **When** the operator opens “Ver raciocínio”, **Then** the trace shows each transition in order with its brief.

### Edge Cases

- The supervisor returns an unknown role, an empty brief, or an invalid completion decision.
- The blackboard has no findings yet when the planner or executor is selected.
- A role fails or times out after earlier roles have already contributed.
- The supervisor attempts to dispatch a ninth role.
- A trace consumer receives a handoff event with missing or malformed fields.
- The final response is requested without any role being dispatched.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The system MUST expose `team` as a supported strategy route.
- **FR-002**: The supervisor MUST make a structured `{ next, brief }` decision using the current shared team state. `next` MUST be exactly `analista`, `planejador`, `executor`, or `done`; `brief` MUST contain the next role's work instruction or the final summary when `next` is `done`.
- **FR-003**: The shared team state MUST carry the operator request and the findings, plan, and operation outcomes accumulated during the current turn.
- **FR-004**: `analista` MUST be restricted to factual, read-only information gathering and MUST NOT propose a solution or perform incident operations. Its prompt MUST request firing alerts with date/severity, recent open/resolved incidents, relevant runbooks, provider status, and known team windows/facts, and it MUST NOT assert facts absent from its observations.
- **FR-005**: `planejador` MUST produce a plan from the shared state and MUST NOT invoke tools.
- **FR-006**: The executor MUST be limited to existing incident-operation tools and MUST retain all existing validation, approval, and safety requirements; it MUST NOT bypass them or mutate operational state through another path.
- **FR-007**: A supervisor decision MUST select only `analista`, `planejador`, `executor`, or `done`.
- **FR-008**: Every supervisor decision MUST create a `handoff` trace event with `from: "supervisor"`, `to` equal to the selected role or `done`, and the decision's `brief`.
- **FR-009**: The `handoff` event MUST be accepted by the trace contract and rendered in “Ver raciocínio” in sequence with the other trace events.
- **FR-010**: A team turn MUST dispatch no more than eight roles; `done` is not a role dispatch. When the limit is reached and another role is selected, it MUST stop further dispatches and return an explicit outcome.
- **FR-011**: Invalid supervisor output or a role failure MUST be surfaced as an explicit failure; the system MUST NOT silently substitute a successful response.
- **FR-012**: The shared state and role outputs MUST remain scoped to the current turn unless existing conversation behavior explicitly persists the final user-facing result.

### Key Entities

- **Team state (blackboard)**: Per-turn shared request, observations, proposed plan, operation outcomes, and current coordination state.
- **Team role**: `analista`, `planejador`, or `executor` with a distinct tool and output boundary.
- **Supervisor decision**: A structured `next` choice (`analista`, `planejador`, `executor`, or `done`) plus a work instruction or final-summary brief.
- **Handoff trace event**: An ordered record of every supervisor decision, including `done`, with its destination and brief, rendered to the operator.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of supervisor decisions select only `analista`, `planejador`, `executor`, or `done`.
- **SC-002**: 100% of team turns dispatch at most eight roles.
- **SC-003**: 100% of supervisor decisions, including `done`, appear as ordered `handoff` events in “Ver raciocínio”.
- **SC-004**: No `analista` or `planejador` execution invokes incident-operation tools, and no `executor` action bypasses the existing safeguards.
- **SC-005**: Invalid supervisor output and role failures never produce a success-shaped final response.

## Assumptions

- `team` is available as both a selectable strategy and a valid route decision where the existing router supports automatic selection.
- The supervisor's `next` value is one of `analista`, `planejador`, `executor`, or `done`.
- The limit of eight counts role dispatches in one team turn, including repeated dispatches to the same role.
- The blackboard is transient for a single team turn and is not a new persistent store.
- Existing incident tools and their safeguards remain the sole path for operational changes.
- Handoff briefs are concise coordination context, not a place to include credentials or secrets.
