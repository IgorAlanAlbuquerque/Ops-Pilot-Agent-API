# Research: Unified Production Graph with Strategy Router

**Feature**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md)

No `NEEDS CLARIFICATION` remained in the Technical Context. The decisions below settle the open
design points found while reading the current code (`src/services/chat.ts`, `src/agents/*`,
`src/http/server.ts`).

## R1. Where the graph lives and who does the I/O

- **Decision**: `src/agents/production-graph.ts` defines the topology with LangGraph's
  `StateGraph`: `START → context → router → {react | plan-and-execute | reflection} → response →
  END`, with a conditional edge on the routed decision. The graph does no I/O of its own: the
  `context` and `response` node bodies are passed in by the chat service, which keeps owning the
  stores, the summarizer, recall, storage and learning. The strategies and the router are passed in
  too.
- **Rationale**: the request asks for these nodes in `production-graph.ts`. Injecting the I/O nodes
  keeps Principle I (agents/domain do no direct I/O; the service orchestrates) and lets the graph be
  tested with plain fakes. LangGraph is already a dependency and already used the same way by
  Plan-and-Execute.
- **Alternatives considered**: (a) a plain `async` pipeline in `chat.ts` — simpler, but not the
  graph the request asks for, and the route switch would be an `if` chain; (b) the graph reading the
  stores directly — breaks the layering and forces store fakes into graph tests.

## R2. Compile per turn, closures for per-turn values

- **Decision**: `runProductionTurn(dependencies, turn)` builds and compiles the graph on each call,
  like `createPlanAndExecuteStrategy` does per run. Per-turn values that are not data (the abort
  signal, the per-run extra tools) are captured in closures; only the data flowing between nodes
  lives in the graph state. The signal is also passed to `graph.invoke(..., { signal })` so LangGraph
  stops between nodes once the HTTP deadline fires.
- **Rationale**: compiling six nodes costs microseconds, far below one model call. It avoids putting
  an `AbortSignal` into graph state.
- **Alternatives considered**: compile once per service and pass the signal through state or
  `configurable` — workable, but mixes non-data into state for no measurable gain.
- **Note**: LangGraph forbids a node name that equals a state channel name, so the channels use
  distinct names (`turn`, `prepared`, `decision`, `outcome`, `events`, `result`).

## R3. Router call: structured output with the existing fallback

- **Decision**: a new module `src/agents/strategy-router.ts` exports `createStrategyRouter({
  modelFactory?, timeoutMs? })`. It calls the existing `invokeStructuredOutput` (which wraps
  `model.withStructuredOutput`, function calling first, JSON mode as fallback) with a new stage name
  `"Strategy router"` and the schema `{ route: enum(available routes), reason: string, trimmed,
  min 1 }`. The output is re-validated with `safeParse`, as the Plan-and-Execute executor does,
  because not every model wrapper enforces the schema. A valid `reason` longer than 280 characters
  is cut to 280 (`…` appended), per the spec's edge case.
- **Input**: a system message with the route table (R4) and one user message with the raw new
  message only — no history, summary or memories (FR-005).
- **Model**: `createModel()` by default, the same provider and env settings as the strategies; tests
  pass `FakeListChatModel` through `modelFactory`. The model is created lazily on the first routed
  call, so overrides never build a model.
- **Alternatives considered**: free-text answer parsed by regex (fragile); classifying by keywords
  without a model (cheap, but not what the request asks for and poor on paraphrases).

## R4. Route table in the prompt

- **Decision**: a pure `routerInstructionsFor(routes)` builds the system prompt: one instruction
  paragraph plus a Markdown table with one row per available route (`Route | Use when | Example`):
  - `react` — a direct lookup or a single action (list alerts, consult one runbook);
  - `plan-and-execute` — several dependent operational steps (investigate, then open or resolve an
    incident);
  - `reflection` — the answer makes claims that must be checked against tool evidence before being
    given (diagnosis, root cause, status summaries someone will act on).
  The table rows are exported as `ROUTE_TABLE` so tests can assert that every route appears.
- **Rationale**: the request says "tabela no prompt"; a table is easy to audit and to extend.

## R5. Overrides (`strategy`, `reflect`)

- **Decision**: a pure `resolveOverride({ strategy, reflect }, available)` returns either
  `undefined` (route with the router) or a decision with `override: true`:

  | `strategy` | `reflect` | Route | Reflection base |
  | --- | --- | --- | --- |
  | absent | `false` | router decides | `react` when routed to `reflection` |
  | absent | `true` | `reflection` | `react` |
  | `react` / `plan-and-execute` | `false` | that strategy | — |
  | `react` / `plan-and-execute` | `true` | `reflection` | that strategy |
  | `reflection` | any | `reflection` | `react` |
  | anything else (incl. blank) | any | `UnknownStrategyError` (422), nothing runs | — |

  Override reasons are fixed strings: `"Strategy requested by the client."` and, when `reflect`
  drove it, `"Reflection requested by the client."`.
- **Rationale**: keeps every request valid today valid and behaving the same (SC-005); `reflect`
  over `plan-and-execute` keeps wrapping it as before. The unknown-strategy check stays before the
  conversation check and before any step runs, as today.
- **HTTP**: `strategy` changes from `z.string().trim().default("react")` to
  `z.string().trim().optional()`. A present but blank value still trims to `""` and is rejected
  with 422, as the current test expects.

## R6. Failure, timeout and abort semantics of the router

- **Decision**:
  - The router has its own timeout (default 15 s), combined with the turn's signal through
    `AbortSignal.any`, as the history summarizer does. `invokeStructuredOutput` gains an optional
    `{ signal }` argument that is forwarded to `invoke`.
  - **Turn aborted** (the HTTP signal fired): the error is rethrown; the turn aborts as today and
    nothing is stored.
  - **Any other failure** (provider error, router timeout, parse failure after both methods, a
    route outside the enum, a blank reason): the decision is `react`, `override: false`, reason
    `ROUTER_FALLBACK_REASON` = `"Router failed; using the default route react."`. One
    `console.error("Strategy routing failed.", error)` line, with no message text.
  - **No router configured** (tests, or a service built without one): the same fallback with
    reason `"No router configured; using the default route react."`, and no log line.
- **Counting failed calls**: `invokeStructuredOutput` throws a `StructuredOutputError` (subclass of
  `Error`, same messages as today) that carries `llmCalls` — 1 when the first call failed outright,
  2 when both methods were tried. The router reports that count, so `llmCalls` counts every
  attempted call, as feature 013 does for the summarizer.
- **Rationale**: FR-006 and SC-004 (a routing problem never fails a turn), FR-011 (the deadline
  still aborts at any step).

## R7. Trace `node` field and the `route` event

- **Decision**: strategies stay unchanged and keep emitting `ReasoningTraceEvent` without `node`
  (FR-012). The graph tags events as it collects them: the `context` node tags the `summarize`
  event, the `router` node emits the `route` event tagged `router`, and the strategy node maps its
  result's trace to `{ ...event, node: <route> }`. The `response` node adds no event. Order:
  `summarize?` → `route` → strategy events.
- **Types** (in `src/agents/types.ts`): `RouteName`, `GraphNodeName`, `RouteTraceEvent` and
  `ChatTraceEvent = (ReasoningTraceEvent | SummarizeTraceEvent | RouteTraceEvent) & { node:
  GraphNodeName }`. `ReasoningTraceEvent` is not changed, so the arena formatter, the bench and the
  MCP server need no change.
- **Alternatives considered**: adding `node` inside each strategy — touches every strategy and the
  arena/bench output, against FR-012.

## R8. Metrics

- **Decision**: `llmCalls = strategy + summarizer + router` (router: 0 on an override or when
  unconfigured). `promptTokens` and `firstCallEstimate` still come from the strategy's own
  `FirstCallUsageRecorder`, which never sees the router's call because the router runs outside the
  strategy; `contextBreakdown` is computed exactly as in feature 014. `historyMessages`,
  `recalledMemories` and `contextTrim` are unchanged.
- **Rationale**: FR-010; keeps `promptTokens` aligned with `contextBreakdown` (feature 012).

## R9. Available routes and the registry

- **Decision**: `createStrategyRegistry` is unchanged (`react`, `plan-and-execute`). The graph's
  available routes are the registered ones among `react` and `plan-and-execute`, plus `reflection`
  whenever `react` is registered. The router's enum and route table list only available routes, so
  a test service that registers only `react` routes to `react` or `reflection`. An override naming
  an unregistered strategy is an `UnknownStrategyError`, as today.
- **Rationale**: existing tests build services with only a `react` fake; they keep working.

## R10. Response node and existing guarantees

- **Decision**: the `response` node holds today's tail of `chat.run`: `signal.throwIfAborted()`,
  create the conversation if new, append the exchange, schedule learning unless the turn called
  `forget_preference`, and assemble the `ChatResult` with metrics. The `context` node holds today's
  head: `buildHistory` (summarize when due), `safeRecall`, memory tools, `buildContext`. Both are
  moved, not rewritten, so the behavior covered by the existing chat tests is preserved (FR-011).
