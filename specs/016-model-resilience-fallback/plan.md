# Implementation Plan: Model Resilience with Reserve Fallback

**Branch**: `016-model-resilience-fallback` | **Date**: 2026-11-29 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/016-model-resilience-fallback/spec.md`

**Note**: This template is filled in by the `/speckit-plan` command; its definition describes the execution workflow.

## Summary

The model factory (`createModel()` in `src/agents/model.ts`) returns a `ResilientChatOpenAI`. It is
a `ChatOpenAI` subclass that overrides only `_generate`:

```text
_generate(messages, options)
  primary = RunnableLambda(super._generate).withRetry({ stopAfterAttempt: 2, onFailedAttempt })
  call    = reserve ? primary.withFallbacks([RunnableLambda(record → reserve._generate)]) : primary
  → served(id)  |  abort: rethrow  |  exhausted: ModelUnavailableError
```

- **Layer** (R1):
  - Retry and failover wrap the **raw model call**, under `bindTools` and `withStructuredOutput`.
  - Every consumer keeps its `BaseChatModel` and needs no change: react, plan-and-execute,
    reflection, router, summarizer and learning reflector.
  - Parse errors never fail over.
  - Returning `withRetry(...).withFallbacks(...)` straight from the factory does not work:
    `createReactAgent` rejects `RunnableWithFallbacks`, and it drops `RunnableRetry` when it
    rebinds tools.
- **Retry** (R3):
  - `ChatOpenAI`'s own 6 internal retries are turned off (`maxRetries: 0`).
  - `withRetry` is the only retry layer: 2 attempts by default (the user's example), only for transient errors (abort, then
    `getRetryable`, then status).
  - Non-transient errors go straight to the reserve.
- **Reserve** (R4, R5):
  - The reserve is optional and set in `OPENROUTER_MODEL_FALLBACK`. Blank or equal to the primary
    means none.
  - It is tried once. `RunnableWithFallbacks` never fails over after an abort.
- **Reporting** (R6–R8):
  - A per-turn `ModelCallLog` in `AsyncLocalStorage` records each takeover and each served model.
  - The production graph turns the records into chat-level `fallback` trace events, tagged with
    `node` and placed first in their node's segment.
  - It sets `metrics.modelUsed` to the strategy step's last served model.
  - LangChain callbacks were rejected: strategies replace inherited callbacks, and most calls pass
    none.
- **503** (R9):
  - `ModelUnavailableError` is found anywhere in the error's `cause` chain, so it is also caught
    inside `StructuredOutputError`.
  - It maps to `503 { "error": "Model unavailable" }`, after 400/422/404/504.
  - A summarizer or router exhaustion is still absorbed as it is today.

## Technical Context

**Language/Version**: TypeScript ESM, `strict: true`, Node.js 22 LTS

**Primary Dependencies**:

- the existing `@langchain/openai` (`ChatOpenAI`, subclassed);
- `@langchain/core`: `RunnableLambda`, `withRetry`, `withFallbacks`, `getRetryable`;
- `node:async_hooks` (`AsyncLocalStorage`);
- Zod.

**No new packages.**

**Storage**: N/A. Nothing new is persisted.

**Testing**: `node:test` via `tsx`, with no network.

- A scripted fake `fetch` is injected through `createModel({ env, fetch })`. The tests exercise the
  real `ChatOpenAI` stack: tools, both structured-output methods, and parsers.
- `env` is passed explicitly, because `npm run test` loads `.env`.
- At most one test waits a real retry backoff (about 1–2 s), because `RunnableRetry` cannot change
  it (R3, R10).

**Target Platform**: The existing Node.js HTTP service, plus the arena and bench CLIs

**Project Type**: The existing single Node.js project

**Performance Goals**:

- A healthy primary: exactly one HTTP request per model call, with no added waits (SC-002).
- A dead primary with a non-transient error: one primary request, then the reserve, with no waits.
- A primary with transient errors: at most 2 attempts by default. The backoff adds about 1–2 s in the worst
  case before the failover.
- In the worst case this is fewer calls than today: 2 + 1, against up to 7 internal attempts.

**Constraints**:

- The HTTP deadline (504) and the abort signal keep priority over everything. An aborted call never
  retries, never fails over and never becomes 503 (FR-010).
- No provider text, prompt or answer in the 503 body, the trace or the logs (FR-012).
- `ReasoningTraceEvent`, `ReasoningMetrics`, `invokeStructuredOutput`, `FirstCallUsageRecorder` and
  the strategies stay unchanged.
- `createModel()` keeps its no-argument call shape.

**Scale/Scope**:

- **New**:
  - `src/agents/model-call-log.ts` and `model-call-log.test.ts`;
  - `src/agents/model.test.ts`.
- **Changed**:
  - `src/agents/model.ts`: `readModelConfig`, `ResilientChatOpenAI`, `ModelUnavailableError`,
    the classifiers, `createModel` options;
  - `src/agents/types.ts`: `FallbackTraceEvent`, `ChatTraceEvent`;
  - `src/agents/production-graph.ts` and `production-graph.test.ts`;
  - `src/services/chat.ts` and `chat.test.ts`: `modelUsed`, re-export;
  - `src/http/server.ts` and `server.test.ts`;
  - `.github/copilot-instructions.md`.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Gate | Result |
| --- | --- | --- |
| I. Explicit layers and boundary validation | The resilience lives in the model layer (`src/agents/model.ts`) and the reporting in `src/agents/`. Neither does store I/O. The HTTP edge imports `ModelUnavailableError` through the chat service's re-export, as it does `UnknownStrategyError`. The `/chat` response schema validates the new `fallback` event and `modelUsed` with Zod | ✅ PASS |
| II. Explicit errors, side effects at the edges | Exhaustion is a domain error (`ModelUnavailableError`), translated to 503 only at the HTTP edge. `readModelConfig`, `isTransientModelError`, `fallbackReasonOf` and `findModelUnavailable` are pure. `env` and `fetch` are injectable. The per-turn log is in-memory `AsyncLocalStorage`, not I/O, and is owned by `runProductionTurn` | ✅ PASS |
| III. Tests and types are part of delivery | Model, log, graph, chat and HTTP tests as listed in [quickstart.md](./quickstart.md), with no network. `npm run test` and `npm run typecheck` stay green | ✅ PASS (planned) |
| IV. Security by default | One new **non-secret** setting, read from the environment only. The same key is used for both models. No credentials or provider messages in the response, trace or logs. Agents never read `.env`: the quickstart sets model ids inline in the shell | ✅ PASS |
| V. Specs and controlled changes | specify → plan → tasks → implement in `specs/016-model-resilience-fallback/`. A focused change: one factory, one log module, three consumers of the result (graph, service, edge), and no strategy changes | ✅ PASS |
| Stack | LangChain/LangGraph on OpenRouter, Zod, `node:test` via `tsx`. No SQL changes. The MCP server makes no model calls and is untouched, so the stdout rule holds. The `Model fallback:` line goes to stderr | ✅ PASS |

**Post-design re-check (after Phase 1)**: ✅ PASS. Complexity Tracking is empty.

- **Recorded design choice** (not a violation): `ResilientChatOpenAI` extends `ChatOpenAI` instead of
  composing two models. Research R1 explains why: the parser layering and `jsonMode` support. The
  primary calls its reserve's protected `_generate`, which TypeScript allows because both are the
  same class.
- **Agent guidance**: `.github/copilot-instructions.md` is updated with:
  - `OPENROUTER_MODEL_FALLBACK`;
  - the retry-then-failover factory;
  - the `fallback` event;
  - `metrics.modelUsed`;
  - the 503.

  The Governance section requires this. The constitution itself needs no amendment.

## Project Structure

### Documentation (this feature)

```text
specs/016-model-resilience-fallback/
├── plan.md                     # This file
├── research.md                 # Phase 0: R1–R10
├── data-model.md               # Phase 1: config, classification, records, log, error, event, metric, call states
├── quickstart.md               # Phase 1: validation guide
├── contracts/
│   └── model-resilience.md     # Phase 1: env, /chat 200/503 changes, module APIs
├── checklists/
│   └── requirements.md         # Spec quality checklist
└── tasks.md                    # Phase 2 (/speckit-tasks; not created here)
```

### Source Code (repository root)

```text
src/
├── agents/
│   ├── model.ts                  # CHANGED: readModelConfig, ResilientChatOpenAI (_generate: withRetry + withFallbacks),
│   │                             #          ModelUnavailableError, isTransientModelError, fallbackReasonOf, createModel(options?)
│   ├── model.test.ts             # NEW: config, classifiers, fake-fetch call scenarios, tools + structured output through the subclass
│   ├── model-call-log.ts         # NEW: ModelCallLog, runWithModelCallLog, currentModelCallLog (AsyncLocalStorage)
│   ├── model-call-log.test.ts    # NEW: scoping, close(), no log outside a turn
│   ├── types.ts                  # CHANGED: FallbackTraceEvent; ChatTraceEvent union
│   ├── production-graph.ts       # CHANGED: per-turn log, per-node fallback events, ResponseInput.modelUsed
│   ├── production-graph.test.ts  # CHANGED: event placement and node tags, modelUsed, log closed
│   └── react.ts, plan-and-execute.ts, reflection.ts, strategy-router.ts,
│       history-summarizer.ts, structured-output.ts   # unchanged
├── memory/learning-reflector.ts  # unchanged (background; writes after close are dropped)
├── services/
│   ├── chat.ts                   # CHANGED: metrics.modelUsed; re-export ModelUnavailableError
│   └── chat.test.ts              # CHANGED: modelUsed and fallback events pass through
└── http/
    ├── server.ts                 # CHANGED: fallback event + modelUsed in the response schema; findModelUnavailable; 503 branch
    └── server.test.ts            # CHANGED: 503 (direct and wrapped in a cause), 504 wins, schema checks
.github/copilot-instructions.md   # CHANGED: agent guidance
```

**Structure Decision**: the existing single project. The feature follows feature 015's pattern:

- chat-level trace events are defined in `src/agents/types.ts`;
- the graph adds them;
- the service passes them through;
- the HTTP edge validates them.

The only new module, `model-call-log.ts`, sits next to the model factory that writes to it.

## Complexity Tracking

No Constitution Check violations. This section is intentionally empty.
