# Research: History Summarization

**Feature**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md)

The Technical Context has no open NEEDS CLARIFICATION. The decisions below settle the design
choices the spec left to planning.

## R1 — How the summary records what it covers

- **Decision**: Store two fields:
  - `covered_until_message_id`, the id of the newest message the summary covers;
  - `covered_count`, how many messages it covers.

  The unsummarized messages are `messages WHERE conversation_id = ? AND id > covered_until_message_id
  ORDER BY id`. Without a summary, the cursor is 0.
- **Rationale**:
  - Message ids are `AUTOINCREMENT` and ordered within a conversation, so an id cursor is exact.
    It also stays exact if messages are ever added concurrently.
  - `covered_count` is the number the spec talks about (FR-002, FR-007). It is also what FR-011
    compares.
  - The invariant is that `covered_count` equals the number of messages with
    `id <= covered_until_message_id`. It holds because each save adds exactly one batch of 8 to the
    previous cursor.
- **Alternatives considered**:
  - **Count only, with `OFFSET`**: more fragile, and it needs an extra count query.
  - **A `summarized` flag on each message**: changes the feature-009 table, and costs one write per
    message.

## R2 — Where the table lives

- **Decision**: Add `conversation_summaries` to `SqliteConversationStore`, on the same
  `DatabaseSync` connection. Extend the `ConversationStore` contract with three methods:
  - `summary(id)`;
  - `messagesAfter(id, afterMessageId)`;
  - `saveSummary(id, input)`.
- **Rationale**:
  - The summary references `conversations(id)` through a foreign key with `ON DELETE CASCADE`,
    which only works on the same connection.
  - A second `DatabaseSync(":memory:")` would be a separate, empty database, so the tests would
    break.
  - `SqliteConversationStore` is the only implementation of the contract, so no other code has to
    change.
- **Alternatives considered**: A separate `SqliteSummaryStore` with its own connection. Rejected
  for the foreign-key and `:memory:` reasons above.

## R3 — When summarization runs

- **Decision**: It runs synchronously inside `ChatService.run`, after the conversation check and
  before memory recall and the strategy. The new summary is then already in this turn's context,
  and its event is in this turn's trace.
- **Rationale**: The spec puts the `summarize` event in the turn's trace. Running in the background
  (like the learning reflector) would leave the turn that triggered it without the summary, and
  without the event.
- **Trigger arithmetic**: each completed turn stores 2 messages, and history is read before the
  turn stores anything. On turn `n`, the stored count is `2(n−1)`. A batch is due when
  `2(n−1) − covered − 8 ≥ 8`. With no failures, that gives turns 9, 13, 17, 21, 25 and 29: 6 calls
  in 30 turns (SC-001).
- **Alternatives considered**:
  - **Summarize after storing the turn**: the batch would include the current exchange, and the
    summary would only help the next turn.
  - **Run in parallel with recall**: a small latency gain, not worth the extra error handling.

## R4 — The real summarizer

- **Decision**: `createHistorySummarizer({ modelFactory?, timeoutMs? })`.
  - The model is created lazily with `createModel` (the same OpenRouter model, temperature 0).
  - It makes one plain-text `model.invoke([system, user], { signal })` call, and the text is read
    with the existing `lastText` helper.
  - Its signal is `AbortSignal.any([turnSignal, AbortSignal.timeout(30_000)])`.
  - The system prompt is in Portuguese. It asks the model to:
    - merge the previous summary with the new messages;
    - keep decisions, confirmed facts (services, incident ids, times) and open items;
    - drop greetings and noise, and invent nothing;
    - never copy credentials;
    - answer only with the summary, at most about 600 characters, shaped
      `Decisões: …; Fatos: …; Pendências: …`.
  - The user message holds the previous summary (`(nenhum)` when absent) and the batch as
    `Usuário:` / `Assistente:` lines, oldest first.
- **Rationale**:
  - Plain text is cheaper than structured output and needs no schema retry.
  - The budget is enforced in code anyway (R5).
  - The timeout keeps a slow summarizer from eating the whole 180 s HTTP deadline.
- **Alternatives considered**:
  - **Structured output** with `decisions`, `facts` and `pending`: more tokens and more failure
    modes, for no gain in the context.
  - **A separate, cheaper model**: possible later, by passing `modelFactory`.

## R5 — Enforcing the 150-token budget

- **Decision**: Add a pure `truncateToTokens(text, maxTokens)` to `src/context/tokens.ts`:
  1. Trim the text.
  2. If `estimateTokens(text) <= maxTokens`, return it unchanged.
  3. Otherwise keep the first `maxTokens * 4 − 1` code points, cut back to the last whitespace when
     there is one in the final 20%, and append `…`.

  The result always satisfies `estimateTokens(result) <= maxTokens`.
- **Rationale**: It uses the single estimation rule of feature 012 and counts code points, not
  UTF-16 units or bytes. It is deterministic and easy to test.
- **Alternatives considered**:
  - **Asking the model to retry when it is too long**: it costs extra calls, and the result is
    still not guaranteed.
  - **Rejecting long summaries**: it would lose the batch.

## R6 — Failures and concurrent turns

- **Decision**:
  - **Failure**: a summarizer throw, timeout, or blank (whitespace-only) result is a failure. The
    service logs `"History summarization failed."` with the error, never with content. It keeps
    the previous summary, saves nothing and adds no event. It still counts the attempted call in
    `llmCalls`. The same batch is due again on the next turn, because the cursor did not move.
  - **Concurrent turns**: `saveSummary` is
    `INSERT … ON CONFLICT(conversation_id) DO UPDATE SET … WHERE excluded.covered_count >
    conversation_summaries.covered_count`. It returns whether a row changed. If it returns `false`
    (another turn saved an equal or newer summary first), the service reloads the summary and the
    unsummarized messages, uses those, and adds no event.
- **Rationale**:
  - The guarded upsert enforces FR-011 in a single statement.
  - Reloading keeps the "every message is in exactly one of summary or word-for-word history"
    invariant (SC-004) instead of mixing a stale summary with a newer cursor.
- **Accepted risk**: while the summarizer keeps failing, the word-for-word history grows by 2
  messages per turn. Nothing is lost (FR-001). After recovery, one batch per turn is folded in, so
  the backlog shrinks by 6 messages per turn.
- **Alternatives considered**:
  - **A hard cap on the word-for-word history**: it would drop messages, against Q1 → A.
  - **Retrying inside the same turn**: it adds latency to a turn that is already slow.

## R7 — The `summarize` trace event

- **Decision**: `{ type: "summarize", coveredMessages: number, summarizedMessages: 8, content:
  string }`.
  - `coveredMessages` is the summary's new `covered_count`.
  - `summarizedMessages` is the size of the batch.
  - `content` is the stored summary text.

  The service prepends it to the strategy's trace, because it happened before the strategy ran.
  It is a chat-level type, `SummarizeTraceEvent` in `types.ts`, kept out of `ReasoningTraceEvent`:
  `ChatResult.trace` is `(ReasoningTraceEvent | SummarizeTraceEvent)[]`.
- **Rationale**:
  - Strategies never emit this event, so keeping it out of their union leaves the strategies, the
    arena's exhaustive formatter, the bench and the MCP server untouched.
  - `content` matches the other trace events, which already carry model text, and lets the
    developer check the summary. The trace is returned to the caller, never logged.
- **Alternatives considered**:
  - **Adding the event to `ReasoningTraceEvent`**: it forces arena changes for an event the arena
    can never see.
  - **Counts only, no `content`**: then the summary would be invisible during manual validation.

## R8 — Metrics, window and wiring

- **Decision**:
  - **Constants**: `HISTORY_LIMIT` (12) is replaced by `RECENT_WINDOW = 8`, `SUMMARY_BATCH = 8` and
    `SUMMARY_TOKEN_BUDGET = 150`, all in `conversation-summary.ts`.
  - **`historyMessages`**: the number of word-for-word messages. Its Zod cap of 12 becomes plain
    `int().nonnegative()`, because the count can pass 15 after failures (R6).
  - **`contextBreakdown`**: gains `summary`, which is `estimateTokens(formatSummaryBlock(summary))`,
    or 0. `total` includes it.
  - **`llmCalls`**: the strategy's count plus 1 for each summarizer attempt.
  - **`promptTokens`**: unchanged. It is still the strategy's first call (feature 012).
  - **`summarizer`**: an optional dependency of `createChatService`. Without one, the word-for-word
    history is the last `RECENT_WINDOW` unsummarized messages and no summary is made, so tests and
    tools that don't need summaries keep a bounded context.
  - **Wiring**: `src/index.ts` passes `createHistorySummarizer()`.
- **Rationale**:
  - The metrics stay honest: every model call is counted, and the real count still measures the
    assembled context.
  - Keeping the dependency optional mirrors `memories` and `reflector`.
- **Alternatives considered**:
  - **A required `summarizer`**: every existing chat test setup would have to change.
  - **A separate `summarizerCalls` metric**: not requested; the trace event already shows it.
