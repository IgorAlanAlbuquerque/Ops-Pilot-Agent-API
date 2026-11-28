# Implementation Plan: Operational Benchmark

**Branch**: `003-operational-benchmark` | **Date**: 2026-11-18 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/003-operational-benchmark/spec.md`

## Summary

Create `src/bench.ts` as a CLI benchmark that runs C1, C2, and C3 against
ReAct and Plan-and-Execute. Each strategy/scenario pair gets a fresh in-memory
store initialized from `primarySeed`. Benchmark scoring compares before/after
store state and, only for the requested numeric answers, verifies the reported
count against values calculated from that initial state. Output one table with
the five requested columns. Add scenario filtering and a `--no-replanner` flag
that disables Plan-and-Execute replanning without affecting ReAct.

Expose a deterministic runner/strategy-factory seam so tests can validate
scenario state scoring, isolation, CLI flags, row counts, and replanner
behavior without OpenRouter requests.

## Technical Context

**Language/Version**: TypeScript ESM, strict mode, Node.js 22 LTS

**Primary Dependencies**: Existing LangChain/LangGraph, Zod, `node:test` via
`tsx`; no new packages

**Storage**: Isolated `InMemoryOpsStore` per scenario/strategy pair, hydrated
from the canonical JSON-backed `primarySeed`

**Testing**: Deterministic unit and CLI tests using injected strategy/model
factories; `npm run test` and `npm run typecheck`

**Target Platform**: Node.js command-line application

**Project Type**: TypeScript backend and CLI

**Performance Goals**: Produce six rows by default; only the selected
scenario's two runs when `--scenario` is supplied

**Constraints**: Exactly five table columns (`cenario`, `estrategia`, `acerto`,
`LLcalls`, `latencyMs`); every run gets an independent store; expected counts
are derived from initial store data; failures are explicit and cannot score
correct; the C2 benchmark prompt requests severity 2 while stating its
benchmark mapping to `high`; no-replanner skips replanner model invocations

**Scale/Scope**: Three fixed scenarios and two fixed strategies; no persistence,
benchmark history, or third-party reporting

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Status | Application |
|---|---|---|
| I. Layers and boundary validation | PASS | Validate CLI options with Zod; keep benchmark orchestration and state scoring in `src/bench.ts`, delegating operational actions to the existing strategy/tools/store layers. |
| II. Explicit errors and side effects at edges | PASS | Each run is isolated; execution failures are logged and represented as incorrect rows with unavailable metrics rather than a success-shaped fallback. |
| III. Tests and types | PASS | Test scoring, scenario selection, row shape, store isolation, and replanner disabling without network; preserve typecheck. |
| IV. Security by default | PASS | Reuse existing model factory configuration; do not read `.env` directly or include credentials. |
| V. Spec Kit and controlled changes | PASS | Follow the approved spec, plan, tasks, implementation order and keep the feature scoped to the benchmark and directly required strategy option. |

No gate violations or unresolved clarifications remain.

## Phase 0: Research

See [research.md](./research.md). The design reuses the existing strategy
factories, seed, store interface, and tool operations. State snapshots provide
the correctness oracle; model-backed text is separately checked only where
the scenario explicitly asks for a count. Replanning is an optional dependency
of Plan-and-Execute, disabled via a strategy option rather than changing the
default behavior.

## Phase 1: Design

See [data-model.md](./data-model.md), [contracts/bench-cli.md](./contracts/bench-cli.md),
and [quickstart.md](./quickstart.md).

### Key design decisions

1. **Scenario definitions and initial facts**: Define C1-C3 in the benchmark
   runner. Derive critical-firing and firing-alert counts from each run's
   initial store snapshot. C3 orders eligible alerts by `createdAt`, then
   ascending ID, and treats the other initially firing alerts as those
   remaining after selection.
2. **State-based scoring**: C1 requires an unchanged store and an answer count
   equal to the initial number of critical firing alerts. C2 compares the
   three newly created incidents in order, including service, `high` severity,
   and resolved/open statuses. C3 compares the single incident's service,
   verifies no alert status mutation, and checks the reported remainder.
3. **Isolated runs**: Construct a new `InMemoryOpsStore(primarySeed)` for each
   scenario/strategy pair. The initial snapshots are captured before invoking
   the strategy, so a preceding row cannot influence a later row.
4. **CLI and table**: Parse `--scenario C1|C2|C3` (case-insensitive) and
   boolean `--no-replanner`. Omitted scenario selects all three. Render a
   deterministic ASCII table with exactly the requested five headers and one
   row per execution; send failures to stderr and display `false` with
   unavailable metrics.
5. **No-replanner integration**: Add an optional `enableReplanner` dependency
   to `createPlanAndExecuteStrategy`, defaulting to `true`. When false, after
   each executor step proceed directly to the next planned executor step or
   finish when the plan/budget is exhausted. This skips replanner calls and
   preserves existing default graph behavior. ReAct ignores the option.
6. **Benchmark testability**: Export argument parsing, table formatting, and
   a `runBenchmark` function with an injectable strategy factory. Keep the
   default factory internal and create the production strategies with the
   supplied store and replanner setting.
7. **C2 severity translation**: Keep the accepted domain severity enum
   unchanged. The C2 prompt includes the requested “severidade 2” and
   explicitly says the benchmark's mapping is `high`; do not add a generic
   `sevN` alias to operational tools.

### Post-design Constitution Check

| Principle | Status | Evidence |
|---|---|---|
| I. Layers and boundary validation | PASS | Zod validates public CLI options; strategy/store interfaces remain the application boundaries. |
| II. Explicit errors and side effects at edges | PASS | Stores are isolated and failures remain incorrect rows with stderr diagnostics. |
| III. Tests and types | PASS | Injected factories allow deterministic state-oracle tests and `node:test` coverage. |
| IV. Security by default | PASS | No credential handling changes or `.env` reads are introduced. |
| V. Spec Kit and controlled changes | PASS | Only benchmark and directly coupled replanner configuration are in scope. |

No violations were introduced by the design.

## Project Structure

### Documentation (this feature)

```text
specs/003-operational-benchmark/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   └── bench-cli.md
└── tasks.md              # Generated by the next Spec Kit phase
```

### Source Code (repository root)

```text
src/
├── bench.ts                              # CLI, scenario runner, state scoring, table
├── bench.test.ts                         # deterministic benchmark tests
└── agents/
    ├── plan-and-execute.ts               # optional replanner dependency
    └── strategies.test.ts                # no-replanner strategy tests
```

**Structure Decision**: Extend the existing single `src/` project. The
benchmark is a CLI entry point and uses the existing models, seed data, and
strategy factories; no new package or storage layer is needed.

## Complexity Tracking

No constitution violations or additional architectural projects require
justification.
