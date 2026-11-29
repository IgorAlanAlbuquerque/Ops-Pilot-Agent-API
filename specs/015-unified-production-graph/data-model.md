# Data Model: Unified Production Graph with Strategy Router

**Feature**: [spec.md](./spec.md) | **Research**: [research.md](./research.md)

Nothing new is persisted. All entities below are in-memory, per turn.

## RouteName

`"react" | "plan-and-execute" | "reflection"` — the three strategy nodes of the graph (R9: only the
available ones are offered to the router).

## GraphNodeName

`"context" | "router" | RouteName | "response"` — the value of the `node` field on every `/chat`
trace event.

## RouteDecision

| Field | Type | Rules |
| --- | --- | --- |
| `route` | `RouteName` | One of the available routes |
| `reason` | `string` | Non-empty after trim; at most 280 characters (longer is cut, `…` appended) |
| `override` | `boolean` | `true` when `strategy` or `reflect` chose the route; `false` for the router and its fallback |
| `reflectionBase` | `"react" \| "plan-and-execute"` | Only when `route = "reflection"`; `react` unless `reflect: true` came with a named base (R5) |
| `llmCalls` | `number` | Router model calls attempted: 0 on an override or with no router, 1–2 otherwise (failed attempts included) |

Produced by `resolveOverride` (override) or by the router / its fallback (R5, R6).

## RouteTraceEvent

| Field | Type | Value |
| --- | --- | --- |
| `type` | `"route"` | |
| `node` | `"router"` | |
| `route` | `RouteName` | `decision.route` |
| `reason` | `string` | `decision.reason` |
| `override` | `boolean` | `decision.override` |

Exactly one per `/chat` turn; after the `summarize` event (if any), before the strategy's events.
It is a chat-level event, outside `ReasoningTraceEvent`.

## ChatTraceEvent

`(ReasoningTraceEvent | SummarizeTraceEvent | RouteTraceEvent) & { node: GraphNodeName }`

| Event source | `node` |
| --- | --- |
| `summarize` | `context` |
| `route` | `router` |
| every strategy event (`thought`, `action`, `observation`, `plan`, `critique`, `answer`) | the route that ran |

`ChatResult.trace` becomes `ChatTraceEvent[]`. `ReasoningTraceEvent` is unchanged.

## ProductionTurn (graph input)

| Field | Type | Notes |
| --- | --- | --- |
| `request` | `ChatRequest` | `strategy` now optional |
| `signal` | `AbortSignal?` | Closure, not state (R2) |

## ProductionGraphState (channels)

| Channel | Set by | Content |
| --- | --- | --- |
| `turn` | input | the `ChatRequest` |
| `prepared` | `context` | `{ built: BuiltContext, recalled, runContext?, summarizeEvent?, summarizerCalls }` |
| `decision` | `router` | `RouteDecision` |
| `outcome` | strategy node | the strategy's `ReasoningResult` |
| `events` | `context`, `router`, strategy node | `ChatTraceEvent[]`, appended in order |
| `result` | `response` | the final `ChatResult` |

Channel names never equal node names (LangGraph rule, R2).

## State transitions (per turn)

```text
START → context → router ─┬─ route=react ──────────────┐
                          ├─ route=plan-and-execute ───┼→ response → END
                          └─ route=reflection ─────────┘
```

- Any node may throw; the turn fails as today (nothing stored). The only swallowed failures are the
  ones swallowed today (summarization, recall, learning) plus the router's (R6).
- An abort of the HTTP signal stops the graph between nodes, and the `response` node checks it
  again before storing.

## Invariants

1. Exactly one `route` event per turn, and exactly one strategy node runs.
2. Every trace event has a `node`, and `node` order along the trace is non-decreasing in
   `context < router < strategy`.
3. `override = true` ⇒ the router made 0 model calls.
4. `metrics.llmCalls = outcome.llmCalls + summarizerCalls + decision.llmCalls`.
5. The strategy receives `built.prompt` exactly as in feature 014; routing never changes the context.
