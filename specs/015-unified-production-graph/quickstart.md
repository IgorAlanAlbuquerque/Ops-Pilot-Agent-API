# Quickstart: Unified Production Graph with Strategy Router

**Feature**: [spec.md](./spec.md) | **Contract**: [contracts/production-graph.md](./contracts/production-graph.md)

## Prerequisites

- Node.js 22 and `npm install` already run.
- For the manual run only: an OpenRouter key and model in the environment, as in earlier features,
  plus `jq` for `scripts/conversa-longa.sh`.

## 1. Automated checks (no network, no real model)

```bash
npm run typecheck
npm run test
```

The new tests are expected to show:

| Check | Where | What it proves |
| --- | --- | --- |
| The router prompt contains the route table with every available route | `src/agents/strategy-router.test.ts` | FR-004 |
| The router sends only the new message (no history, summary or memories) | same | FR-005 |
| A scripted `FakeListChatModel` decision returns that route and reason; a long reason is cut to 280 chars | same | FR-003 |
| Malformed output, an unknown route, a blank reason or a model error falls back to `react` with the fallback reason and counts the attempted calls | same | FR-006, SC-004 |
| An aborted signal rethrows instead of falling back | same | FR-011 |
| `resolveOverride` follows the table in research R5, including blank/unknown → `UnknownStrategyError` | `src/agents/production-graph.test.ts` | FR-007 |
| Routed to each of the three routes, only that strategy runs and receives the built prompt | same | FR-001, FR-002, SC-002 |
| `reflect: true` with `plan-and-execute` wraps Plan-and-Execute; `strategy: "reflection"` + `reflect: true` reflects once | same | FR-002, edge cases |
| Override makes 0 router calls and the `route` event has `override: true` | same | FR-007, SC-003 |
| Exactly one `route` event, after `summarize` and before the strategy events; every event has the right `node` | same and `src/services/chat.test.ts` | FR-008, FR-009, SC-001 |
| `llmCalls` = strategy + summarizer + router; `promptTokens` and `contextBreakdown` unchanged | `src/services/chat.test.ts` | FR-010 |
| Failed or aborted turns store nothing; learning still skips turns that forgot a memory | same (existing tests, now through the graph) | FR-011 |
| Omitted `strategy` is routed; named strategies override; blank and unknown are 422; the schema rejects an event without `node` | `src/http/server.test.ts` | FR-007, FR-010, SC-005 |
| Arena, bench and MCP tests pass unchanged | existing tests | FR-012 |

All tests use `:memory:` SQLite, recording fake strategies, `FakeListChatModel`, and the fake
summarizer and embedder (SC-007).

## 2. Manual run

```bash
npm run dev
```

In another terminal:

```bash
# Routed: expect a route event with override:false
curl -sS localhost:3000/chat -H 'content-type: application/json' \
  -d '{"message":"liste os alertas firing agora"}' | jq '.trace[] | {node, type, route, reason, override}'

# Multi-step: the router is expected to pick plan-and-execute
curl -sS localhost:3000/chat -H 'content-type: application/json' \
  -d '{"message":"investigue o checkout e abra um incidente high se houver alerta crítico"}' | jq '.trace[0]'

# Override: expect override:true and llmCalls without a router call
curl -sS localhost:3000/chat -H 'content-type: application/json' \
  -d '{"message":"liste os alertas firing agora","strategy":"react"}' | jq '.trace[0], .metrics.llmCalls'
```

Then run the long conversation, which now also prints the route of each turn:

```bash
bash scripts/conversa-longa.sh
```

Expected: every turn shows a `route=` value; turns with a summary show the `summarize` event first
in the trace and the route right after it.
