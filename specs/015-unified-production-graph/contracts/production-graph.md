# Contract: Unified Production Graph and `/chat` Routing

**Feature**: [../spec.md](../spec.md) | **Data model**: [../data-model.md](../data-model.md)

## 1. `POST /chat` request

| Field | Before | After |
| --- | --- | --- |
| `message` | required | unchanged |
| `strategy` | optional, default `"react"` | optional, **no default**. Accepted: `react`, `plan-and-execute`, `reflection` (when available). Present ⇒ override. Unknown or blank ⇒ `422 { error: "Unknown strategy", strategy }` |
| `reflect` | boolean, default `false` | unchanged; `true` ⇒ override to `reflection` (base = `strategy` when it names `react`/`plan-and-execute`, else `react`) |
| `conversationId`, `userId` | optional | unchanged |

Every request valid before this feature stays valid and runs the same strategy.

## 2. `POST /chat` response

Top-level keys unchanged: `conversationId`, `answer`, `trace`, `metrics`.

### `trace`

Every event gains `node`:

```jsonc
[
  { "type": "summarize", "node": "context", "coveredMessages": 8, "summarizedMessages": 8, "content": "…" }, // only when due
  { "type": "route", "node": "router", "route": "plan-and-execute", "reason": "Several dependent steps.", "override": false },
  { "type": "plan", "node": "plan-and-execute", "steps": ["…"] },
  { "type": "answer", "node": "plan-and-execute", "content": "…" }
]
```

- `node` ∈ `context | router | react | plan-and-execute | reflection | response`.
- `route` event: `route` ∈ the three routes, `reason` non-empty string (≤ 281 chars), `override`
  boolean. Exactly one per response.
- Existing event fields keep their names and meaning.
- Fallback reasons (fixed strings): `"Router failed; using the default route react."`,
  `"No router configured; using the default route react."`. Override reasons:
  `"Strategy requested by the client."`, `"Reflection requested by the client."`.

### `metrics`

Same fields. `llmCalls` now also includes the router's attempted calls (0 on an override).
`promptTokens`, `contextBreakdown`, `historyMessages`, `recalledMemories`, `contextTrim` unchanged.

The response schema in `src/http/server.ts` validates `node` on every event and the `route` event.

## 3. Module API

### `src/agents/strategy-router.ts` (new)

```ts
export const ROUTE_TABLE: ReadonlyArray<{ route: RouteName; useWhen: string; example: string }>;
export const ROUTER_FALLBACK_REASON: string;
export const NO_ROUTER_REASON: string;
export function routerInstructionsFor(routes: readonly RouteName[]): string; // pure, contains the table

export interface StrategyRouter {
  /** Never throws except when `signal` aborted; invalid/failed decisions fall back to react. */
  route(
    message: string,
    routes: readonly RouteName[],
    options?: { signal?: AbortSignal },
  ): Promise<{ route: RouteName; reason: string; llmCalls: number }>;
}
export function createStrategyRouter(options?: {
  modelFactory?: () => BaseChatModel;
  timeoutMs?: number; // default 15_000
}): StrategyRouter;
```

### `src/agents/production-graph.ts` (new)

```ts
export function availableRoutes(strategies: StrategyRegistry): RouteName[];
export function resolveOverride(
  request: { strategy?: string; reflect: boolean },
  routes: readonly RouteName[],
): RouteDecision | undefined; // throws UnknownStrategyError for unknown/blank names

/** The routing-relevant part of a chat request, defined here so agents never import services. */
export interface ProductionRequest { message: string; strategy?: string; reflect: boolean }

export interface ProductionGraphDependencies<TRequest extends ProductionRequest, TResult> {
  strategies: StrategyRegistry;
  router?: StrategyRouter;
  reflectionOptions?: ReflectionOptions;
  /** Injected by the chat service: history, summary, recall, buildContext (I/O lives there). */
  context(request: TRequest, signal?: AbortSignal): Promise<PreparedContext>;
  /** Injected by the chat service: abort check, storage, learning, result assembly. */
  response(input: ResponseInput<TRequest>, signal?: AbortSignal): Promise<TResult>;
}
export function runProductionTurn<TRequest extends ProductionRequest, TResult>(
  dependencies: ProductionGraphDependencies<TRequest, TResult>,
  request: TRequest,
  options?: { signal?: AbortSignal },
): Promise<TResult>;
```

- `PreparedContext`: `{ prompt: string; runContext?: ReasoningRunContext; events: ChatTraceEvent[];
  llmCalls: number }` plus an opaque `extra` the service passes through to `response` (the
  `BuiltContext`, recall counts).
- `ResponseInput`: `{ request, prepared, decision: RouteDecision, outcome: ReasoningResult,
  trace: ChatTraceEvent[], llmCalls: number }` — `trace` already ordered and tagged, `llmCalls`
  already summed (strategy + summarizer + router).

`UnknownStrategyError` moves to `production-graph.ts` (agents must not import from services) and is
re-exported from `src/services/chat.ts`, so `src/http/server.ts` keeps importing it from there and
mapping it to 422.

### `src/agents/structured-output.ts` (changed)

- `invokeStructuredOutput(model, schema, input, stage, options?: { signal?: AbortSignal })`.
- New stage `"Strategy router"`.
- Throws `StructuredOutputError extends Error` with `llmCalls: 1 | 2`; messages unchanged.

### `src/services/chat.ts` (changed)

- `ChatRequest.strategy?: string`.
- `ChatServiceDependencies.router?: StrategyRouter`.
- `ChatResult.trace: ChatTraceEvent[]`.
- `run()` validates the conversation id, then delegates to `runProductionTurn`, supplying the
  `context` and `response` node bodies.

### `src/index.ts` (changed)

Wires `router: createStrategyRouter()` into `createChatService`.

## 4. Unchanged surfaces

Arena (`src/arena.ts`), benchmark (`src/bench.ts`), MCP server (`src/mcp/server.ts`), every
strategy's `run()` contract and `ReasoningTraceEvent`.
