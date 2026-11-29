# Data Model: Context Builder with Per-Section Budgets

**Feature**: [spec.md](./spec.md) | **Research**: [research.md](./research.md)

Nothing is persisted. This feature adds no tables, columns or stored state. Every entity below is an
in-memory value built for one turn, or read once at startup.

## ContextBudgets

The limit for each budgeted section, in estimated tokens (chars/4, `estimateTokens`).

| Field | Type | Default | Environment setting | Rule |
| --- | --- | --- | --- | --- |
| `summary` | int ≥ 0 | 200 | `CONTEXT_BUDGET_SUMMARY` | The limit for `formatSummaryBlock(sent summary)` |
| `window` | int ≥ 0 | 1200 | `CONTEXT_BUDGET_WINDOW` | The limit for `formatHistoryBlock(kept messages)` |
| `memories` | int ≥ 0 | 300 | `CONTEXT_BUDGET_MEMORIES` | The limit for `formatMemoriesBlock(kept memories)` |

Validation, done once at startup by `readContextBudgets` (see [research.md](./research.md) R6):

- A setting that is absent or blank uses the default, silently.
- A setting that is a non-negative decimal integer within the safe-integer range is used as is.
- Any other value uses the default and logs one warning naming the setting.
- `0` is valid and leaves the section out.

## ContextSections (builder input)

| Field | Type | Source |
| --- | --- | --- |
| `message` | string | The raw user message of the turn. Never cut |
| `summary` | string \| null | The stored conversation summary (feature 013), or null |
| `history` | readonly `ConversationMessage[]`, oldest first | The word-for-word messages from `buildHistory` |
| `memories` | readonly `RecalledMemory[]`, in recall order | `safeRecall`, each with `memory.fact` and `score` |

The fixed instructions and the tool definitions are not inputs. They stay inside the strategies
(R2).

## BuiltContext (builder output)

| Field | Type | Meaning |
| --- | --- | --- |
| `prompt` | string | The text given to the strategy as `input.input`, in the order memories → summary → history → message |
| `memories` | `RecalledMemory[]` | The kept memories, in their original recall order |
| `summary` | string \| null | The summary text as sent: unchanged, shortened, or null when left out or absent |
| `history` | `ConversationMessage[]` | The kept messages: the newest unbroken run, oldest first |
| `estimates` | `{ memories, summary, history, message }` (int ≥ 0) | `estimateTokens` of each kept block and of the message, used to build `contextBreakdown` |
| `trim` | `ContextTrim` | What was cut |

Invariants (each is checked by a test):

1. `estimates.memories <= budgets.memories`, `estimates.summary <= budgets.summary` and
   `estimates.history <= budgets.window`.
2. `prompt` ends with `message`, verbatim.
3. `history` is a suffix of the input `history`, and `memories` is a subsequence of the input
   `memories` that keeps their order.
4. No dropped memory has a score greater than a kept one's. On equal scores, the later one in recall
   order is dropped first.
5. When nothing is cut, `prompt` equals the composition that the removed decorators produced,
   character for character.
6. Each section depends only on its own input and its own limit.
7. The same input and limits always give the same output, and the builder has no side effects.

## ContextTrim (reported in `metrics.contextTrim`)

| Field | Type | Meaning |
| --- | --- | --- |
| `historyMessagesDropped` | int ≥ 0 | `input.history.length - kept history.length` |
| `memoriesDropped` | int ≥ 0, at most `RECALL_LIMIT` | `input.memories.length - kept memories.length` |
| `summaryTruncated` | boolean | `true` when a summary existed and the sent one differs from it (shortened or left out) |

## Lifecycle

```text
startup:   process.env ──readContextBudgets──▶ ContextBudgets ──▶ createChatService({ contextBudgets })
each turn: buildHistory + safeRecall ──▶ ContextSections ──buildContext(·, budgets)──▶ BuiltContext
           BuiltContext.prompt ──▶ strategy.run(...)
           BuiltContext.{history, memories, estimates, trim} ──▶ ChatResult.metrics
```

Stored messages, summaries and memories are only read, never written, by this flow. Summarization
(feature 013) runs before the builder and is not affected by it.
