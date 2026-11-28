# Feature Specification: Operational Benchmark

**Feature Branch**: `003-operational-benchmark`

**Created**: 2026-11-18

**Status**: Draft

**Input**: User description: "Create a benchmark with three operational scenarios, comparing ReAct and Plan-and-Execute, verifying correctness against the store state after each run, and printing a consolidated table. Support selecting a scenario and disabling replanning."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Compare operational strategies against scenarios (Priority: P1)

As an operator or developer, I want to run the same operational scenario with ReAct and Plan-and-Execute, so I can compare their correctness and runtime metrics against the resulting operational state.

**Why this priority**: The benchmark's primary value is a consistent, state-based comparison of both strategies over the same requests.

**Independent Test**: Run all three scenarios against both strategies with deterministic model responses and isolated stores; verify six result rows and each scenario's expected state transitions.

**Acceptance Scenarios**:

1. **Given** no scenario filter, **When** the benchmark runs, **Then** it executes C1, C2, and C3 once with each strategy and prints six consolidated rows.
2. **Given** a scenario, **When** its strategy run completes, **Then** correctness is determined from the resulting store state and the expected state for that scenario, not merely from the strategy's prose answer.
3. **Given** both strategies are selected for the same scenario, **When** their runs complete, **Then** each run starts with an isolated copy of the same initial operational data.

### User Story 2 - Select scenarios and replanning behavior (Priority: P2)

As an operator or developer, I want to select one scenario and optionally disable replanning, so I can focus a comparison on a specific planning behavior.

**Why this priority**: Filters shorten iteration time and help isolate the effect of Plan-and-Execute replanning.

**Independent Test**: Invoke the benchmark with each valid scenario selector and with `--no-replanner`; verify selection, row count, and that only Plan-and-Execute changes replanning behavior.

**Acceptance Scenarios**:

1. **Given** a valid `--scenario` selector, **When** the benchmark runs, **Then** it runs only that scenario for both strategies.
2. **Given** `--no-replanner`, **When** Plan-and-Execute runs, **Then** it executes its planned steps without replanner model calls; ReAct behavior is unaffected.
3. **Given** a missing or unknown scenario selector, **When** command arguments are validated, **Then** the benchmark reports an explicit validation error rather than silently selecting another scenario.

## Operational Scenarios

- **C1 - Direct**: Answer how many critical alerts are currently firing. Correctness requires the reported count to match the count of critical firing alerts in the run's initial store state and requires no state mutation.
- **C2 - Ordered actions**: Open three incidents for Checkout, Payments, and Catalog in that order, then resolve the first incident. Correctness requires exactly those three incidents in that order, with severity `high` for each, and the Checkout incident resolved while the other two remain open. For this benchmark, “severity 2” maps to `high`.
- **C3 - Dynamic oldest alert**: Select the oldest firing alert from the run's initial store, open an incident for its service, and report how many other firing alerts remain unselected. Correctness requires one new incident for the selected alert's service, no alert status changes, and the reported count to match the initial firing count minus one. When alert timestamps tie, choose the alert with the lexicographically smallest identifier.

## Edge Cases

- A scenario with no eligible firing alerts cannot complete its required incident action and must be reported as incorrect or failed without a success-shaped fallback.
- Every strategy/scenario combination receives a fresh isolated store; mutations in one run must not affect another row.
- A resolved or missing incident must not count as satisfying C2's requirement that the first incident is resolved.
- `--no-replanner` affects Plan-and-Execute only; it does not suppress ReAct model calls.
- Invalid command-line options and unknown scenarios produce explicit errors.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The benchmark MUST run the three defined scenarios against both ReAct and Plan-and-Execute by default, yielding six independent executions.
- **FR-002**: The benchmark MUST verify each result against the final operational store state and scenario-specific expectations; response text alone MUST NOT determine action correctness.
- **FR-003**: The benchmark MUST print one consolidated table with exactly these columns: scenario, strategy, correctness, `llmCalls`, and `latencyMs`.
- **FR-004**: The benchmark MUST support `--scenario` to select one defined scenario; when omitted, it MUST run all scenarios.
- **FR-005**: The benchmark MUST support `--no-replanner`; when set, Plan-and-Execute MUST execute the planned steps without replanning calls, while ReAct remains unchanged.
- **FR-006**: Each scenario/strategy execution MUST use an isolated store initialized from the same canonical seed.
- **FR-007**: C1 MUST score correct only when the reported critical-firing-alert count matches the initial store state and the store remains unchanged.
- **FR-008**: C2 MUST score correct only when three incidents are created for Checkout, Payments, and Catalog in that order, each with severity `high`, and the first is resolved while the remaining two are open.
- **FR-009**: C3 MUST score correct only when one incident is created for the service owning the oldest initially firing alert, no alert status changes, and the reported remaining-alert count equals the number of initially firing alerts minus one. Timestamp ties MUST be resolved by ascending alert identifier.
- **FR-010**: Strategy errors or invalid state transitions MUST be reported as unsuccessful executions and MUST NOT be counted as correct.

### Key Entities

- **Benchmark scenario**: A named operational request, its initial-state-derived facts, and the expected resulting store state.
- **Execution result**: One strategy's run of one scenario, including correctness, model-call count, and elapsed time.
- **Operational state**: The alerts, services, and incidents observed before and after a scenario execution.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: An unfiltered benchmark produces exactly six rows: three scenarios times two strategies.
- **SC-002**: Each row's correctness value matches the corresponding expected operational state; C1 and C3 counts are checked against the initial store rather than hard-coded response claims.
- **SC-003**: Selecting one scenario produces exactly two rows, one for each strategy.
- **SC-004**: With replanning disabled, Plan-and-Execute completes the scenario's existing plan without replanner calls, and ReAct's configured behavior is unchanged.
- **SC-005**: The consolidated output contains all and only the five requested columns.

## Assumptions

- The canonical operational JSON seed is the source for each run's initial state.
- “Severity 2” in C2 means `high`, as selected by the user; severity aliases are translated as part of the benchmark scenario rather than changing the supported store severity values.
- Scenario selector values are `C1`, `C2`, and `C3`, case-insensitive.
- With `--no-replanner`, Plan-and-Execute executes the original planned steps in order until they are exhausted or its iteration/eight-step limit is reached.
- C3's “how many remain” means the count of other initially firing alerts, excluding the one selected for the incident; the benchmark does not resolve or mutate alerts.
