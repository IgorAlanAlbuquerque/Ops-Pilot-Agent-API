# Data Model: History Summarization

**Feature**: [spec.md](./spec.md) | **Research**: [research.md](./research.md)

## Table `conversation_summaries` (new)

The table is created in the same SQLite database and on the same connection as `conversations` and
`messages`. The DDL is idempotent:

```sql
CREATE TABLE IF NOT EXISTS conversation_summaries (
  conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  content TEXT NOT NULL CHECK (length(content) > 0),
  covered_count INTEGER NOT NULL CHECK (covered_count > 0),
  covered_until_message_id INTEGER NOT NULL CHECK (covered_until_message_id > 0),
  updated_at TEXT NOT NULL
);
```

| Column | Meaning |
| --- | --- |
| `conversation_id` | The conversation. There is at most one current summary per conversation (FR-002) |
| `content` | The summary text, at most 150 estimated tokens (≤ 600 code points) |
| `covered_count` | How many of the conversation's oldest messages the summary covers, always a multiple of 8 |
| `covered_until_message_id` | The id of the newest covered message, which is the cursor (research R1) |
| `updated_at` | ISO timestamp of the last successful save |

**Write**: a guarded upsert, which only replaces the row with one that covers more messages
(FR-011):

```sql
INSERT INTO conversation_summaries (conversation_id, content, covered_count, covered_until_message_id, updated_at)
VALUES (?, ?, ?, ?, ?)
ON CONFLICT(conversation_id) DO UPDATE SET
  content = excluded.content,
  covered_count = excluded.covered_count,
  covered_until_message_id = excluded.covered_until_message_id,
  updated_at = excluded.updated_at
WHERE excluded.covered_count > conversation_summaries.covered_count;
```

**Reads**: both use prepared statements.

- The summary: `SELECT … FROM conversation_summaries WHERE conversation_id = ?`.
- The unsummarized messages, oldest first, using the existing `messages_conversation_id_idx`
  index: `SELECT … FROM messages WHERE conversation_id = ? AND id > ? ORDER BY id ASC`.

## Entities

### ConversationSummary

```ts
interface ConversationSummary {
  conversationId: string;
  content: string;
  coveredCount: number;
  coveredUntilMessageId: number;
  updatedAt: Date;
}
```

### ConversationSummaryInput (validated with Zod before writing)

| Field | Rule |
| --- | --- |
| `content` | `string`, trimmed, min 1, and `estimateTokens(content) <= SUMMARY_TOKEN_BUDGET` |
| `coveredCount` | positive integer |
| `coveredUntilMessageId` | positive integer |

### History plan (pure, per turn)

`planHistory(unsummarized, { window = 8, batch = 8 })` takes the unsummarized messages, oldest
first, and returns the following:

| Condition | `batch` | `verbatim` |
| --- | --- | --- |
| `unsummarized.length − window ≥ batch` | the oldest `batch` (8) messages | the remaining messages |
| otherwise | `null` | all `unsummarized` messages |

`planHistory` never drops a message: every message is in either `batch` or `verbatim`.

### SummarizeTraceEvent (chat level)

```ts
interface SummarizeTraceEvent {
  type: "summarize";
  coveredMessages: number;    // the summary's new covered_count
  summarizedMessages: number; // the batch size (8)
  content: string;            // the stored summary text
}
```

## Invariants

1. **Cursor consistency**: `covered_count` = the number of messages of the conversation with
   `id <= covered_until_message_id`.
2. **Partition (SC-004)**: in every turn, each stored message is either covered by the summary or
   in the word-for-word history, never both and never neither.
3. **Window**: while summarization succeeds, the word-for-word history holds every stored message
   while the conversation has fewer than 16, and between 8 and 15 messages from then on.
4. **Monotonic (FR-011)**: `covered_count` never decreases.
5. **Budget (FR-005)**: `estimateTokens(content) <= 150` for every stored row.
6. **Messages are immutable**: summarizing never deletes or edits rows in `messages`.

## Turn flow (state of one `/chat` turn)

```text
check conversation exists
  → load summary (or none) and messagesAfter(cursor)
  → plan = planHistory(unsummarized)
  → plan.batch?
      no  → context = summary? + verbatim
      yes → summarizer.summarize(previous, batch)        [llmCalls += 1]
              ok, non-blank → truncateToTokens(…, 150) → saveSummary(...)
                  saved     → summary = new, verbatim = plan.verbatim, trace ⟵ summarize event
                  not saved → reload summary + messagesAfter (lost a race), no event
              failure/blank → log (no content), keep previous summary,
                              verbatim = all unsummarized, no event
  → recall memories → compose memories → summary → verbatim → message
  → strategy.run → store the exchange (only if completed and not aborted)
```

`historyMessages` is `verbatim.length`, and `contextBreakdown.summary` is the estimate of the
summary block, or 0 when there is no summary.
