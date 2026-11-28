# Implementation Plan: Camada Reflection

**Branch**: `002-reflection-layer` | **Date**: 2026-11-16 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/002-reflection-layer/spec.md`

## Summary

Add `withReflection(strategy, opts)` as a decorator around any existing
`ReasoningStrategy`. It runs the base strategy once, evaluates its answer using
the configured OpenRouter model and the available trace observations, and
regenerates only the answer when the critic rejects it. A rejected final
reflection cycle gets one last regeneration and is explicitly marked
unapproved; no operational tools are rerun. The arena will expose
`reflect:react` and `reflect:plan-and-execute` while leaving its base strategy
selections unchanged.

The decorator will use the shared model factory and structured-output path,
with an injectable model factory for deterministic tests. A reflection-specific
trace event will distinguish its approval decision from Plan-and-Execute's
existing replanner critique. Additional model calls will be added to the base
metrics.

## Technical Context

**Language/Version**: TypeScript ESM, strict mode, Node.js 22 LTS

**Primary Dependencies**: `@langchain/core`, `@langchain/openai`,
`@langchain/langgraph`, Zod, `node:test` via `tsx`; no new dependencies

**Storage**: N/A; Reflection is an in-process decorator and does not persist data

**Testing**: Focused deterministic `node:test` tests with injected fake
strategies and model responses; `npm run test` and `npm run typecheck`

**Target Platform**: Node.js CLI/application

**Project Type**: TypeScript backend and CLI

**Performance Goals**: No additional model calls when `maxReflections` is zero;
otherwise at most one critic call and one regeneration call per rejected cycle

**Constraints**: Default `maxReflections` is 2; reject invalid negative or
non-integer limits; execute the base strategy and its tools once only; count
structured-output retries as model calls; report model and parse failures
explicitly; no live network calls in tests

**Scale/Scope**: One strategy result per run; at most two reflection cycles by
default (up to four extra model invocations if every critic rejects)

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Status | Application |
|---|---|---|
| I. Layers and boundary validation | PASS | Reflection stays in the agent/service layer; options and critic output are validated with Zod. The CLI continues validating strategy names. |
| II. Explicit errors and side effects at edges | PASS | The base strategy runs once. Regeneration is a model-only operation and cannot invoke tools; critic, parsing, and regeneration failures propagate explicitly. |
| III. Tests and types | PASS | New decorator and arena behavior receive deterministic tests; strict TypeScript, unit tests, and typecheck remain required. |
| IV. Security by default | PASS | The existing model factory reads environment configuration; no `.env` file is read and no credentials are added to source or fixtures. |
| V. Spec Kit and controlled changes | PASS | This plan is based on the approved feature spec and precedes task generation and implementation. |

No gate violations or unresolved requirements were found before research.

## Phase 0: Research

See [research.md](./research.md). The design reuses the established
`ReasoningStrategy` result and model factory, isolates reflection from
tool-executing strategies, and uses the existing structured-output fallback
behavior. No new package or external service is needed.

## Phase 1: Design

See [data-model.md](./data-model.md), [contracts/reflection.md](./contracts/reflection.md),
[contracts/arena-cli.md](./contracts/arena-cli.md), and
[quickstart.md](./quickstart.md).

### Key design decisions

1. **Decorator composition**: `withReflection` returns a strategy named
   `reflect:${strategy.name}`. It passes the original `ReasoningInput` to the
   base strategy exactly once.
2. **Model configuration**: The critic and answer regenerator use the
   `createModel` factory, so they use the same configured model/provider as the
   built-in base strategies. `ReflectionOptions.modelFactory` is an injection
   seam for deterministic tests and custom callers. A single model instance is
   reused for critic and regeneration calls within a reflected run.
3. **No repeated operations**: Critic context includes the original request,
   current candidate answer, and visible observations from the trace. A
   regeneration is a direct model invocation without tools; prior actions are
   never replayed.
4. **Cycle and limit behavior**: Each cycle performs one structured critic
   call. Approval returns immediately. Rejection triggers one regeneration,
   including in the final allowed cycle. The final regenerated answer is
   returned without another critic call and its answer trace event is marked
   `approved: false`. `maxReflections: 0` returns the base result without
   creating or invoking the reflection model.
   On approval, the decorator marks the last answer trace event `approved: true`,
   appending one if the base strategy did not provide an answer event.
5. **Trace typing**: Keep the shared `type: "critique"` event kind, and add a
   `source` discriminator (`"replanner"` or `"reflection"`) so the existing
   Plan-and-Execute critique and the approval/feedback event are type-safe.
   The answer event gains optional `approved` metadata used only by reflected
   results.
6. **Structured-output reuse**: Extract the Plan-and-Execute structured-output
   invocation/fallback into an agent helper so both planner/replanner and the
   Reflection critic share error handling and accurate call counts.
7. **Arena defaults**: Add both reflected names to the accepted strategy set
   without changing the existing default selection or the behavior of base
   strategies.

### Post-design Constitution Check

| Principle | Status | Evidence |
|---|---|---|
| I. Layers and boundary validation | PASS | The decorator validates options and critic schema; arena names remain validated at the CLI boundary. |
| II. Explicit errors and side effects at edges | PASS | Only the base strategy can call operational tools. Failed critic/structured-output/regeneration calls do not become successful results. |
| III. Tests and types | PASS | The model seam enables offline tests for acceptance, rejection, limits, trace ordering, call counts, and non-reexecution. |
| IV. Security by default | PASS | Prompts use only the operator request and trace evidence; model credentials continue through the existing factory. |
| V. Spec Kit and controlled changes | PASS | Artifacts are confined to the active feature design and directly related agent/arena integration points. |

No violations were introduced by the design.

## Project Structure

### Documentation (this feature)

```text
specs/002-reflection-layer/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── arena-cli.md
│   └── reflection.md
└── tasks.md              # Generated in the next Spec Kit phase
```

### Source Code (repository root)

```text
src/
├── agents/
│   ├── reflection.ts             # withReflection decorator
│   ├── reflection.test.ts        # deterministic decorator tests
│   ├── structured-output.ts      # shared structured-output invocation
│   ├── types.ts                  # reflection/replanner trace variants
│   └── plan-and-execute.ts       # consume shared structured-output helper
├── arena.ts                      # reflected strategy names and construction
├── arena-cli.test.ts             # CLI strategy selection validation
└── arena-runner.test.ts          # strategy selection/integration coverage
```

**Structure Decision**: Extend the existing single `src/` TypeScript project.
Keep Reflection beside the agent strategies and its tests; update only the
shared trace contract, structured-output helper, and arena integration needed
for this feature.

## Complexity Tracking

No constitution violations or additional architectural projects require
justification.
