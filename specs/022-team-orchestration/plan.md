# Implementation Plan: Team Incident Orchestration

**Branch**: `022-team-orchestration` | **Date**: 2026-12-02 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/022-team-orchestration/spec.md`

## Summary

Add a `team` reasoning strategy implemented under `src/team/` and expose it through the production `/chat` router. A per-turn LangGraph blackboard carries the request, `analista` findings, `planejador` steps, `executor` outcomes, and supervisor state. A supervisor uses the existing structured-output helper to select `analista`, `planejador`, `executor`, or `done`, and supplies `{ next, brief }`. Every supervisor decision emits a `handoff` event from `supervisor` to the selected role or `done`. Role capabilities are enforced with separate prompts/schemas and closed tool allowlists; incident changes continue exclusively through the existing validated incident tools. The HTTP trace contract accepts the event and the web “Ver raciocínio” viewer labels it. A state counter limits role dispatches to eight.

## Technical Context

**Language/Version**: TypeScript ESM, strict mode; Node.js 22 LTS.

**Primary Dependencies**: Existing `@langchain/langgraph`, `@langchain/core`, `@langchain/openai`, and Zod. Reuse `createModel`, `invokeStructuredOutput`, `createOpsTools`, and `invokeOpsTool`; no dependency changes.

**Storage**: No new persisted entities. The team blackboard exists only for one strategy run; ordinary chat turns and traces continue through existing storage. SQLite route/node CHECK constraints require a one-time transactional migration that preserves existing request and trace rows.

**Testing**: `node:test` via `tsx`; focused team tests plus route/trace integration tests; `npm run typecheck`; web tests and build for the trace UI.

**Target Platform**: Node.js API (`/chat`) and the existing Vite/React web client.

**Project Type**: TypeScript web service with a separate web client.

**Performance Goals**: Dispatch no more than eight roles per team turn. Each supervisor decision and role invocation contributes to existing `llmCalls` metrics; preserve first-call usage and existing turn deadline behavior.

**Constraints**:
- Supervisor outputs must be revalidated against a closed `next` enum and non-empty brief; invalid output and role failures remain explicit errors.
- `analista` may use read-only operational tools only; `planejador` receives no tools; `executor` may use only incident-specific tools and invokes them through `invokeOpsTool`.
- No team role receives generic per-run tools, and no role may mutate operational state through direct store access.
- The eight-dispatch limit is an explicit state guard, not a LangGraph recursion limit: graph nodes and structured-output fallback attempts are not role dispatches.
- Existing incident tool/service validation is the only supported enforcement path. The current tool layer does not expose a distinct human-approval API, so this feature must not invent or claim one.
- `handoff` briefs are operational trace content; they must not contain credentials or secrets.

**Scale/Scope**: One new strategy, three role behaviors, one supervisor loop, one trace event, and the route/schema/UI integration points required for `/chat`. The SQLite constraint migration adds no entities; no external service is introduced.

## Constitution Check

| Principle | Gate | Assessment |
|---|---|---|
| I. Explicit layers and boundary validation | Pass | Keep the strategy in `src/team/`; use existing validated operational tools and Zod validation at HTTP, persisted-request, and UI trace boundaries. No new direct I/O path. |
| II. Explicit errors and effects at edges | Pass | Structured-output and role failures propagate; only the executor reaches incident operations through `invokeOpsTool`. No success-shaped fallback. |
| III. Tests and types are part of delivery | Pass | Add deterministic `node:test` coverage, strict type coverage, and web trace tests/build. |
| IV. Security by default | Pass | Do not read `.env` or add secrets/production data. Keep tool capabilities allowlisted and the blackboard transient. |
| V. Spec and controlled changes | Pass | Feature has a spec; this plan is the second required stage. Task generation and implementation remain subsequent stages. |

No constitution deviation is required.

## Design Decisions

1. **Use a nested state graph for team coordination.** The outer production graph remains responsible for context, routing, response assembly, and model-call logging. A team-specific `StateGraph` owns the ephemeral blackboard and role loop, matching the existing LangGraph approach in `src/agents/plan-and-execute.ts`.
2. **Reuse structured-output infrastructure.** Add a `"Team supervisor"` stage to `StructuredOutputStage` and call `invokeStructuredOutput` with a Zod schema for `{ next, brief }`. This retains the current function-calling-to-JSON-mode parse fallback and call accounting.
3. **Treat `done.brief` as the user-facing final answer.** For `next: "done"`, the brief is the supervisor’s concise synthesis of the blackboard; it is not dispatched to a role. Emit a final `handoff` to `done`, then end the team graph.
4. **Enforce role boundaries in code, not just prompts.** `analista` tools are read-only (`list_alerts`, `list_incidents`, `consult_runbook`, `check_provider_status`) and its Portuguese system prompt requests factual findings about firing alerts with date/severity, recent open/resolved incidents, relevant runbooks, provider status, and known team windows/facts. It forbids solutions and mutations, and forbids asserting facts absent from observations. `planejador` has no tools; `executor` is limited to incident operations (`list_incidents`, `open_incident`, `resolve_incident`) and uses the existing schemas/services through `invokeOpsTool`. The executor produces and executes at most one tool operation per dispatch; further work requires another supervisor dispatch and consumes the same eight-role budget.
5. **Make the dispatch cap deterministic.** Increment the role counter immediately before entering a role. If the supervisor requests a ninth dispatch, stop and return an explicit limit outcome without invoking that role. The supervisor may still choose `done` after the eighth role; `done` is not a role dispatch.
6. **Keep supervisor decisions in the strategy trace.** Add `HandoffTraceEvent` to `ReasoningTraceEvent` with `from: "supervisor"`, `to` equal to `analista | planejador | executor | done`, and `brief`. Emit it for every supervisor decision, including `done`. The production graph tags it with node `team`; existing trace persistence and response assembly remain in place after their schemas accept the new event/node/route.
7. **Preserve existing metrics and resilience.** Count structured-output attempts for the supervisor and each role in `llmCalls`; propagate `FirstCallUsageRecorder` callbacks through the inner graph and let the existing outer `ModelCallLog` capture fallback events. Do not add a separate model or persistence mechanism.
8. **Migrate SQLite constraints without losing request history.** Rebuild the existing request and trace tables transactionally when their route/node CHECK constraints lack `team`; copy all rows before dropping legacy tables. Runtime Zod validation separately enforces the exact handoff payload.

## Project Structure

### Documentation (this feature)

```text
specs/022-team-orchestration/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   └── chat-team-trace.md
└── tasks.md
```

### Source Code

```text
src/
├── agents/
│   ├── index.ts                    # Register the team strategy
│   ├── production-graph.ts         # Expose and execute the team route
│   ├── strategy-router.ts          # Document team route for automatic selection
│   ├── structured-output.ts        # Add team supervisor stage
│   ├── types.ts                    # Team route, handoff trace, and node types
│   ├── tools.ts                    # Reuse existing tool schemas and invocation
│   ├── model-call-log.ts           # Existing model fallback tracking
│   ├── plan-and-execute.ts         # Existing graph/metrics precedent
│   ├── model.ts                    # Existing resilient model factory
│   ├── production-graph.test.ts    # Route, node, and trace integration coverage
│   └── strategy-router.test.ts     # Automatic route coverage
├── team/
│   ├── team-strategy.ts            # Blackboard graph, supervisor, and roles
│   └── team-strategy.test.ts       # Deterministic role, boundary, and cap tests
├── http/
│   ├── server.ts                   # Validate route, node, and handoff event
│   └── server.test.ts              # HTTP trace contract coverage
├── models/
│   ├── request-store.ts            # Persist accepted team route/node trace values
│   └── request-state.ts            # Include team in request-state route summaries
├── store/
│   └── sqlite-request-store.ts     # Migrate route/node CHECK constraints
├── arena.ts                        # Format the new handoff trace variant
└── obs/
    └── logger.ts                   # Accept team route/node in structured logs

web/src/
├── types/trace.ts                  # Add team node typing
├── types/chat.ts                   # Accept team node in API response validation
└── components/TraceViewer.tsx      # Label handoff events in “Ver raciocínio”
```

**Structure Decision**: Keep orchestration isolated in the requested `src/team/` directory, while reusing the existing strategy interface and production graph. The route and trace contracts are updated at every existing validation/persistence boundary; an in-place transactional SQLite migration preserves existing records while expanding CHECK constraints. No separate server, store, or package is introduced.

## Validation Strategy

- Unit tests use fake models/structured outputs and an in-memory `OpsStore`; no OpenRouter credentials or live operational service calls.
- Assert `analista` cannot invoke mutation tools or assert facts absent from observations, `planejador` receives no tools, and executor cannot invoke tools outside its incident allowlist.
- Assert tool arguments pass through existing Zod schemas and `invokeOpsTool`; invalid arguments must reject without mutating state.
- Assert repeated dispatch decisions never invoke more than eight roles and return the explicit limit outcome.
- Assert `done.brief` becomes the final response, invalid supervisor output/role errors reject, and handoff events preserve order and source/destination/brief.
- Exercise `team` through route selection/override, API trace validation, request trace storage, request-state route aggregation, and the web trace viewer.
- Validate with `npm run test`, `npm run typecheck`, `npm run test --prefix web`, and `npm run build --prefix web`.

## Constitution Check (Post-Design)

All gates still pass. The nested graph is an implementation detail of the strategy; it does not add a new architectural layer or I/O path. All operational mutations remain on the existing service/tool path, all boundaries retain schema validation, and new behavior has deterministic tests. No constitution deviation is required.

## Complexity Tracking

No constitution violations or extra architectural components are introduced.
