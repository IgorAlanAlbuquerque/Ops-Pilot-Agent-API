# Quickstart: Context Builder with Per-Section Budgets

**Feature**: [spec.md](./spec.md) | **Contract**: [contracts/context-builder.md](./contracts/context-builder.md)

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
| Low window limit drops the oldest messages first and keeps an unbroken newest run | `src/context/context-builder.test.ts` | FR-005, SC-003 |
| A large middle message stops the walk, so older small ones are not kept past it | same | FR-005 (no gaps) |
| Newest message alone over the limit gives an empty history block | same | Edge case |
| Low memory limit drops the lowest score first, ties drop the later one, and kept facts are verbatim and in recall order | same | FR-006, SC-003 |
| Low summary limit shortens the sent summary to fit, and a limit below the header leaves it out | same | FR-007 |
| A limit of `0` leaves the section out, with no header | same | US2 scenario 4 |
| A huge message under tiny limits arrives verbatim, at the end | same | FR-002, SC-002 |
| Cutting one section leaves the others identical | same | FR-008 |
| Large limits give the exact pre-feature prompt string | same | FR-009, SC-004 |
| `readContextBudgets`: defaults, custom values, `0`, blank, `-1`, `1.5`, `12abc`, with one warning naming the setting | same | FR-004, US3 |
| `react`, `plan-and-execute` and reflection all receive the same built prompt under low limits | `src/services/chat.test.ts` | FR-001, US1 scenario 3 |
| `contextTrim`, `historyMessages`, `recalledMemories` and `contextBreakdown` reflect the kept content | same | FR-010 |
| 30 turns with a tiny window limit still summarize on turns 9, 13, 17, 21, 25 and 29, and nothing stored changes | same | FR-011, R8 |
| The response schema accepts `contextTrim` and rejects a malformed one | `src/http/server.test.ts` | FR-012 |

All tests use `:memory:` SQLite, recording fake strategies, `FakeListChatModel` and the fake
summarizer and embedder (SC-006).

## 2. Manual run with low limits

Start the API with deliberately low limits:

```bash
CONTEXT_BUDGET_WINDOW=150 CONTEXT_BUDGET_SUMMARY=40 CONTEXT_BUDGET_MEMORIES=30 npm run dev
```

In another terminal, run the long on-call conversation:

```bash
scripts/conversa-longa.sh
```

Expected:

- From the turns where the history grows past about 150 estimated tokens,
  `metrics.contextTrim.historyMessagesDropped` is above 0, and `metrics.contextBreakdown.history`
  is never above 150.
- `contextBreakdown.summary` is never above 40. Once a summary exists, `contextTrim.summaryTruncated`
  is normally `true`, because a real summary (up to 150 tokens) rarely fits in 40 with its header.
- `contextBreakdown.memories` is never above 30.
- `contextBreakdown.instructions`, `tools` and `message` match a run with the default limits for
  the same turn.

## 3. Defaults and invalid settings

Start with an invalid setting:

```bash
CONTEXT_BUDGET_WINDOW=abc npm run dev
```

Expected: stderr shows one warning naming `CONTEXT_BUDGET_WINDOW` and the default 1200, the server
starts normally, and turns behave as with the defaults.

With no settings, a short conversation (a few turns, no memories) returns
`contextTrim: { historyMessagesDropped: 0, memoriesDropped: 0, summaryTruncated: false }`, and the
prompt is the same as before this feature.
