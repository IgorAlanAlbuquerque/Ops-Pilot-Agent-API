---

description: "Task list for model resilience with reserve fallback"
---

# Tasks: Model Resilience with Reserve Fallback

**Input**: Design documents from `/specs/016-model-resilience-fallback/`

**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md),
[data-model.md](./data-model.md), [contracts/model-resilience.md](./contracts/model-resilience.md),
[quickstart.md](./quickstart.md)

**Tests**: Required. Constitution III requires tests for all new logic.

- Use `node:test` via `tsx`, with **no network**.
- Model tests use `createModel({ env, fetch })`: a scripted fake `fetch` and an explicit `env`.
  `npm run test` loads `.env`, so tests must never depend on `process.env` model settings.
- Graph tests use recording fake strategies. HTTP tests use a fake chat service.

**Organization**:

- Phase 2 adds the one type that two stories share (`ModelUnavailableError`).
- US1 makes the factory resilient. US2 makes the failover visible (log, trace, metric). US3 maps
  exhaustion to 503.
- US2 and US3 both edit `src/services/chat.ts` and `src/http/server.ts`, so run them one after the
  other, not in parallel.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: Which user story this task belongs to (US1, US2, US3)

## Path Conventions

Single project: `src/` at the repository root. Tests sit next to the code (`*.test.ts`).

---

## Phase 1: Setup

**Purpose**: Confirm a green baseline.

- [X] T001 Run `npm run typecheck` and `npm run test` from the repository root and confirm both pass before any change, so later failures can be attributed to this feature (no file changes)

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: The domain error that US1 throws and US3 maps to 503, and the reason type that US1 and
US2 share.

**⚠️ CRITICAL**: No user story work can begin until this phase is complete.

- [X] T002 In `src/agents/model.ts`, add:
  - `export class ModelUnavailableError extends Error`:
    - field `readonly models: readonly string[]`, the configured ids tried, in order;
    - constructor `(models: readonly string[], options?: { cause?: unknown })`;
    - fixed message `"No reasoning model is available."`, with no provider text;
    - `this.name = "ModelUnavailableError"`;
    - pass `cause` to `super(message, options)`.
  - `export type FallbackReason = "timeout" | "rate_limit" | "server_error" | "request_rejected" | "network"`.

  Leave `createModel` unchanged in this task.

**Checkpoint**: `npm run typecheck` passes. Behavior is unchanged.

---

## Phase 3: User Story 1 - Keep answering when the primary model fails (Priority: P1) 🎯 MVP

**Goal**: Every model call made through `createModel()`:

- retries the primary up to 3 times for transient errors only;
- then fails over once to `OPENROUTER_MODEL_FALLBACK`;
- throws `ModelUnavailableError` when every model failed, unless the call was aborted.

No consumer changes.

**Independent Test**: In `src/agents/model.test.ts`, use a fake `fetch` that fails every primary
request and answers for the reserve. A plain `invoke`, a `bindTools` call and both
`withStructuredOutput` methods should each return the reserve's answer.

### Implementation for User Story 1

- [X] T003 [US1] In `src/agents/model.ts`, add the pure `export function readModelConfig(env: Record<string, string | undefined>): { apiKey: string; primary: string; reserve?: string }`, with these rules from [data-model.md](./data-model.md):
  - trim every value;
  - a missing or blank `OPENROUTER_API_KEY` throws `"OPENROUTER_API_KEY is required to create the reasoning model."`, exactly as today;
  - a missing or blank `OPENROUTER_MODEL` throws `"OPENROUTER_MODEL is required to create the reasoning model."`, exactly as today;
  - `reserve` is `OPENROUTER_MODEL_FALLBACK` trimmed. It is `undefined` when the value is "missing, blank, or equal to `primary`". Invariant: `reserve !== primary`.
- [X] T004 [US1] In `src/agents/model.ts`, add the pure `export function isTransientModelError(error: unknown): boolean` (R3). Apply these rules in order:
  1. `error.name === "AbortError"` → `false`;
  2. `getRetryable(error)` from `@langchain/core/errors`, when it returns a boolean → that value;
  3. read a numeric `status`, `statusCode` or `response.status`: 408, 429 or ≥ 500 → `true`; any other 4xx → `false`;
  4. no status → `true`.

  Also add a small private helper `statusOf(error): number | undefined`, which T013 reuses.
- [X] T005 [US1] In `src/agents/model.ts`, add `export class ResilientChatOpenAI extends ChatOpenAI` (R1, R2).
  - **Constructor**: `(fields: ChatOpenAIFields, resilience?: { primaryId: string; reserve?: { id: string; model: ResilientChatOpenAI }; stopAfterAttempt: number })`. Store `resilience` in a private field.
  - **`override async _generate(messages, options, runManager)`**:
    - With no `resilience`, return `super._generate(messages, options, runManager)`. This makes the reserve instance a plain pass-through.
    - With `resilience`:
      - Build `primaryAttempt = RunnableLambda.from(() => super._generate(messages, options, runManager)).withRetry({ stopAfterAttempt, onFailedAttempt })`.
      - `onFailedAttempt(error)` rethrows `error` when `options.signal?.aborted` is true or `!isTransientModelError(error)`. Rethrowing ends the retries.
      - When `reserve` is set, `call = primaryAttempt.withFallbacks([RunnableLambda.from(() => reserve.model._generate(messages, options, runManager))])`. Otherwise `call = primaryAttempt`.
      - `return await call.invoke(messages, { signal: options.signal, callbacks: runManager?.getChild() })`.
      - In the `catch`: if `options.signal?.aborted`, rethrow the error unchanged. Otherwise throw `new ModelUnavailableError(reserve ? [primaryId, reserve.id] : [primaryId], { cause: error })`.
  - Do **not** override `bindTools`, `withStructuredOutput` or `invocationParams`. They must stay inherited, so parsing happens above `_generate` and a parse failure never fails over.
  - Add a doc comment that cites R1, and say that the protected `_generate` of the reserve is reachable because the reserve has the same class.
- [X] T006 [US1] In `src/agents/model.ts`, rewrite `createModel` as `export function createModel(options: { env?: Record<string, string | undefined>; fetch?: typeof fetch; stopAfterAttempt?: number } = {}): ResilientChatOpenAI`:
  - read `readModelConfig(options.env ?? process.env)`;
  - shared fields for both models: `{ apiKey, temperature: 0, maxRetries: 0, disableStreaming: true, configuration: { baseURL: "https://openrouter.ai/api/v1", ...(options.fetch ? { fetch: options.fetch } : {}) } }`;
  - when `reserve` exists, build the reserve as `new ResilientChatOpenAI({ ...shared, model: reserve })` with **no** resilience;
  - return `new ResilientChatOpenAI({ ...shared, model: primary }, { primaryId: primary, reserve: reserve ? { id: reserve, model: reserveModel } : undefined, stopAfterAttempt: options.stopAfterAttempt ?? 2 })`.

  `createModel()` with no arguments must still satisfy every `modelFactory?: () => BaseChatModel` default. Do not edit any consumer.
- [X] T007 [US1] Create `src/agents/model.test.ts`. Add pure tests:
  - **`readModelConfig`**:
    - both required errors keep their exact messages;
    - values are trimmed;
    - a missing, blank (`"  "`) or same-as-primary reserve gives `reserve === undefined`;
    - a distinct reserve is kept.
  - **`isTransientModelError`**:
    - `AbortError` → `false`;
    - `stampRetryable(err, false)` → `false` even with status 500;
    - `stampRetryable(err, true)` → `true` even with status 400;
    - status 408, 429, 500 and 503 → `true`;
    - status 400, 401, 402 and 404 → `false`;
    - a plain `Error` with no status → `true`.
- [X] T008 [US1] In `src/agents/model.test.ts`, add a local helper `scriptedFetch(script)`:
  - it returns `{ fetch, requests }`;
  - `requests` records the parsed JSON body (including `model`) of each request;
  - each request is answered from a per-model queue of responses: `200` with an OpenAI chat-completion body (`choices[0].message`, `usage`), or an error status with an OpenAI-style error JSON body.

  Using `createModel({ env: { OPENROUTER_API_KEY: "test", OPENROUTER_MODEL: "primary/x", OPENROUTER_MODEL_FALLBACK: "reserve/y" }, fetch })`, test:
  - **(a)** primary 200 → one request, to `primary/x`, and the answer text is returned (FR-004, SC-002);
  - **(b)** primary 500 then 200 → two requests, both to `primary/x`, with no reserve request (SC-006). This is the only test that waits for a real backoff of about 1–2 s;
  - **(c)** primary 401 → exactly one primary request, then the reserve, which answers (non-transient edge case);
  - **(d)** primary 404, reserve 200 → the reserve's answer (FR-003);
  - **(e)** primary 404, reserve 404 → rejects with `ModelUnavailableError`, `models` deep-equals `["primary/x", "reserve/y"]`, and `cause` is set (FR-009);
  - **(f)** no `OPENROUTER_MODEL_FALLBACK` and primary 404 → `ModelUnavailableError` with `models: ["primary/x"]` and no other request (FR-011);
  - **(g)** an already-aborted `AbortSignal` passed to `invoke` → rejects with the abort error itself, **not** `ModelUnavailableError`, and the reserve gets no request (FR-010);
  - **(h)** `bindTools([tool])` with a primary 404 and a reserve reply that holds a `tool_calls` entry → the returned `AIMessage.tool_calls[0].name` matches, and the reserve request body holds `tools` (FR-005);
  - **(i)** `withStructuredOutput(schema, { method: "functionCalling" })` and `{ method: "jsonMode" }` both parse the reserve's reply after a primary 404;
  - **(j)** primary 200 with JSON that does not match the schema under `jsonMode` → rejects with a parse error, the reserve gets **no** request, and the error is not `ModelUnavailableError`.

  Use `stopAfterAttempt` 2 (the default, from the user's example) in (b), and keep every other case free of transient errors so none waits.
- [X] T009 [US1] Run `npm run typecheck` and `npm run test`. The existing strategy, router, summarizer and reflector suites must pass unchanged, because they inject fake models.

**Checkpoint**: US1 is complete. The service now retries and fails over on every model call. It
is not yet visible in the trace, and exhaustion still answers 500.

---

## Phase 4: User Story 2 - See when a failover happened and which model answered (Priority: P2)

**Goal**:

- Each takeover becomes a `fallback` trace event, tagged with `node`, at the start of its node's
  segment.
- `metrics.modelUsed` names the model that served the strategy step's last call.
- A stderr line is written for each failover.

**Independent Test**:

- A graph test with fake strategies that write into the current `ModelCallLog` shows the
  `fallback` events in the right segments and the right `modelUsed`.
- With real models (quickstart B), `/chat` returns them.

### Implementation for User Story 2

- [X] T010 [P] [US2] Create `src/agents/model-call-log.ts` (R6, data model "ModelCallLog"):
  - `export interface FallbackRecord { from: string; to: string; reason: FallbackReason; attempts: number; succeeded: boolean }`. Import `FallbackReason` with `import type` from `./model.ts`.
  - `export class ModelCallLog`:
    - private arrays, exposed through the getters `fallbacks` and `served` as readonly arrays;
    - `recordFallback(record)` and `recordServed(modelId)` append to them, and do nothing once `close()` has been called;
    - `close()` sets a closed flag.
  - A module-level `AsyncLocalStorage<ModelCallLog>` from `node:async_hooks`.
  - `export function runWithModelCallLog<T>(log: ModelCallLog, fn: () => Promise<T>): Promise<T>`, which wraps `storage.run(log, fn)`.
  - `export function currentModelCallLog(): ModelCallLog | undefined`.

  The module does no I/O.
- [X] T011 [US2] Create `src/agents/model-call-log.test.ts`. Test that:
  - `currentModelCallLog()` is `undefined` outside `runWithModelCallLog`;
  - inside it, the log is returned, including after `await`s and inside a nested `Promise.all`;
  - two concurrent `runWithModelCallLog` calls each see their own log;
  - writes after `close()` are ignored, and both getters keep insertion order.
- [X] T012 [US2] In `src/agents/model.ts`, add the pure `export function fallbackReasonOf(error: unknown): FallbackReason`, with the mapping from [data-model.md](./data-model.md):
  - `timeout`: "`name === "TimeoutError"`, or status 408";
  - `rate_limit`: "status 429, or a rate-limit or quota error name set by LangChain (`RateLimit…Error`, `InsufficientQuotaError`)";
  - `server_error`: "status ≥ 500";
  - `request_rejected`: "any other 4xx";
  - `network`: "none of the above".

  Reuse `statusOf` from T004.
- [X] T013 [US2] In `ResilientChatOpenAI._generate` in `src/agents/model.ts`, add the recording:
  - Count primary attempts with a closure counter that the primary lambda increments, and keep the primary's last error in a closure variable, set in `onFailedAttempt`.
  - The reserve lambda calls the reserve inside `try`/`finally`. In the `finally` block it calls `currentModelCallLog()?.recordFallback({ from: primaryId, to: reserve.id, reason: fallbackReasonOf(lastPrimaryError), attempts, succeeded })` and writes `console.error(\`Model fallback: ${primaryId} → ${reserve.id} (${reason}).\`)`.
    - `succeeded` is `true` only when the reserve returned.
    - The stderr line goes to stderr only and never contains provider text, the prompt or the answer (FR-012).
  - After a successful `call.invoke`, call `currentModelCallLog()?.recordServed(servedId)`. `servedId` is `reserve.id` when the reserve lambda returned, and `primaryId` otherwise.
  - Nothing is recorded when the call is aborted before the reserve starts.
- [X] T014 [US2] In `src/agents/model.test.ts`:
  - Add `fallbackReasonOf` table tests: TimeoutError, 408, 429, `InsufficientQuotaError` name, 500, 503, 400, 401, 404, and a plain error → `network`.
  - Wrap the T008 scenarios (a), (c), (d), (e) and (g) in `runWithModelCallLog(new ModelCallLog(), …)` and assert:
    - (a): `fallbacks` is empty and `served` is `["primary/x"]` (FR-007);
    - (c): one record `{ from: "primary/x", to: "reserve/y", reason: "request_rejected", attempts: 1, succeeded: true }` and `served` is `["reserve/y"]` (FR-006);
    - (d): `reason: "request_rejected"`, `succeeded: true`;
    - (e): one record with `succeeded: false` and an empty `served`;
    - (g): no records.
  - Assert that no call outside a log throws.
- [X] T015 [P] [US2] In `src/agents/types.ts`:
  - add `export interface FallbackTraceEvent { type: "fallback"; from: string; to: string; reason: FallbackReason; attempts: number; succeeded: boolean }`, with a doc comment: "Chat-level event (feature 016): the reserve model took over one model call. Strategies never emit it, so it stays out of `ReasoningTraceEvent`";
  - import `FallbackReason` with `import type` from `./model.ts`;
  - add `FallbackTraceEvent` to the `ChatTraceEvent` union.

  `ReasoningTraceEvent` and `ReasoningMetrics` stay unchanged.
- [X] T016 [US2] In `src/agents/production-graph.ts`:
  - **Per-turn log**: in `runProductionTurn`, create `const log = new ModelCallLog()`. Run `graph.invoke(...)` inside `runWithModelCallLog(log, () => graph.invoke(...))`, and call `log.close()` in a `finally` block.
  - **Helper**: add a local `fallbackEventsSince(start: number, node: GraphNodeName): ChatTraceEvent[]`. It maps `log.fallbacks.slice(start)` to `{ type: "fallback", node, ...record }`.
  - **Segments**: in `contextNode`, `routerNode` and `strategyNode`, note `const start = log.fallbacks.length` first. Then build that node's segment with the fallback events **first**:
    - `context`: `events: [...fallbackEventsSince(start, "context"), ...prepared.events]`;
    - `router`: `[...state.events, ...fallbackEventsSince(start, "router"), routeEvent]`;
    - strategy: `[...state.events, ...fallbackEventsSince(start, decision.route), ...tagged]`.
  - **`modelUsed`**: in `strategyNode`, also note `const servedStart = log.served.length`. Afterwards, compute `modelUsed = log.served.length > servedStart ? log.served[log.served.length - 1] : null`. Store it in a new state annotation `modelUsed: string | null`.
  - **`ResponseInput`**: add `modelUsed: string | null`, with a doc comment saying it is "the configured id of the model that served the strategy step's last successful call (feature 016)". Pass it from `responseNode`.
  - The `response` node adds no events.
- [X] T017 [US2] In `src/agents/production-graph.test.ts`, use fake strategies, a fake router and a stub `context` body that call `currentModelCallLog()?.recordFallback(...)` and `recordServed(...)` directly. Assert that:
  - a fallback recorded in `context` comes before the `summarize` event, with `node: "context"`;
  - one recorded in the router comes right before `route`, with `node: "router"`;
  - one recorded in the strategy comes right after `route` and before the strategy's events, with `node` equal to the route;
  - with no records, the trace equals today's (FR-007);
  - `ResponseInput.modelUsed` is the strategy's last `recordServed` id, ignores ids recorded by context or router, and is `null` when the strategy recorded none;
  - after `runProductionTurn` resolves, a late write such as a background `setTimeout` calling `recordFallback` does not throw and does not change the returned trace.
- [X] T018 [US2] In `src/services/chat.ts`:
  - add `modelUsed: string | null` to `ChatResult["metrics"]`, with a doc comment that cites feature 016;
  - in `buildResponse`, set `modelUsed: input.modelUsed` in `metrics`.

  The `trace` passes through unchanged (it already carries the `fallback` events). Update the `ChatResult.trace` doc comment to mention `fallback` events at the start of each node's segment.
- [X] T019 [US2] In `src/services/chat.test.ts`, make a fake strategy record `recordServed("reserve/y")` and a `recordFallback` record. Assert that the `ChatResult` has `metrics.modelUsed === "reserve/y"` and a `fallback` event with `node` equal to the route. In an existing default test, assert `metrics.modelUsed` is `null`, because fake models record nothing.
- [X] T020 [US2] In `src/http/server.ts`:
  - add this member to `traceEventSchema`, with a comment that cites feature 016: `z.object({ type: z.literal("fallback"), node: nodeSchema, from: z.string().min(1), to: z.string().min(1), reason: z.enum(["timeout", "rate_limit", "server_error", "request_rejected", "network"]), attempts: z.number().int().min(1).max(3), succeeded: z.boolean() })`;
  - add `modelUsed: z.string().min(1).nullable()` to `chatResultSchema.metrics`.
- [X] T021 [US2] In `src/http/server.test.ts`, check the response schema:
  - a fake chat service returning a `fallback` event and `modelUsed: "reserve/y"` → 200 with both fields passed through;
  - `modelUsed: null` → 200;
  - a `fallback` event with `attempts: 0` or an unknown `reason` → 500. This shows the schema guards the contract;
  - update the existing fake `ChatResult` fixtures to include `modelUsed`.

**Checkpoint**: US1 and US2 work. Failovers are visible per node, and `modelUsed` is reported.

---

## Phase 5: User Story 3 - Get a clear "service unavailable" when no model can answer (Priority: P3)

**Goal**: When the strategy step's model is exhausted, `/chat` answers
`503 { "error": "Model unavailable" }`. Timeouts and request errors keep their responses, and 504
wins over 503.

**Independent Test**: In `src/http/server.test.ts`, a fake chat service that throws
`StructuredOutputError` with `cause: new ModelUnavailableError([...])` gets a 503.

### Implementation for User Story 3

- [X] T022 [US3] In `src/services/chat.ts`, re-export `ModelUnavailableError` from `../agents/model.ts`, next to the `UnknownStrategyError` re-export. Add a comment saying the HTTP edge maps it to 503 and never imports from `src/agents/`.
- [X] T023 [US3] In `src/http/server.ts`:
  - Add the pure `export function findModelUnavailable(error: unknown): ModelUnavailableError | undefined`. It does a depth-first walk over `error`, its `cause`, and the `errors` of an `AggregateError`. It stops at depth 8 and keeps a `Set` of visited objects, so it is cycle-safe.
  - In `errorHandler`, after the `RequestTimeoutError` → 504 branch and before the 500 fallback, add:
    - `const unavailable = findModelUnavailable(error)`;
    - when it is set: `console.error("Chat request failed: no model available.", { models: unavailable.models, error: error instanceof Error ? error.name : typeof error })`, then `response.status(503).json({ error: "Model unavailable" })`, then `return`.
    - The log and the body never contain provider messages, the prompt or the answer (FR-012).
  - Import `ModelUnavailableError` through `../services/chat.ts`.
- [X] T024 [US3] In `src/http/server.test.ts`, add tests:
  - a fake service throwing `new ModelUnavailableError(["primary/x", "reserve/y"])` → 503, and the body deep-equals `{ error: "Model unavailable" }` with no model ids (FR-009, FR-012);
  - the same error wrapped as `new StructuredOutputError("…", 1, { cause })` → 503;
  - wrapped inside an `AggregateError` in a `cause` → 503;
  - a service that never settles until after the deadline and then rejects with `ModelUnavailableError`, with a small `timeoutMs` → 504 (FR-010);
  - `UnknownStrategyError` → 422, `ConversationNotFoundError` → 404, and a plain `Error` → 500, all unchanged;
  - a pure test that `findModelUnavailable` handles a self-referencing `cause` without looping.
- [X] T025 [US3] Run `npm run typecheck` and `npm run test` and confirm both pass.

**Checkpoint**: All three stories work. Exhaustion answers 503, and everything else is unchanged.

---

## Phase 6: Polish & Cross-Cutting Concerns

- [X] T026 [P] In `.github/copilot-instructions.md`, add one bullet in the `## Stack` section after the `strategy`/`route` bullet, in Portuguese like the rest of the file. It must describe:
  - **The model factory**: `createModel()` in `src/agents/model.ts` returns a `ResilientChatOpenAI` that retries the primary (`withRetry`, 2 attempts by default, transient errors only, `maxRetries: 0` on `ChatOpenAI`) and fails over once to `OPENROUTER_MODEL_FALLBACK` (`withFallbacks`). The setting is optional; blank or equal to `OPENROUTER_MODEL` means no reserve. Retry and failover sit under `bindTools`/`withStructuredOutput`, so a parse error never fails over, and an abort never retries or fails over.
  - **The per-turn `ModelCallLog`**: it uses `AsyncLocalStorage`.
  - **The chat-level `fallback` event**: fields `from`, `to`, `reason`, `attempts`, `succeeded`. It is placed at the start of its node's segment and kept out of `ReasoningTraceEvent`.
  - **`metrics.modelUsed`**.
  - **The 503**: `{ "error": "Model unavailable" }`, when `ModelUnavailableError` is anywhere in the `cause` chain. 504 wins.
  - **Exhaustion that never fails the turn**: the summarizer and the router absorb it as before.
  - **The stderr line `Model fallback: …`**: it never contains conversation content.
- [X] T027 Review `src/agents/model.ts`, `src/agents/model-call-log.ts`, `src/agents/production-graph.ts`, `src/services/chat.ts` and `src/http/server.ts` for leftover debug output, and for any log line that could include provider text, prompt or answer (FR-012). Remove whatever you find.
- [X] T028 Run `npm run typecheck` and `npm run test` one last time and confirm both are green (Constitution III).
- [ ] T029 Run the manual scenarios A–E from [quickstart.md](./quickstart.md) §2 against real OpenRouter, with model ids set inline in the shell and `.env` never read by the agent (Principle IV). Record the results in the PR description. This needs the operator's key, so the operator runs it.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (T001)**: no dependencies.
- **Foundational (T002)**: depends on T001. It blocks every story.
- **US1 (T003–T009)**: depends on T002.
- **US2 (T010–T021)**: depends on US1. T013 changes the `_generate` built in T005, and T014 reuses
  the `scriptedFetch` helper from T008.
- **US3 (T022–T025)**: depends only on T002 for its tests. They use a fake service that throws
  `ModelUnavailableError`. In practice, run it after US2, because both edit `src/services/chat.ts`
  and `src/http/server.ts`.
- **Polish (T026–T029)**: after all stories.

### Within Each Story

- **US1**: T003 → T004 → T005 → T006 → T007 → T008 → T009. All are in `src/agents/model.ts` or
  `model.test.ts`, so they run in sequence.
- **US2**:
  - T010 [P] and T015 [P] can start together, because they are in different files.
  - T011 after T010.
  - T012 → T013 → T014, in `model.ts` and `model.test.ts`, after T010.
  - T016 after T010 and T015. T017 after T016.
  - T018 after T016. T019 after T018.
  - T020 after T015. T021 after T020.
- **US3**: T022 → T023 → T024 → T025.

### Parallel Opportunities

- T010 (`model-call-log.ts`) and T015 (`types.ts`).
- Once T016 is done: T017 (graph test), T018 → T019 (chat), and T020 → T021 (HTTP) touch different
  files and can run side by side.
- T026 (docs) can be written while T027 runs.

---

## Parallel Example: User Story 2

```bash
# Start together (different files, no shared dependency):
Task: "T010 Create src/agents/model-call-log.ts (ModelCallLog, runWithModelCallLog, currentModelCallLog)"
Task: "T015 Add FallbackTraceEvent to the ChatTraceEvent union in src/agents/types.ts"

# After T016 (production graph) is done:
Task: "T017 Graph tests for fallback placement and modelUsed in src/agents/production-graph.test.ts"
Task: "T018 metrics.modelUsed in src/services/chat.ts"
Task: "T020 fallback event and modelUsed in the response schema in src/http/server.ts"
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. T001–T002.
2. T003–T009: the resilient factory.
3. **Stop and validate**: run quickstart §2 scenario B. The turn succeeds on the reserve. Without
   US2 the trace shows no `fallback` events yet, and without US3 exhaustion still answers 500.

### Incremental Delivery

1. **US1**: operators keep getting answers when the primary fails. This is the core value.
2. **US2**: failovers and the serving model become visible in the trace and metrics.
3. **US3**: total exhaustion answers an honest 503.
4. Each step is a focused commit that can be reverted on its own (Constitution V).

---

## Notes

- Keep `ReasoningTraceEvent`, `ReasoningMetrics`, `invokeStructuredOutput`, `FirstCallUsageRecorder`
  and every strategy file unchanged. If a task seems to need a change there, stop and recheck R1/R6.
- Never read `.env`. Tests pass `env` explicitly, and the manual scenarios set model ids inline.
- Only T008(b) may wait for a real retry backoff. Keep the other model tests free of transient
  errors.
