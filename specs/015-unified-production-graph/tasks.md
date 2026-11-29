---

description: "Task list for the unified production graph with strategy router"
---

# Tasks: Unified Production Graph with Strategy Router

**Input**: Design documents from `/specs/015-unified-production-graph/`

**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md),
[data-model.md](./data-model.md), [contracts/production-graph.md](./contracts/production-graph.md),
[quickstart.md](./quickstart.md)

**Tests**: Requested. FR-013 lists the required tests, and Constitution III requires tests for all
new logic. Use `node:test` via `tsx` with no network: `FakeListChatModel`, recording fake
strategies, `SqliteConversationStore(":memory:")`, and the fake summarizer and embedder.

**Organization**: The graph has to exist before any story can be seen, so Phase 2 builds it and
moves the chat service onto it with today's behavior kept. Each story phase then adds its own
behavior and tests on top.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: Which user story this task belongs to (US1, US2, US3)

## Path Conventions

Single project: `src/` at the repository root. Tests sit next to the code (`*.test.ts`).

---

## Phase 1: Setup

**Purpose**: Confirm a green baseline before the refactor.

- [x] T001 Run `npm run typecheck` and `npm run test` from the repository root and confirm both pass on the current `main` before any change, so later failures can be attributed to this feature (no file changes)

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Build the graph and run every `/chat` turn through it. The only observable changes
are the added `route` event and the `node` field. With no router configured, the router step
behaves like today's default (`react`).

**⚠️ CRITICAL**: No user story work can begin until this phase is complete.

- [x] T002 In `src/agents/types.ts`, add these types and leave `ReasoningTraceEvent` and `TraceEvent` unchanged:
  - `export type RouteName = "react" | "plan-and-execute" | "reflection"`.
  - `export type GraphNodeName = "context" | "router" | RouteName | "response"`.
  - `export interface RouteTraceEvent { type: "route"; route: RouteName; reason: string; override: boolean }`.
  - `export type ChatTraceEvent = (ReasoningTraceEvent | SummarizeTraceEvent | RouteTraceEvent) & { node: GraphNodeName }`.
  - `export interface RouteDecision { route: RouteName; reason: string; override: boolean; reflectionBase?: "react" | "plan-and-execute"; llmCalls: number }`, with doc comments taken from [data-model.md](./data-model.md).
- [x] T003 In `src/agents/structured-output.ts`:
  - Add `"Strategy router"` to `StructuredOutputStage`.
  - Add an optional 5th parameter `options?: { signal?: AbortSignal }` to `invokeStructuredOutput` and pass it to both `.invoke(input, { signal })` calls.
  - Add `export class StructuredOutputError extends Error { readonly llmCalls: 1 | 2 }`, keeping the current message text and `cause`. Throw it with `llmCalls: 1` when the function-calling call fails with a non-parse error, and with `llmCalls: 2` when both methods fail.
  - When `options.signal?.aborted` is true in either catch, rethrow the original error unchanged, so an abort is never wrapped and never retried in JSON mode.
- [x] T004 [P] Create `src/agents/structured-output.test.ts`. Using `FakeListChatModel` (or a minimal fake `BaseChatModel` whose `withStructuredOutput` returns scripted runnables), test that:
  - A first-call success reports `llmCalls: 1`.
  - A parse failure followed by a JSON-mode success reports `llmCalls: 2`.
  - A non-parse error throws a `StructuredOutputError` with `llmCalls === 1` and the existing "structured-output call failed" message.
  - A double failure throws a `StructuredOutputError` with `llmCalls === 2`.
  - An aborted signal rethrows the original error without a JSON-mode attempt.
- [x] T005 Create `src/agents/strategy-router.ts` with only the shared contract for now, with no model code yet:
  - `export interface StrategyRouter { route(message: string, routes: readonly RouteName[], options?: { signal?: AbortSignal }): Promise<{ route: RouteName; reason: string; llmCalls: number }> }`, with the doc comment "Never throws except when `signal` aborted; invalid/failed decisions fall back to react".
  - These exported constants, with exactly these strings:
    - `ROUTER_FALLBACK_REASON = "Router failed; using the default route react."`
    - `NO_ROUTER_REASON = "No router configured; using the default route react."`
    - `CLIENT_STRATEGY_REASON = "Strategy requested by the client."`
    - `CLIENT_REFLECTION_REASON = "Reflection requested by the client."`
  - `export const MAX_ROUTE_REASON_CHARS = 280`.
- [x] T006 Create `src/agents/production-graph.ts`, following [contracts/production-graph.md](./contracts/production-graph.md) §3 and research R1, R2 and R5–R10:
  - **Error**: move `UnknownStrategyError` here from `src/services/chat.ts`, with the same name, message and `strategy` field.
  - **Request type**: `export interface ProductionRequest { message: string; strategy?: string; reflect: boolean }`.
  - **`PreparedContext`**: `{ prompt: string; runContext?: ReasoningRunContext; events: ChatTraceEvent[]; llmCalls: number; extra: TExtra }`, generic over an opaque `TExtra` passed through to `response`.
  - **`ResponseInput<TRequest, TExtra>`**: `{ request; prepared; decision: RouteDecision; outcome: ReasoningResult; trace: ChatTraceEvent[]; llmCalls: number }`.
  - **`ProductionGraphDependencies`**: `{ strategies: StrategyRegistry; router?: StrategyRouter; reflectionOptions?: ReflectionOptions; context(request, signal?); response(input, signal?) }`.
  - **`availableRoutes(strategies)`**: returns the registered names among `react` and `plan-and-execute`, in that order, plus `reflection` when `react` is registered (R9).
  - **`resolveOverride(request, routes)`**: pure. It returns `undefined` when `strategy` is absent and `reflect` is false. Otherwise it returns a `RouteDecision` with `override: true` and `llmCalls: 0`, following the table in research R5:
    - absent + `reflect` → `reflection` with base `react` and `CLIENT_REFLECTION_REASON`.
    - `react`/`plan-and-execute` + `reflect: false` → that route with `CLIENT_STRATEGY_REASON`.
    - `react`/`plan-and-execute` + `reflect: true` → `reflection` with that base and `CLIENT_REFLECTION_REASON`.
    - `reflection` + any `reflect` → `reflection` with base `react` and `CLIENT_STRATEGY_REASON`.
    - Throws `UnknownStrategyError(strategy)` for blank or unknown names, and for any route not in `routes`. That includes a base strategy that isn't registered.
  - **`runProductionTurn(dependencies, request, { signal })`**:
    1. Call `resolveOverride` before anything runs.
    2. Build a `StateGraph` with channels `turn`, `prepared`, `decision`, `outcome`, `events` and `result` (never equal to a node name) and nodes `context`, `router`, `react`, `plan-and-execute`, `reflection` and `response`. Edges: `START→context→router`, a conditional edge on `decision.route`, each strategy node `→response→END`. Compile it per call (R2) and `invoke` it with `{ signal }`.
    3. **`context` node**: calls `dependencies.context(request, signal)`. Its `events` are expected to be already tagged `node: "context"`.
    4. **`router` node**: uses the override when there is one. Otherwise, with no `dependencies.router`, it decides `{ route: "react", reason: NO_ROUTER_REASON, override: false, llmCalls: 0 }`. Otherwise it calls `router.route(request.message, routes, { signal })` and copies the result with `override: false` and, for `reflection`, `reflectionBase: "react"`. Then it appends `{ type: "route", node: "router", route, reason, override }`.
    5. **Strategy nodes**: run `strategies.get(route)`, or for `reflection` `withReflection(strategies.get(reflectionBase), reflectionOptions)`, with `{ input: prepared.prompt, maxIterations: 10, responseStyle: "structured" }` and `prepared.runContext`. They append `outcome.trace.map((event) => ({ ...event, node: <route> }))`.
    6. **`response` node**: calls `dependencies.response({ ..., trace: events, llmCalls: outcome.metrics.llmCalls + prepared.llmCalls + decision.llmCalls }, signal)` and stores its return value in `result`.
    7. Return `result`.
  - Agents must not import from `src/services/`.
- [x] T007 Refactor `src/services/chat.ts` to delegate to the graph:
  - Change `ChatRequest.strategy` to `strategy?: string`.
  - Add `router?: StrategyRouter` to `ChatServiceDependencies`.
  - Change `ChatResult.trace` to `ChatTraceEvent[]`.
  - Re-export `UnknownStrategyError` from `../agents/production-graph.ts`, so `src/http/server.ts` imports keep working.
  - In `run()`, keep the conversation-exists check, then call `runProductionTurn`:
    - Pass a `context` body that moves today's head code unchanged (`buildHistory`, `safeRecall`, memory tools, `buildContext`). It returns `{ prompt: built.prompt, runContext, events: summarizeEvent ? [{ ...summarizeEvent, node: "context" }] : [], llmCalls: summarizerCalls, extra: { built } }`.
    - Pass a `response` body that moves today's tail unchanged: `options.signal?.throwIfAborted()`, create the conversation if new, `append`, the `forget_preference` check and `scheduleLearning`. It assembles the `ChatResult` with `trace: input.trace`, `metrics.llmCalls: input.llmCalls`, and `historyMessages`, `recalledMemories`, `promptTokens`, `contextBreakdown` and `contextTrim` computed exactly as today from `extra.built` and `outcome.metrics`.
  - Remove the now-unused `withReflection` import and the local `core` selection.
- [x] T008 Update `src/http/server.ts`:
  - `chatRequestSchema.strategy`: replace `z.string().trim().default("react")` with `z.string().trim().optional()`, so blank values still reach the service and are rejected with 422.
  - In `traceEventSchema`, add `node: z.enum(["context", "router", "react", "plan-and-execute", "reflection", "response"])` to every member.
  - Add the member `z.object({ type: z.literal("route"), node: <same enum>, route: z.enum(["react", "plan-and-execute", "reflection"]), reason: z.string().min(1).max(281), override: z.boolean() })`.
  - Update the comment on `llmCalls` to say that it includes router calls.
- [x] T009 Update the existing expectations in `src/services/chat.test.ts` and `src/http/server.test.ts` so that the suite passes with the graph. Change only what the trace now contains: a leading `route` event (`override: true` with `CLIENT_STRATEGY_REASON` or `CLIENT_REFLECTION_REASON` when the test sends `strategy`/`reflect`; `NO_ROUTER_REASON` with `override: false` when it sends neither), and a `node` on every event. In `server.test.ts`:
  - Rename "POST /chat defaults to react…" to "POST /chat without a router runs react…" and assert the `route` event with `NO_ROUTER_REASON`.
  - Rename "POST /chat reflects the default strategy when strategy is omitted" to assert a `route` event `{ route: "reflection", override: true, reason: CLIENT_REFLECTION_REASON }`.
  - Then run `npm run typecheck` and `npm run test`; both must be green.

**Checkpoint**: Every turn runs through the graph. Behavior matches today's apart from the `route`
event and the `node` field.

---

## Phase 3: User Story 1 - The assistant picks the right strategy for each request (Priority: P1) 🎯 MVP

**Goal**: With no `strategy`, a structured-output router returns `{ route, reason }`, using the
route table in its prompt, and the chosen strategy answers. A failure falls back to `react`.

**Independent Test**: With `FakeListChatModel` scripting the router to each route, send `/chat`
with no strategy. The chosen strategy answers, and the trace has `route` with that route, the
reason and `override: false`.

### Tests for User Story 1 ⚠️

> Write these first and check that they FAIL before T012.

- [x] T010 [P] [US1] Create `src/agents/strategy-router.test.ts`. Use `createStrategyRouter({ modelFactory })` with `FakeListChatModel` (or a recording fake chat model that captures the messages it receives) and test that:
  - `routerInstructionsFor(["react", "plan-and-execute", "reflection"])` contains a Markdown table header row and one row per route.
  - `routerInstructionsFor(["react", "reflection"])` omits `plan-and-execute`.
  - The model receives exactly two messages: the system instructions and one user message equal to the raw message. It never receives history, summary or memories (FR-005).
  - A scripted `{"route":"plan-and-execute","reason":"Several steps."}` returns that route and reason with `llmCalls: 1`.
  - A reason longer than 280 characters is cut to 280 with `…` appended. The rule from [data-model.md](./data-model.md): "Non-empty after trim; at most 280 characters (longer is cut, `…` appended)".
  - Each of these returns `{ route: "react", reason: ROUTER_FALLBACK_REASON }`, with `llmCalls` equal to the calls attempted: malformed output in both methods (2), a route outside the given `routes` (1), a blank reason (1), and a model that throws (1).
  - The router's own timeout (inject a small `timeoutMs` and a never-resolving fake) falls back.
  - A turn signal that is already aborted, or aborts mid-call, makes `route()` reject instead of falling back.
  - The fallback path logs one `console.error` line that does not contain the message text.
- [x] T011 [P] [US1] Create `src/agents/production-graph.test.ts` with routing tests. Use recording fake strategies registered as `react` and `plan-and-execute`, stub `context`/`response` bodies (the stub `response` returns its input), and a fake `StrategyRouter` that returns scripted decisions. Test that:
  - Routed to `react`, `plan-and-execute` or `reflection`, only the matching node runs and receives `prepared.prompt` byte for byte. `reflection` wraps `react`, with the critic scripted to approve through `FakeListChatModel` in `reflectionOptions.modelFactory`.
  - The router is called with `request.message` and `availableRoutes(strategies)`.
  - The `route` event has `override: false` and the router's reason.
  - With no `router`, the decision is `react` with `NO_ROUTER_REASON`.

### Implementation for User Story 1

- [x] T012 [US1] Implement routing in `src/agents/strategy-router.ts` (research R3, R4, R6):
  - **`ROUTE_TABLE`**: `ReadonlyArray<{ route: RouteName; useWhen: string; example: string }>` with these rows:
    - `react`: a direct lookup or a single action, e.g. "liste os alertas firing".
    - `plan-and-execute`: several dependent operational steps, e.g. "investigue o checkout e abra um incidente se houver alerta crítico".
    - `reflection`: claims that must be checked against tool evidence before being given, e.g. a diagnosis, root cause or status summary someone will act on.
  - **`routerInstructionsFor(routes)`**: pure. It returns an instruction paragraph ("choose exactly one route from the table, reply with route and a one-sentence reason") followed by a Markdown table `| Route | Use when | Example |` with only the given routes.
  - **`createStrategyRouter({ modelFactory = createModel, timeoutMs = 15_000 })`**:
    - Create the model lazily on the first `route()` call and reuse it.
    - Build the schema per call: `z.object({ route: z.enum(routes), reason: z.string().trim().min(1) })`.
    - Call `invokeStructuredOutput(model, schema, [{ role: "system", content: routerInstructionsFor(routes) }, { role: "user", content: message }], "Strategy router", { signal: AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)].filter(Boolean)) })`.
    - Re-validate the output with `schema.safeParse`, then cut a `reason` longer than `MAX_ROUTE_REASON_CHARS` to 280 characters plus `…`.
    - On any error: when `options.signal?.aborted`, rethrow. Otherwise run `console.error("Strategy routing failed.", error)` with no message text and return `{ route: "react", reason: ROUTER_FALLBACK_REASON, llmCalls }`. `llmCalls` is `error.llmCalls` for a `StructuredOutputError`, 1 for a failed re-validation, and 1 otherwise.
- [x] T013 [US1] Wire the router in `src/index.ts`: import `createStrategyRouter` and pass `router: createStrategyRouter()` to `createChatService`, with a comment that it uses the chat model settings and has its own 15 s timeout.
- [x] T014 [US1] In `src/services/chat.test.ts`, add a test with a router built by `createStrategyRouter({ modelFactory: () => new FakeListChatModel({ responses: [JSON.stringify({ route: "react", reason: "Single lookup." })] }) })` and no `strategy` in the request. Assert that:
  - The trace starts with `{ type: "route", node: "router", route: "react", reason: "Single lookup.", override: false }`.
  - `metrics.llmCalls` equals the strategy's calls + 1.
  - `promptTokens` and `contextBreakdown` match a run with `strategy: "react"`.
  - A router fake that throws still answers with `react` and `ROUTER_FALLBACK_REASON`.
- [x] T015 [US1] In `src/http/server.test.ts`, add "POST /chat routes a request with no strategy" with the router scripted to `plan-and-execute`. Assert that the `plan-and-execute` fake runs, the `route` event has `override: false`, and the response passes the schema.

**Checkpoint**: `/chat` without `strategy` is routed by the model, and the MVP is usable.

---

## Phase 4: User Story 2 - One flow for every turn, visible node by node (Priority: P2)

**Goal**: Every turn goes context → router → strategy → response, and every trace event names its
node.

**Independent Test**: Run each route, with and without a summary being produced. Every event has
the right `node`, the order is context → router → strategy, and the strategy's context equals
feature 014's.

### Tests for User Story 2 ⚠️

- [x] T016 [P] [US2] In `src/agents/production-graph.test.ts`, add flow tests:
  - A `context` stub returning a tagged `summarize` event gives the trace order `summarize(context)` → `route(router)` → strategy events (`node` = route), with exactly one `route` event.
  - Every event has a `node` in `GraphNodeName`.
  - `response` receives `llmCalls = outcome.metrics.llmCalls + prepared.llmCalls + decision.llmCalls`.
  - An error thrown by the strategy node propagates and `response` is never called.
  - A signal aborted while the router runs (a fake router that aborts the controller, then resolves) stops the graph before `response` runs.
- [x] T017 [P] [US2] In `src/services/chat.test.ts`, add tests:
  - A turn that crosses the summarization threshold (the fake summarizer, `RECENT_WINDOW` + 8 seeded messages) has the trace `summarize` (`node: "context"`), then `route` (`node: "router"`), then the strategy events (`node: "react"`).
  - Through the graph, a failing strategy and an aborted turn store nothing (re-assert the existing behavior with `lastMessages`).
  - A turn whose trace contains a `forget_preference` action does not schedule learning.
  - Each of `react`, `plan-and-execute` and reflection receives the same `buildContext` prompt as in feature 014.
- [x] T018 [P] [US2] In `src/http/server.test.ts`, add a schema test with a fake `chatService`. A trace event without `node`, with `node: "planner"`, or a `route` event with a blank `reason` makes `/chat` answer 500 `{ error: "Chat processing failed" }`. A valid trace with every node value passes.

### Implementation for User Story 2

- [x] T019 [US2] If T016–T018 expose gaps in the Phase 2 code, fix them in `src/agents/production-graph.ts` and `src/services/chat.ts`, then confirm every check in [data-model.md](./data-model.md) "Invariants" 1–5 is covered by a test.
- [x] T020 [P] [US2] Update `scripts/conversa-longa.sh`:
  - Read `route=$(echo "$response" | jq -r '[.trace[] | select(.type == "route")][0] | "\(.route)\(if .override then "*" else "" end)" // "n/a"')`.
  - Add `| route=%s` to the `printf` line.
  - Mention in the header comment that `*` marks an override.

**Checkpoint**: The flow and the trace are fully traceable node by node.

---

## Phase 5: User Story 3 - Force a strategy when needed, and see that it was forced (Priority: P3)

**Goal**: A `strategy` or `reflect` sent by the client is an override: there is no router call,
`override: true`, and today's behavior is kept.

**Independent Test**: Name each strategy. The router makes 0 calls, the named strategy answers,
and `override: true`. An unknown strategy is still 422.

### Tests for User Story 3 ⚠️

- [x] T021 [P] [US3] In `src/agents/production-graph.test.ts`, add `resolveOverride` table tests covering every row of research R5:
  - absent/`false` → `undefined`.
  - absent/`true` → `reflection` with base `react` and `CLIENT_REFLECTION_REASON`.
  - `react`/`false` and `plan-and-execute`/`false` → that route with `CLIENT_STRATEGY_REASON`.
  - `plan-and-execute`/`true` → `reflection` with base `plan-and-execute`.
  - `reflection`/`true` and `reflection`/`false` → `reflection` with base `react`.
  - `""`, `"missing"`, and `plan-and-execute` when only `react` is registered all throw `UnknownStrategyError`.
  - Every override has `llmCalls: 0`.
- [x] T022 [P] [US3] In `src/agents/production-graph.test.ts`, add override run tests with a recording fake router. Test that:
  - For each override, `router.route` is never called, the `route` event has `override: true`, and the router adds nothing to `llmCalls`.
  - `strategy: "reflection"` with `reflect: true` runs the critic exactly once per reflection round (the same `FakeListChatModel` call count as `reflect: true` alone).
  - `strategy: "plan-and-execute"` with `reflect: true` runs the `plan-and-execute` fake inside reflection.
  - An unknown strategy throws before the `context` stub is called.
- [x] T023 [P] [US3] In `src/http/server.test.ts`, extend the existing tests:
  - `strategy: "plan-and-execute"` still invokes that fake and returns `override: true`.
  - `strategy: "reflection"` returns 200 with route `reflection`.
  - `strategy: "missing"` with `reflect: true` still gives 422 `{ error: "Unknown strategy", strategy: "missing" }` with 0 invocations.
  - `strategy: "  "` still gives 422.

### Implementation for User Story 3

- [x] T024 [US3] If T021–T023 expose gaps, fix `resolveOverride` and the router node in `src/agents/production-graph.ts`. Make sure an override never builds the router's model: `createStrategyRouter` creates it lazily, so an override must never call `route()`.

**Checkpoint**: All three stories work, and existing clients are unaffected.

---

## Phase 6: Polish & Cross-Cutting Concerns

- [x] T025 [P] Update `.github/copilot-instructions.md`, in Portuguese like the rest of the file:
  - Replace the sentence that says the chat service calls `buildContext` and then the chosen strategy with a description of `src/agents/production-graph.ts`: nodes `context` → `router` → `react`/`plan-and-execute`/`reflection` → `response`. The `context` and `response` bodies are injected by `src/services/chat.ts`.
  - Describe `src/agents/strategy-router.ts`: structured output `{ route, reason }`, the route table in the prompt, only the new message as input, a 15 s timeout, and the fallback to `react` without failing the turn.
  - Describe `strategy` as optional (it is an override, `override: true`, with no router call) and `reflect: true` as an override to `reflection`.
  - Describe the `route` event (one per turn, after `summarize`) and the `node` field on every trace event, absent from the arena, bench and MCP.
  - Say that `llmCalls` includes the router.
- [x] T026 Verify the unchanged surfaces: `git diff --stat main -- src/arena.ts src/bench.ts src/mcp/ src/agents/react.ts src/agents/plan-and-execute.ts src/agents/reflection.ts src/agents/index.ts` must be empty (FR-012). Check with `grep` that nothing under `src/agents/` imports from `src/services/`.
- [x] T027 Run `npm run typecheck` and `npm run test` from the repository root; both must pass (Constitution III).
- [ ] T028 Optional, requires OpenRouter credentials: run the manual scenarios in [quickstart.md](./quickstart.md) §2 (a routed request, a multi-step request, an override, and `scripts/conversa-longa.sh`) and note the observed routes in the commit or PR description.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (T001)**: none.
- **Foundational (T002–T009)**: run in this order: T002 → T003 → (T004 ∥ T005) → T006 → T007 → T008 → T009. This phase blocks every story.
- **US1 (T010–T015)**: depends on Phase 2. T010 and T011 come before T012, then T013, T014 and T015.
- **US2 (T016–T020)**: depends on Phase 2 and is independent of US1. Its tests use fake routers.
- **US3 (T021–T024)**: depends on Phase 2 and is independent of US1 and US2.
- **Polish (T025–T028)**: after the stories you plan to ship.

### User Story Dependencies

- **US1 (P1)**: only Phase 2.
- **US2 (P2)**: only Phase 2. T017 reuses the fake summarizer from feature 013.
- **US3 (P3)**: only Phase 2.

### Within Each User Story

Tests first and failing, then implementation, then the checkpoint run of `npm run test`.

### Parallel Opportunities

- T004 and T005 (different files) after T003.
- T010 and T011 (different new test files).
- T016, T017 and T018 (three different test files), plus T020 (the script).
- T021, T022 and T023: T021 and T022 share `production-graph.test.ts`, so either run them in
  sequence or put them in separate `describe` blocks added in one edit. T023 is a different file.
- Once Phase 2 is done, US1, US2 and US3 can proceed in parallel. They touch the same test files,
  so coordinate edits to `production-graph.test.ts`, `chat.test.ts` and `server.test.ts`.

---

## Parallel Example: User Story 1

```bash
Task: "T010 Create src/agents/strategy-router.test.ts (table, message-only input, fallbacks, abort)"
Task: "T011 Create src/agents/production-graph.test.ts routing tests with a fake StrategyRouter"
```

## Parallel Example: User Story 2

```bash
Task: "T016 Flow/order/node tests in src/agents/production-graph.test.ts"
Task: "T017 Summarize-order and guarantee tests in src/services/chat.test.ts"
Task: "T018 Response-schema tests in src/http/server.test.ts"
Task: "T020 Print route in scripts/conversa-longa.sh"
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. T001 baseline.
2. Phase 2 (T002–T009): every turn runs through the graph, and the suite is green.
3. Phase 3 (T010–T015): the model router is live.
4. **Stop and validate**: run `npm run test` and the first two curls in quickstart §2.

### Incremental Delivery

1. Foundation → one commit (the graph, with behavior kept).
2. US1 → commit (routing).
3. US2 → commit (flow tests and the script).
4. US3 → commit (override tests).
5. Polish → commit (agent guidance).

Each commit keeps `npm run test` and `npm run typecheck` green (Constitution V: focused,
reversible changes).

---

## Notes

- [P] tasks touch different files and have no dependency on incomplete tasks.
- Never import `src/agents/fake-summarizer.ts` or other fakes from production code.
- No log line may contain the user's message, the summary or the router's reason source text.
- Don't change `ReasoningTraceEvent` or any strategy's `run()` contract (FR-012).
