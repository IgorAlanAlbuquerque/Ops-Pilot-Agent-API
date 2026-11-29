# Feature Specification: History Summarization

**Feature Branch**: `013-history-summarization`

**Created**: 2026-11-29

**Status**: Draft

**Input**: User description: "Sumarizaçaõ de historico (pruning): tabela conversation_summaries; o que sai das 8 mensagens recentes vira resumo de "150 tokens preservando decisões, fatos e pendencias, MESCLANDO ao resumo anterior e persistido - refeito só quando 8 novas saem da janela, nunca a cada request. Resumo entra no contexto; evento "summarize". Com teste fake"

## Clarifications

### Session 2026-11-29

- Q: Messages that left the 8-message window but are not yet in a summary (up to 7): kept in the
  context or left out until their batch is summarized? → A: **Kept word for word** until their
  batch is summarized. The word-for-word history holds 8 to 15 messages and drops back to 8 after
  each summary, so no message is ever missing from the context.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Keep early decisions in a long conversation (Priority: P1)

As an on-call engineer in a long investigation, I want the assistant to still know what we decided,
what facts we found and what is still open, even after those messages are older than the recent
window. Then I don't have to restate early decisions (for example "we froze deploys in turn 3")
when the conversation gets long.

**Why this priority**: Today (feature 009) any message older than the most recent ones is simply
dropped from the context. In a long on-call session, the early decisions are exactly what gets lost.
A summary of what left the window is the core value of the feature.

**Independent Test**: Build a conversation where an early message records a decision, add enough
messages to push it out of the recent window and trigger a summary, then send a new message. Check
that the context given to the assistant contains the summary, that the summary came from the
messages that left the window, and that only the most recent messages are included word for word.

**Acceptance Scenarios**:

1. **Given** a conversation whose older messages have left the recent window and been summarized,
   **When** a new message is sent, **Then** the assistant receives the stored summary followed by
   the recent messages and the new message.
2. **Given** a conversation that is still short enough that no message has left the recent window,
   **When** a new message is sent, **Then** no summary is produced or used, and the context is
   the same as a plain history.
3. **Given** a summary is produced, **When** it is stored, **Then** it covers the decisions, facts
   and open items of the messages it summarizes, and fits in the 150-token budget (FR-005).

---

### User Story 2 - Summarize rarely, not on every request (Priority: P2)

As the OpsPilot operator, I want the summary to be rebuilt only when a full new batch of 8 messages
has left the recent window, merging that batch into the previous summary. Then summarization adds a
model call only now and then, instead of on every turn, and the summary keeps growing in content
without growing in size.

**Why this priority**: Summarizing costs a model call. Doing it on every request would add cost and
latency to every turn, which defeats the purpose of pruning the context. The merge keeps older
summarized content from being lost when a new batch is summarized.

**Independent Test**: Using a fake summarizer that counts its calls, drive a conversation through
many turns. Check that the summarizer is called only on the turns where 8 new messages have left
the window since the last summary, that each call receives the previous summary plus exactly the
new batch, and that no other turn calls it.

**Acceptance Scenarios**:

1. **Given** fewer than 8 messages have left the window since the last summary, **When** a turn
   runs, **Then** the summarizer is not called and the stored summary is reused unchanged.
2. **Given** 8 new messages have left the window since the last summary, **When** a turn runs,
   **Then** the summarizer is called once, with the previous summary (if any) and those 8 messages,
   and the merged result replaces the stored summary.
3. **Given** a turn where a summary was produced, **When** it completes, **Then** its trace includes
   one `summarize` event. A turn that reuses the stored summary has no `summarize` event.

---

### User Story 3 - Summaries survive restarts (Priority: P3)

As an on-call engineer, I want the summary to be stored with the conversation, so a restart neither
loses it nor forces it to be rebuilt.

**Why this priority**: The messages are already durable (feature 009). The summary must be too,
otherwise a restart would either drop the summarized context or force an expensive rebuild.

**Independent Test**: Produce a summary, reopen the storage, send a new message, and check that the
stored summary is used without calling the summarizer.

**Acceptance Scenarios**:

1. **Given** a stored summary, **When** the application restarts with the same storage and a new
   message is sent, **Then** the same summary is used and the summarizer is not called (unless a new
   batch of 8 has left the window).

### Edge Cases

- **Summarizer failure or timeout**: the turn still succeeds. The previous summary (or none) is
  used, nothing is stored, no `summarize` event is added, and the same batch is tried again on the
  next turn. The failure is logged without conversation content. Until a summary succeeds, the
  unsummarized messages stay in the word-for-word history (FR-001), so it can briefly exceed 15
  messages, but nothing is lost.
- **Summary too long**: a summary longer than the 150-token budget is cut to fit before it is
  stored, so the stored summary never exceeds the budget.
- **Empty summary**: an empty or blank result from the summarizer counts as a failure (see above);
  it never replaces a good previous summary.
- **Aborted turn**: if the HTTP deadline fires after a summary was produced, the turn stores no
  messages (feature 009). The summary may still be stored, because it only covers messages that
  were already stored before this turn.
- **Concurrent turns on one conversation**: a summary update never moves backward. A summary that
  covers fewer messages than the stored one is discarded, so the same batch is not summarized
  into the summary twice.
- **Reflection, strategies and memories**: summarization works the same with ReAct,
  Plan-and-Execute and with `reflect: true`, and alongside recalled memories (feature 010).
- **Learning reflector** (feature 011): unaffected; it still reflects only on the raw user message.
- **Privacy**: the summary is stored only for its conversation, and is not logged. Metrics carry only
  numbers.
- **Arena, benchmark and MCP server**: they stay stateless and unaffected.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The recent window MUST be the 8 most recent stored messages of the conversation,
  replacing the 12-message window of feature 009. Every stored message that is not covered by the
  summary MUST be given to the assistant word for word: the 8 in the window plus any messages that
  have left it but whose batch is not summarized yet (at most 7 while summarization succeeds). No
  message is ever left out of both the summary and the word-for-word history.
- **FR-002**: The system MUST store at most one current summary per conversation, durably, in the
  same local storage and with the same rules as the conversation store (idempotent schema setup,
  parameterized queries only, always tied to an existing conversation). The summary MUST record
  how many of the conversation's oldest messages it covers.
- **FR-003**: A new summary MUST be produced only when at least 8 messages have left the recent
  window and are not yet covered by the stored summary. It MUST then cover exactly the oldest 8 of
  those messages, so each summary call handles one batch of 8. It MUST NOT be produced on any other
  turn.
- **FR-004**: Producing a summary MUST merge the previous summary (when there is one) with the new
  batch into one new summary. The new summary replaces the previous one and covers all the messages
  the previous one covered plus the new batch.
- **FR-005**: The summary MUST keep the decisions, facts and open items of the conversation, and
  MUST fit in a budget of 150 tokens, measured with the estimation rule of feature 012 (characters
  divided by 4). A longer result MUST be cut to fit before it is stored.
- **FR-006**: When a conversation has a summary, the context given to the assistant MUST include it,
  clearly labelled as a summary of earlier conversation, in this order: recalled memories →
  summary → recent messages → new message. It MUST be added by composition, so ReAct,
  Plan-and-Execute and reflection need no summary-specific changes.
- **FR-007**: A turn that produces a summary MUST add one `summarize` event to its trace, carrying
  how many messages the new summary covers. A turn that does not produce a summary MUST NOT add one.
- **FR-008**: The summarizer's model call MUST be counted in the turn's `llmCalls`, and MUST NOT be
  the call that `promptTokens` measures (feature 012 keeps measuring the strategy's first call).
- **FR-009**: The `contextBreakdown` of feature 012 MUST gain a `summary` entry (0 when there is no
  summary), included in its `total`. `historyMessages` MUST keep counting only the messages given
  word for word.
- **FR-010**: Summarization MUST NOT fail a turn. On any summarizer error, timeout or blank result,
  the system MUST log the failure without conversation content, keep the previous summary, add no
  `summarize` event, and retry the same batch on a later turn.
- **FR-011**: A stored summary MUST never be replaced by one that covers fewer messages.
- **FR-012**: The `/chat` request contract MUST stay unchanged, and existing response fields MUST stay
  unchanged apart from the new trace event and breakdown entry. Conversations with no summary MUST
  behave exactly as before, apart from the smaller window.
- **FR-013**: Automated tests MUST cover the summary store, the trigger rule, the merge, the budget,
  the composition and the `summarize` event, using throwaway in-memory storage and a fake summarizer,
  with no network and no real model.

### Key Entities

- **Recent window**: the 8 most recent stored messages of a conversation. A message leaves it when
  newer messages push it out.
- **Word-for-word history**: every stored message not covered by the summary: the recent window
  plus any messages that left it and wait for their batch to be summarized.
- **Conversation summary**: the one current summary of a conversation. It has its text (at most
  150 estimated tokens), how many of the conversation's oldest messages it covers, and when it was
  last updated.
- **Summary batch**: the 8 oldest messages that have left the recent window and are not yet covered
  by the summary. It is merged into the summary in a single summarizer call.
- **Summarize event**: a trace entry recording that the turn produced a new summary and how many
  messages it now covers.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: In a 30-turn conversation with no summarizer failures, the summarizer is called
  exactly 6 times, on turns 9, 13, 17, 21, 25 and 29 (each completes a batch of 8 messages leaving
  the window), and on 0 other turns.
- **SC-002**: Every stored summary fits in 150 estimated tokens in 100% of checks, however long the
  conversation is.
- **SC-003**: A decision recorded in an early message is still present in the context of a later
  turn, through the summary, after that message has left the recent window (verified with the fake
  summarizer).
- **SC-004**: While summarization succeeds, the word-for-word history holds at most 15 messages
  (8 to 15 once the conversation is long enough), regardless of conversation length. Every stored
  message is in exactly one of the summary or the word-for-word history in 100% of checks.
- **SC-005**: A summarizer failure turns 0 successful turns into errors in the tests.
- **SC-006**: After a restart with the same storage, the stored summary is reused with 0 summarizer
  calls in 100% of restart checks.
- **SC-007**: The new tests run with zero network requests and zero real model calls, and never
  modify the developer's local database.

## Assumptions

- **Window size**: the request's "8 mensagens recentes" replaces the 12-message window of feature
  009. Like feature 009, it counts stored messages (user and assistant), so 8 messages are about 4
  exchanges.
- **When summarizing happens**: during the turn, before the strategy runs, so the new summary is
  already in that turn's context and its event is in that turn's trace. It does not run in the
  background.
- **Trigger timing**: since each completed turn stores 2 messages, a batch of 8 completes every 4
  turns once the conversation is long enough.
- **Budget rule**: "150 tokens" uses the same chars/4 estimate as feature 012 (about 600 characters).
  The summarizer is asked to stay within it, and the result is cut if it doesn't.
- **Summary language**: the summary is written in the conversation's language (Portuguese in
  practice), like the existing prompt blocks.
- **Summarizer model**: the summary uses the same configured model provider as the chat. Which model
  and the exact instructions are decided in `/speckit-plan`.
- **One summary, no history of summaries**: only the current summary is kept. Older versions are
  replaced, and the stored messages themselves are never deleted or changed.
- **Out of scope**: summarizing memories or tool results, user-visible summary endpoints, editing or
  deleting summaries, and summaries for the MCP server, arena and benchmark.
- **Implementation hints deferred to `/speckit-plan`**: a `conversation_summaries` table, a
  summarizer injected as a dependency, and a fake summarizer for tests.
