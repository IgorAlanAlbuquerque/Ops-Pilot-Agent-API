# Feature Specification: Unified Production Graph with Strategy Router

**Feature Branch**: `015-unified-production-graph`

**Created**: 2026-11-29

**Status**: Draft

**Input**: User description: "Grafo unificado: production-graph.ts: nós contexto, roteador, as 3 estrategias como nós e resposta. roteador: withStructuredOutput (route, reason); tabela no prompt; evento \"route\" e campo node em todo evento de trace. /chat: strategy opcional (se vier, é override no trace)"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The assistant picks the right strategy for each request (Priority: P1)

As an on-call engineer, I want to send a message to `/chat` without choosing a reasoning strategy
and have the assistant pick one that suits the request: a direct tool-using answer for a quick
lookup, a step-by-step plan for a multi-step operation, and a self-checked answer when a claim must
be backed by evidence. Then I get a good answer without having to know how the strategies differ.

**Why this priority**: Today every request without a strategy runs ReAct, and choosing anything
else is the caller's job. Automatic routing is the core value of the feature; the unified flow and
the trace changes exist to support it.

**Independent Test**: With a fake model, send `/chat` requests with no strategy whose router
decision is scripted to each of the three routes. Check that the chosen strategy is the one that
answers, that the trace starts with a `route` event naming that route and the router's reason, and
that the answer, conversation storage and metrics behave as for a request that named that strategy.

**Acceptance Scenarios**:

1. **Given** a request with no strategy, **When** the turn runs, **Then** the router chooses exactly
   one of `react`, `plan-and-execute` or `reflection`, gives a short reason, and that strategy
   produces the answer.
2. **Given** a request with no strategy, **When** the response is returned, **Then** the trace
   contains one `route` event with the chosen route, the reason and `override: false`, placed after
   any `summarize` event and before the strategy's events.
3. **Given** the router's instructions, **When** they are sent to the model, **Then** they include a
   table listing each route and when to use it, so the choice follows written criteria.
4. **Given** the router returns no valid decision (a malformed reply, an unknown route or a failed
   call), **When** the turn runs, **Then** the turn still answers with `react`, and the `route`
   event says the router failed and the default was used, with no conversation content in the log.

---

### User Story 2 - One flow for every turn, visible node by node (Priority: P2)

As the OpsPilot operator, I want every chat turn to go through the same sequence of named steps
(build the context, route, run the chosen strategy, build the response) and to see in the trace
which step produced each event. Then I can follow a turn from start to end and tell, for any event,
where it came from.

**Why this priority**: Today the turn's steps are spread across the chat service and wrappers, and
trace events do not say where they came from. A single flow with named steps makes routing
possible and the trace readable, but it adds no new answer quality by itself.

**Independent Test**: Run turns through each route, with and without a summary being produced, and
check that every trace event names the step that produced it, that the steps appear in the order
context → router → strategy → response, and that the context sent to each strategy is the same
assembled context as today.

**Acceptance Scenarios**:

1. **Given** any chat turn, **When** the response is returned, **Then** every trace event has a
   `node` field: `context` for the `summarize` event, `router` for the `route` event, the strategy's
   node (`react`, `plan-and-execute` or `reflection`) for the strategy's events, and `response` for
   any event the response step adds.
2. **Given** any route, **When** the strategy runs, **Then** it receives the context assembled by the
   context builder of feature 014, with the same limits, order and cut report as today.
3. **Given** a turn that completes, **When** the response step runs, **Then** the turn is stored and
   learning is scheduled exactly as today; **Given** a turn that failed or timed out, **Then**
   nothing is stored, exactly as today.
4. **Given** the turn's metrics, **When** the response is returned, **Then** `llmCalls` counts every
   model call of the turn, the router's included, and the other metrics keep their meaning.

---

### User Story 3 - Force a strategy when needed, and see that it was forced (Priority: P3)

As the OpsPilot operator, I want to still name a strategy in a `/chat` request (for tests,
comparisons or a known case) and have it run as given, with the trace showing that the choice was
an override and not the router's. Then existing clients keep working and I can always tell a forced
choice from a routed one.

**Why this priority**: It protects existing clients and keeps runs reproducible, but the feature is
useful without it.

**Independent Test**: Send requests naming each strategy and check that the router makes no model
call, that the named strategy answers, and that the `route` event has `override: true`. Send an
unknown strategy and check that it is still rejected as today.

**Acceptance Scenarios**:

1. **Given** a request that names a strategy, **When** the turn runs, **Then** that strategy runs,
   the router makes no model call, and the `route` event shows that route with `override: true` and
   a reason saying the client chose it.
2. **Given** a request that names an unknown strategy, **When** it is received, **Then** it is
   rejected with the same error as today and nothing runs.
3. **Given** a request with `reflect: true`, **When** the turn runs, **Then** it behaves as today's
   reflection over the requested (or default) base strategy, and the `route` event records it as an
   override to `reflection`.
4. **Given** a request that names `react` or `plan-and-execute` with `reflect: false`, **When** the
   response is returned, **Then** the answer, storage and metrics are the same as before this
   feature, apart from the added `route` event, the `node` fields and the router's absence from
   `llmCalls`.

### Edge Cases

- **Router call times out or fails**: the turn falls back to `react` (FR-006); it does not fail.
- **Router returns a route with odd casing or spacing**: an exact match on the allowed routes is
  required; anything else is treated as an invalid decision and falls back.
- **Router returns an empty or very long reason**: the reason is required to be non-empty; a long one
  is kept in the trace as returned, shortened to a fixed maximum length.
- **The HTTP deadline fires during routing**: the turn is aborted as today; nothing is stored.
- **Request with `strategy: "reflection"` and `reflect: true`**: the same as either alone; reflection
  runs once, not twice.
- **Request with `strategy: "plan-and-execute"` and `reflect: true`**: reflection over
  Plan-and-Execute runs, as today; the `route` event records route `reflection`, override.
- **New conversation, no user, no memories**: the context step still runs (with empty sections) and
  emits no event of its own; the trace starts with the `route` event.
- **Arena, benchmark and MCP server**: they run strategies directly and never go through the
  production flow, so their output does not change.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Every `/chat` turn MUST run through one production flow made of these steps, in this
  order: `context` (load history, summarize when due, recall memories, build the context of
  feature 014), `router` (choose the route), one strategy step (`react`, `plan-and-execute` or
  `reflection`), and `response` (store the completed turn, schedule learning, assemble the result
  and metrics).
- **FR-002**: The three strategies MUST be steps of the flow, each running the existing strategy
  unchanged: `react` runs ReAct, `plan-and-execute` runs Plan-and-Execute, and `reflection` runs
  reflection over a base strategy (ReAct by default, or the requested one when `reflect: true` is
  combined with a named base strategy).
- **FR-003**: The router MUST ask the model for a structured decision with exactly two fields:
  `route` (one of `react`, `plan-and-execute`, `reflection`) and `reason` (a short, non-empty
  explanation). It MUST use the project's existing structured-output handling, with its fallback
  between output methods.
- **FR-004**: The router's instructions MUST contain a table that lists each route with the kind of
  request it suits, at least: `react` for direct lookups and single actions, `plan-and-execute` for
  requests with several dependent operational steps, `reflection` for answers whose claims must be
  checked against evidence before they are given.
- **FR-005**: The router MUST decide from the user's new message and MUST NOT receive the stored
  history, summary or memories, so routing stays small and its cost does not grow with the
  conversation.
- **FR-006**: When the router call fails, times out or returns an invalid decision, the turn MUST
  run `react`, and the `route` event MUST say that the router failed and the default was used. The
  log MUST carry no conversation content.
- **FR-007**: `strategy` in the `/chat` request MUST become optional, with no default. When it is
  given, it MUST be an override: the router MUST NOT call the model, the named route MUST run, and
  an unknown name MUST be rejected exactly as today. `strategy: "reflection"` MUST be accepted as a
  route. `reflect: true` MUST stay accepted and MUST be an override to `reflection` (FR-002).
- **FR-008**: Every turn MUST emit exactly one `route` event with the chosen `route`, the `reason`
  and an `override` flag (`true` when the client chose the route, `false` when the router did). It
  MUST come after the `summarize` event, when there is one, and before the strategy's events.
- **FR-009**: Every trace event of a `/chat` response MUST carry a `node` field naming the step that
  produced it (`context`, `router`, `react`, `plan-and-execute`, `reflection` or `response`). The
  existing fields of each event MUST keep their names and meaning.
- **FR-010**: The `/chat` response contract MUST validate the `route` event and the `node` field.
  The other response fields MUST keep their meaning: `llmCalls` MUST add the router's model calls
  (0 on an override); `promptTokens` and `contextBreakdown` MUST keep describing the strategy's
  first call, not the router's; `historyMessages`, `recalledMemories` and `contextTrim` MUST be
  unchanged.
- **FR-011**: The flow MUST keep today's guarantees: summarization and memory recall never fail a
  turn, only completed and non-aborted turns are stored, learning runs only after storage and never
  on a turn that forgot a memory, and the HTTP deadline aborts the turn at any step.
- **FR-012**: The arena, benchmark and MCP server MUST behave exactly as before: they keep calling
  strategies directly, and their output gets no `route` event and no `node` field.
- **FR-013**: Automated tests MUST show, with a fake model and no network: each of the three routes
  chosen by the router; the fallback to `react` on an invalid or failed decision; the override for
  each named strategy and for `reflect: true`, with no router model call; the order and fields of
  the `route` event; a `node` field on every trace event; the router's instructions containing the
  route table; and `llmCalls` including the router's calls.

### Key Entities

- **Production flow**: the fixed sequence of named steps every chat turn runs through.
- **Route decision**: the chosen route (`react`, `plan-and-execute` or `reflection`), the reason,
  and whether it was an override or the router's choice (or the fallback).
- **Route table**: the written criteria in the router's instructions that map kinds of request to
  routes.
- **Trace event node**: the name of the step that produced a trace event.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of `/chat` responses contain exactly one `route` event, and every trace event in
  them names the step that produced it.
- **SC-002**: In tests with scripted router decisions, the strategy that answers matches the routed
  choice in 100% of cases, for all three routes.
- **SC-003**: Requests that name a strategy make 0 router model calls, and their trace marks the
  choice as an override in 100% of cases.
- **SC-004**: A failing or invalid router decision never fails a turn: 100% of such turns are
  answered by the default strategy.
- **SC-005**: Existing clients that send `strategy` and `reflect` as today keep working with no
  request change, and the arena, benchmark and MCP server output is unchanged.
- **SC-006**: Routing adds at most one model call per turn (two only when the structured-output
  fallback is used), and none on an override.
- **SC-007**: The new tests run with zero network requests and zero real model calls, and never
  modify the developer's local database.

## Assumptions

- **"As 3 estratégias"** are read as ReAct, Plan-and-Execute and reflection, matching the strategies
  the project already has. Reflection is a strategy step that wraps a base strategy, ReAct by default.
- **`reflect` flag**: kept for compatibility and read as an override to the `reflection` route. When
  it is combined with a named base strategy, reflection wraps that base, as today.
- **Default when the router fails**: `react`, the current default strategy, so a router failure
  behaves like today's request with no strategy.
- **Router input**: only the new user message. Sending the history could improve some choices but
  would make every routing call grow with the conversation; it is out of scope.
- **Router model**: the same chat model and provider as the strategies; no separate configuration.
- **`promptTokens`** keeps describing the strategy's first call, so it stays aligned with
  `contextBreakdown` (feature 012). The router's prompt size is not reported separately.
- **The `response` step** adds no trace event of its own today; the `response` node value exists so
  any future event it adds can be attributed.
- **Out of scope**: routing for the arena, benchmark or MCP server; learning from past routing;
  routing to more than one strategy per turn; changes to the strategies themselves.
- **Implementation hints deferred to `/speckit-plan`**: the flow lives in
  `src/agents/production-graph.ts`, as given in the request, and the router uses structured output
  (`withStructuredOutput`).
