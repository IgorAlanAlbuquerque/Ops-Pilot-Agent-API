# Implementation Plan: Unified Production Graph with Strategy Router

**Branch**: `015-unified-production-graph` | **Date**: 2026-11-29 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/015-unified-production-graph/spec.md`

**Note**: This template is filled in by the `/speckit-plan` command; its definition describes the execution workflow.

## Summary

Every `/chat` turn runs through one LangGraph graph, defined in `src/agents/production-graph.ts`:

```text
START → context → router ─┬─ react ─────────────┐
                          ├─ plan-and-execute ──┼→ response → END
                          └─ reflection ────────┘
```

| Node | What it does | Owned by |
| --- | --- | --- |
| `context` | History, summarization when due, recall, memory tools, `buildContext` (feature 014) | Body injected by the chat service (I/O stays in the service, R1) |
| `router` | Override from `strategy`/`reflect`, or a structured-output call returning `{ route, reason }`; emits the `route` event | `src/agents/strategy-router.ts` + `resolveOverride` |
| `react` / `plan-and-execute` / `reflection` | Run the existing strategy on `built.prompt`; tag its events with `node` | Existing strategies, unchanged |
| `response` | Abort check, storage, learning, `ChatResult` and metrics | Body injected by the chat service |

- **Router** (R3, R4): `invokeStructuredOutput` (which uses `withStructuredOutput`, function calling
  then JSON mode) with the schema `{ route, reason }`. The system prompt holds a Markdown route
  table. The input is only the new message. Its own 15 s timeout.
- **Fallback** (R6): any failure that is not the turn's abort routes to `react`, with a fixed
  reason, and never fails the turn.
- **Override** (R5): `strategy` becomes optional with no default. When it is given, or when
  `reflect: true`, the router makes no model call and the `route` event has `override: true`.
  `reflect` over `plan-and-execute` keeps wrapping Plan-and-Execute.
- **Trace** (R7): one `route` event per turn, after `summarize` and before the strategy's events.
  Every event carries `node`. `ReasoningTraceEvent` is unchanged, so the arena, the bench and the
  MCP server are untouched.
- **Metrics** (R8): `llmCalls` adds the router's attempted calls. Everything else is unchanged.

## Technical Context

**Language/Version**: TypeScript ESM, `strict: true`, Node.js 22 LTS

**Primary Dependencies**: the existing `@langchain/langgraph` (`StateGraph`), `@langchain/core`
(`withStructuredOutput` through `invokeStructuredOutput`; `FakeListChatModel` in tests only) and
Zod. **No new packages.**

**Storage**: N/A. Nothing new is persisted; conversations, summaries and memories are used exactly
as today.

**Testing**: `node:test` via `tsx`, with no network.

- **Pure tests**: `routerInstructionsFor`, `resolveOverride`, `availableRoutes`.
- **Router tests**: `createStrategyRouter` with `FakeListChatModel`, covering valid, malformed,
  unknown-route, blank-reason, throwing and aborted cases.
- **Graph tests**: `runProductionTurn` with recording fake strategies, a fake router and stub
  `context`/`response` bodies.
- **Chat and HTTP tests**: the existing suites, through the graph, with `:memory:` SQLite and the
  fake summarizer and embedder.

**Target Platform**: The existing Node.js HTTP service

**Project Type**: The existing single Node.js project

**Performance Goals**:

- Routing adds at most one model call per turn (two only on the structured-output fallback), and
  none on an override (SC-006).
- The router's prompt is constant-size: instructions plus the new message.
- Compiling the six-node graph per turn costs far less than one model call.

**Constraints**:

- A routing failure never fails a turn (SC-004), while the HTTP deadline still aborts at any step.
- The context sent to each strategy is byte-identical to feature 014's.
- Every request that is valid today stays valid and runs the same strategy (SC-005).
- The router's log line carries no message text.

**Scale/Scope**:

- **New**:
  - `src/agents/production-graph.ts` and `production-graph.test.ts`;
  - `src/agents/strategy-router.ts` and `strategy-router.test.ts`.
- **Changed**:
  - `src/agents/types.ts` (`RouteName`, `GraphNodeName`, `RouteTraceEvent`, `ChatTraceEvent`);
  - `src/agents/structured-output.ts` (`signal` option, `StructuredOutputError` with `llmCalls`,
    new stage);
  - `src/services/chat.ts` and `chat.test.ts`;
  - `src/http/server.ts` and `server.test.ts`;
  - `src/index.ts`;
  - `scripts/conversa-longa.sh` (prints the route);
  - `.github/copilot-instructions.md`.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Gate | Result |
| --- | --- | --- |
| I. Explicit layers and boundary validation | The graph and router live in `src/agents/` and do no store I/O: the `context` and `response` bodies are injected by the service (R1). `UnknownStrategyError` moves to agents and is re-exported by the service, so there is no services→agents→services cycle. The HTTP request and response schemas validate `strategy`, `node` and the `route` event with Zod. The router's model output is re-validated with Zod | ✅ PASS |
| II. Explicit errors, side effects at the edges | `resolveOverride`, `availableRoutes` and `routerInstructionsFor` are pure. The model, the timeout and the signal are injected. An unknown strategy stays a domain error mapped to 422 at the edge. Router failures become an explicit fallback decision, never a thrown error | ✅ PASS |
| III. Tests and types are part of delivery | Router, graph, chat and HTTP tests as listed in [quickstart.md](./quickstart.md). `npm run test` and `npm run typecheck` stay green | ✅ PASS (planned) |
| IV. Security by default | No new secrets. The router uses the same env-based model settings. The log line carries no conversation content. Tests use no real model or production data | ✅ PASS |
| V. Specs and controlled changes | specify → plan → tasks → implement in `specs/015-unified-production-graph/`. Focused change: two new modules, one call site rewired, and the strategies untouched | ✅ PASS |
| Stack | LangGraph/LangChain on OpenRouter, Zod, `node:test` via `tsx`. No SQL changes. The MCP server is untouched and keeps its stdout rule | ✅ PASS |

**Post-design re-check (after Phase 1)**: ✅ PASS. Complexity Tracking is empty.

- **Agent guidance**: `.github/copilot-instructions.md` describes the turn as the chat service
  calling `buildContext` and then the chosen strategy. It is updated with the graph, the router, the
  `route` event, the `node` field and the optional `strategy`, as the constitution's Governance
  section requires. The constitution itself needs no amendment.

## Project Structure

### Documentation (this feature)

```text
specs/015-unified-production-graph/
├── plan.md                    # This file
├── research.md                # Phase 0: R1–R10
├── data-model.md              # Phase 1: routes, decision, trace events, graph state, invariants
├── quickstart.md              # Phase 1: validation guide
├── contracts/
│   └── production-graph.md    # Phase 1: /chat request/response changes, module APIs
├── checklists/
│   └── requirements.md        # Spec quality checklist
└── tasks.md                   # Phase 2 (/speckit-tasks; not created here)
```

### Source Code (repository root)

```text
src/
├── agents/
│   ├── production-graph.ts        # NEW: StateGraph context→router→strategy→response, resolveOverride, availableRoutes, UnknownStrategyError
│   ├── production-graph.test.ts   # NEW: routing to each node, overrides, trace order and node tags, llmCalls
│   ├── strategy-router.ts         # NEW: ROUTE_TABLE, routerInstructionsFor, createStrategyRouter (structured output, timeout, fallback)
│   ├── strategy-router.test.ts    # NEW: table in prompt, message-only input, fallback cases, abort
│   ├── structured-output.ts       # CHANGED: signal option, StructuredOutputError(llmCalls), "Strategy router" stage
│   ├── types.ts                   # CHANGED: RouteName, GraphNodeName, RouteTraceEvent, ChatTraceEvent
│   ├── react.ts, plan-and-execute.ts, reflection.ts   # unchanged
│   └── index.ts                   # unchanged (registry)
├── services/
│   ├── chat.ts                    # CHANGED: optional strategy, router dependency, context/response bodies, delegates to runProductionTurn
│   └── chat.test.ts               # CHANGED: route event and node tags, llmCalls with router
├── http/
│   ├── server.ts                  # CHANGED: strategy optional (no default), node + route event in the response schema
│   └── server.test.ts             # CHANGED: omitted strategy is routed; overrides; schema checks
└── index.ts                       # CHANGED: router: createStrategyRouter()
scripts/conversa-longa.sh          # CHANGED: prints the route per turn
.github/copilot-instructions.md    # CHANGED: graph, router, route event, node field
```

**Structure Decision**: the graph and router go in `src/agents/`, next to the strategies they
orchestrate and the structured-output helper they reuse. The path `production-graph.ts` is the
one given in the request. I/O-heavy node bodies stay in `src/services/chat.ts` and are injected,
so the service still orchestrates the stores and `src/agents/` never imports from
`src/services/`. Request and response validation stay at the HTTP edge.

## Complexity Tracking

No constitution violations; nothing to justify.
