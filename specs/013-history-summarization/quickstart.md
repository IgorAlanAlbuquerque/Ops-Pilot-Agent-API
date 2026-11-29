# Quickstart: History Summarization

**Feature**: [spec.md](./spec.md) | **Contract**: [contracts/history-summary.md](./contracts/history-summary.md)

## Prerequisites

- Node.js 22, `npm install` done.
- For the manual run only: `OPENROUTER_API_KEY` and `OPENROUTER_MODEL` set in the environment,
  plus `jq` and `curl`.

## 1. Automated checks (no network, no real model)

```bash
npm run typecheck
npm run test
```

Expected: everything passes. The new and changed tests cover:

| Scenario | Where | Spec |
| --- | --- | --- |
| `planHistory`: no batch below 16 unsummarized messages; the oldest 8 at 16; never drops a message | `conversation-summary.test.ts` | FR-001, FR-003 |
| `truncateToTokens`: unchanged under budget; ≤ 150 over it; counts code points | `tokens.test.ts` | FR-005 |
| Composition order: memories → summary → recent messages → message; a null summary changes nothing | `conversation-summary.test.ts`, `chat.test.ts` | FR-006 |
| Store: idempotent DDL, the `messagesAfter` cursor, the guarded upsert refuses a smaller `coveredCount`, summary survives reopening a file DB | `sqlite-conversation-store.test.ts` | FR-002, FR-011, US3 |
| 30 turns with the fake summarizer: exactly 6 calls, on turns 9, 13, 17, 21, 25 and 29; each call gets the previous summary plus 8 messages | `chat.test.ts` | SC-001, FR-004 |
| Every stored message is in exactly one of summary or word-for-word history; `historyMessages` within 8–15 | `chat.test.ts` | SC-004 |
| `summarize` event only on batch turns, first in the trace; `llmCalls` +1; `contextBreakdown.summary` | `chat.test.ts`, `server.test.ts` | FR-007–FR-009 |
| Summarizer throws or returns blank → the turn succeeds, nothing is saved, no event, retried next turn | `chat.test.ts` | FR-010, SC-005 |
| The real summarizer's prompt carries the previous summary and the batch; text is extracted (via `FakeListChatModel`) | `history-summarizer.test.ts` | FR-004, FR-005 |

## 2. Manual run against the API

Start the API in one terminal, then run the long-conversation script in another:

```bash
npm run dev
bash scripts/conversa-longa.sh
```

Expected:

- **Window size**: `historyMessages` grows 0, 2, 4, … up to 14, drops to 8 on turn 9, then cycles
  8 → 10 → 12 → 14 → 8, dropping back on turns 13, 17, 21, 25 and 29.
- **Prompt size**: `promptTokens` stops growing linearly. It rises inside each cycle and falls back
  on each summary turn.

To inspect one summary turn directly, send a turn to a conversation that is on a batch turn and
read its `summarize` event:

```bash
curl -s localhost:3000/chat -H 'content-type: application/json' \
  -d '{"message":"o que já decidimos?","conversationId":"<id>"}' \
  | jq '.trace[] | select(.type=="summarize"), .metrics.contextBreakdown'
```

Expected:

- `content` keeps the turn-3 "freeze" decision from `conversa-longa.sh`;
- `jq -r '.content | length'` is ≤ 600;
- `coveredMessages` is a multiple of 8.

## 3. Restart check

1. Stop the API after a summary turn, then start it again with the same `OPSPILOT_DB`.
2. Send one more turn with the same `conversationId`.

Expected: the trace has no `summarize` event (unless that turn completes a new batch), and
`contextBreakdown.summary` is greater than 0. That shows the stored summary was reused.

Optionally, look at the stored row:

```bash
sqlite3 data/opspilot.db "SELECT covered_count, length(content) FROM conversation_summaries;"
```
