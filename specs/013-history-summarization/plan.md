# Implementation Plan: History Summarization

**Branch**: `013-history-summarization` | **Date**: 2026-11-29 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/013-history-summarization/spec.md`

**Note**: This template is filled in by the `/speckit-plan` command; its definition describes the execution workflow.

## Summary

Messages that leave the 8-message recent window are folded, 8 at a time, into one persisted
summary per conversation. Each new summary merges the previous one with the new batch, keeps
decisions, facts and open items, and fits in 150 estimated tokens.

- **Storage**: a new `conversation_summaries` table in the conversation database, one row per
  conversation. A row holds the text, `covered_count` and `covered_until_message_id`. The
  `SqliteConversationStore` gains `summary`, `messagesAfter` and `saveSummary`. `saveSummary` is a
  guarded upsert that never moves backward (FR-011).
- **Trigger**: a pure `planHistory(unsummarized)` splits the messages after the summary cursor.
  - When at least 8 of them are older than the recent window, it returns the oldest 8 as the batch.
  - Otherwise it returns no batch, and every unsummarized message stays word for word
    (clarification Q1 → A: 8 to 15 messages).
- **Summarizer**: an injected `HistorySummarizer` (`src/agents/history-summarizer.ts`).
  - The real one makes one plain-text model call with `createModel`, a Portuguese prompt and a
    timeout.
  - A deterministic `createFakeSummarizer` (`src/agents/fake-summarizer.ts`) records its calls for
    the tests.
- **Chat flow** (`src/services/chat.ts`): before the strategy runs, the service loads the summary
  and the unsummarized messages. When the plan has a batch, it summarizes the batch, fits the result
  to the budget with `truncateToTokens`, and saves it. Then it adds a `summarize` trace event and
  counts the call in `llmCalls`.
  - Any summarizer failure is logged without content, and the previous summary is kept (FR-010).
- **Composition**: the summary is added by a new `withConversationSummary` decorator. The context
  order becomes memories → summary → recent messages → new message.
- **Metrics**: `contextBreakdown` gains a `summary` entry. `historyMessages` counts the
  word-for-word messages and loses its 12 cap.

## Technical Context

**Language/Version**: TypeScript ESM, `strict: true`, Node.js 22 LTS

**Primary Dependencies**:

- existing `@langchain/core` 1.4 (`BaseChatModel`, `FakeListChatModel` in tests);
- `@langchain/openai` (`createModel`);
- `node:sqlite`;
- Zod.

**No new packages.**

**Storage**: SQLite via `node:sqlite`, in the same database and connection as `conversations` and
`messages` (`OPSPILOT_DB`, default `data/opspilot.db`). The new `conversation_summaries` table has:

- idempotent DDL;
- a foreign key to `conversations` with `ON DELETE CASCADE`;
- prepared statements only.

**Testing**: `node:test` via `tsx`, with no network.

- `SqliteConversationStore(":memory:")`.
- `createFakeSummarizer` for the chat flow.
- `FakeListChatModel` for the real summarizer's prompt and parsing.
- Pure tests for `planHistory`, `truncateToTokens`, `formatSummaryBlock` and the decorator.

**Target Platform**: The existing Node.js HTTP service

**Project Type**: The existing single Node.js project

**Performance Goals**:

- At most one summarizer call per turn, and only on batch turns: 6 calls in 30 turns (SC-001).
- Other turns add 2 indexed reads and no model call.

**Constraints**:

- The summary fits in 150 estimated tokens, which is at most 600 code points (FR-005).
- The summarizer never fails a turn (FR-010).
- The summary is not logged.
- The `/chat` request is unchanged.
- Strategies, reflection, the arena, the benchmark and the MCP server need no summary changes.

**Scale/Scope**:

- **New**: `src/agents/conversation-summary.ts`, `history-summarizer.ts` and `fake-summarizer.ts`,
  with their tests.
- **Changed**:
  - the conversation store contract and its SQLite implementation;
  - `src/context/tokens.ts`;
  - `src/agents/types.ts`;
  - `src/services/chat.ts`;
  - `src/http/server.ts`;
  - `src/index.ts`;
  - their tests;
  - `.github/copilot-instructions.md`.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Gate | Result |
| --- | --- | --- |
| I. Explicit layers and boundary validation | The store contract lives in `src/models/` and the SQLite code in `src/store/`. The chat service orchestrates. The HTTP response schema validates the new trace event and the `summary` entry with Zod. Summary input is Zod-validated before it is written | ✅ PASS |
| II. Explicit errors, side effects at the edges | `planHistory`, `truncateToTokens`, `formatSummaryBlock` and the composition are pure. The model call is injected (`HistorySummarizer`, `modelFactory`), and its failures become a logged fallback, not a turn error | ✅ PASS |
| III. Tests and types are part of delivery | Tests for the store (`:memory:`), the trigger, the merge input, the budget, the composition order, the event, failures, restart reuse and HTTP. `npm run test` and `npm run typecheck` stay green | ✅ PASS (planned) |
| IV. Security by default | The summary stays in its conversation, is never logged, and failure logs carry no content. The prompt tells the model not to copy credentials. `.env` is not read, and tests use no real model | ✅ PASS |
| V. Specs and controlled changes | specify → clarify (Q1 → A) → plan → tasks → implement in `specs/013-history-summarization/`. Focused, additive changes | ✅ PASS |
| Stack | `node:sqlite` with prepared statements and `CREATE TABLE IF NOT EXISTS`. LangChain via OpenRouter, using the existing `createModel`. No SQL concatenation. MCP server untouched | ✅ PASS |

**Post-design re-check (after Phase 1)**: ✅ PASS. Complexity Tracking is empty.

- **Same store class**: the summary table is added to `SqliteConversationStore` rather than a new
  store. A summary must reference `conversations` through a foreign key on the same connection,
  and a second connection to `:memory:` would be a separate database (research R2).
- **Test-only fake in `src/`**: `src/agents/fake-summarizer.ts` follows the existing
  `src/memory/fake-embedder.ts` precedent. Production code never imports it.

## Project Structure

### Documentation (this feature)

```text
specs/013-history-summarization/
├── plan.md                  # This file
├── research.md              # Phase 0: R1–R8
├── data-model.md            # Phase 1: table, cursor invariants, trigger, turn state
├── quickstart.md            # Phase 1: validation guide
├── contracts/
│   └── history-summary.md   # Phase 1: /chat changes, store API, summarizer and composition API
├── checklists/
│   └── requirements.md      # Spec quality checklist
└── tasks.md                 # Phase 2 (/speckit-tasks; not created here)
```

### Source Code (repository root)

```text
src/
├── models/
│   └── conversation-store.ts          # CHANGED: ConversationSummary types + summary/messagesAfter/saveSummary
├── store/
│   ├── sqlite-conversation-store.ts   # CHANGED: conversation_summaries DDL + 3 prepared statements
│   └── sqlite-conversation-store.test.ts
├── context/
│   ├── tokens.ts                      # CHANGED: truncateToTokens; ContextBreakdown.summary
│   └── tokens.test.ts
├── agents/
│   ├── types.ts                       # CHANGED: SummarizeTraceEvent (not part of ReasoningTraceEvent)
│   ├── conversation-summary.ts        # NEW: constants, planHistory, formatSummaryBlock, withConversationSummary
│   ├── conversation-summary.test.ts   # NEW
│   ├── history-summarizer.ts          # NEW: HistorySummarizer + createHistorySummarizer (model call)
│   ├── history-summarizer.test.ts     # NEW
│   └── fake-summarizer.ts             # NEW: deterministic, call-recording fake (tests only)
├── services/
│   ├── chat.ts                        # CHANGED: summarize step, window 8, event, llmCalls, breakdown
│   └── chat.test.ts                   # CHANGED
├── http/
│   ├── server.ts                      # CHANGED: summarize event, breakdown.summary, historyMessages cap
│   └── server.test.ts                 # CHANGED
└── index.ts                           # CHANGED: wires createHistorySummarizer()
.github/copilot-instructions.md        # CHANGED: summary rules
```

**Structure Decision**: Persistence stays with the conversation store, the contract in
`src/models/` and SQLite in `src/store/`. The summary composition and the summarizer go in
`src/agents/`, next to `conversation-history.ts`, `memory-context.ts` and the reflection decorator.
The chat service decides when to summarize. The HTTP edge validates the result.

## Complexity Tracking

No constitution violations; nothing to justify.
