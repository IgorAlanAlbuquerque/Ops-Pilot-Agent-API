---

description: "Task list for feature 013: History Summarization"
---

# Tasks: History Summarization

**Input**: Design documents from `/specs/013-history-summarization/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/history-summary.md, quickstart.md

**Tests**: Required. FR-013 asks for them, and constitution III makes them part of the delivery.
They use `node:test` via `tsx`, `SqliteConversationStore(":memory:")` and the fake summarizer. They
make no network calls and no real model calls. Within each story, write the tests first and confirm
they fail.

**Organization**: Tasks are grouped by user story so that each story can be built and tested on its
own.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: The user story the task belongs to (US1, US2, US3)

## Path Conventions

This is a single project. The sources are in `src/`, and each test sits next to its module as
`*.test.ts`.

---

## Phase 1: Setup

**Purpose**: Confirm a green baseline before the changes. No new packages are needed (plan:
Technical Context).

- [X] T001 Run `npm run typecheck` and `npm run test` at the repository root and confirm both pass
  on `main` before any change.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: The shared types, the token helper, the summary storage and the summarizer contract
and fake. Every story depends on them. When this phase ends, the existing behavior is unchanged and
the build is green.

**⚠️ CRITICAL**: No user story work can begin until this phase is complete.

- [X] T002 [P] Add `truncateToTokens(text, maxTokens)` to `src/context/tokens.ts`, following
  research R5:
  1. Trim the text.
  2. If `estimateTokens(text) <= maxTokens`, return it unchanged.
  3. Otherwise keep the first `maxTokens * 4 − 1` code points, cut back to the last whitespace when
     there is one in the final 20%, and append `…`.

  The result MUST always satisfy `estimateTokens(result) <= maxTokens`.

  In the same file, add `summary: number` to `ContextBreakdown`, placed between `memories` and
  `history`. `ContextSources` gets it automatically. `buildContextBreakdown` MUST include it in
  `total`.
- [X] T003 [P] Add tests to `src/context/tokens.test.ts`:
  - `truncateToTokens` returns text under the budget unchanged (only trimmed).
  - Text over the budget comes back with `estimateTokens <= 150`, ends with `…`, and is cut at a
    word boundary.
  - Accented and emoji text is counted by code points.
  - Empty text gives `""`.

  Also update the existing `buildContextBreakdown labels the estimate and totals the entries` test
  so that it includes `summary` in the parts and in `total`.
- [X] T004 [P] Add `SummarizeTraceEvent` to `src/agents/types.ts`:

  ```ts
  { type: "summarize"; coveredMessages: number; summarizedMessages: number; content: string }
  ```

  Add a doc comment saying it is a chat-level event that strategies never emit. Do NOT add it to
  `TraceEvent` or `ReasoningTraceEvent` (research R7), so `src/arena.ts` stays unchanged.
- [X] T005 Keep the build green after T002:
  - In `src/services/chat.ts`, initialize `sources.summary = 0` in `contextBreakdownFor`.
  - In `src/http/server.ts`, add `summary: z.number().int().nonnegative()` to the
    `contextBreakdown` schema.
  - In `src/http/server.test.ts`, add `summary` to every literal breakdown, including the one near
    line 104 and `validBreakdown`, so that they match the new `total`.

  Depends on T002.
- [X] T006 [P] Extend `src/models/conversation-store.ts`:
  - Export the `ConversationSummary` interface: `conversationId`, `content`, `coveredCount`,
    `coveredUntilMessageId`, `updatedAt: Date`.
  - Export `conversationSummaryInputSchema` (Zod) with these rules, quoted from data-model.md:
    - `content`: "`string`, trimmed, min 1, and `estimateTokens(content) <= SUMMARY_TOKEN_BUDGET`";
    - `coveredCount`: "positive integer";
    - `coveredUntilMessageId`: "positive integer".

    Define and export `SUMMARY_TOKEN_BUDGET = 150` in this file, so the model layer never imports
    from `src/agents/`. Check the budget with a `.refine` that uses `estimateTokens` from
    `src/context/tokens.ts`.
  - Export `ConversationSummaryInput`.
  - Add three methods to `ConversationStore`, documented as in contracts/history-summary.md:
    - `summary(id): Promise<ConversationSummary | null>`;
    - `messagesAfter(id, afterMessageId): Promise<ConversationMessage[]>`, oldest first, `[]` for
      an unknown conversation;
    - `saveSummary(id, input): Promise<boolean>`.
- [X] T007 Implement the store side in `src/store/sqlite-conversation-store.ts`.

  Add to the existing `db.exec` DDL the table from data-model.md, verbatim:

  ```sql
  CREATE TABLE IF NOT EXISTS conversation_summaries (
    conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
    content TEXT NOT NULL CHECK (length(content) > 0),
    covered_count INTEGER NOT NULL CHECK (covered_count > 0),
    covered_until_message_id INTEGER NOT NULL CHECK (covered_until_message_id > 0),
    updated_at TEXT NOT NULL
  );
  ```

  Add three prepared statements:
  - **summary**: `SELECT conversation_id, content, covered_count, covered_until_message_id,
    updated_at FROM conversation_summaries WHERE conversation_id = ?`.
  - **messagesAfter**: `SELECT id, conversation_id, role, content, created_at FROM messages WHERE
    conversation_id = ? AND id > ? ORDER BY id ASC`. Validate `afterMessageId` with
    `z.number().int().nonnegative()`.
  - **saveSummary**: the guarded upsert from data-model.md,
    `… ON CONFLICT(conversation_id) DO UPDATE SET … WHERE excluded.covered_count >
    conversation_summaries.covered_count`. Parse the input with `conversationSummaryInputSchema`
    before writing, and return `result.changes > 0`.

  No SQL concatenation. Depends on T006.
- [X] T008 Add tests to `src/store/sqlite-conversation-store.test.ts`, all on `:memory:`:
  - **Fresh store**: `summary` returns `null` for a new or unknown conversation, and
    `messagesAfter` of an unknown conversation is `[]`.
  - **Cursor**: `messagesAfter(id, 0)` returns all messages oldest first, and
    `messagesAfter(id, <3rd id>)` returns only the later ones.
  - **Guarded upsert**: `saveSummary` inserts and then replaces with a larger `coveredCount`
    (returns `true`). It refuses an equal or smaller `coveredCount` (returns `false`, row
    unchanged).
  - **Validation**: blank content, over-budget content and non-positive counts are rejected by Zod
    before anything is written.
  - **Idempotent DDL**: constructing a second store on the same file database does not throw.

  Depends on T007.
- [X] T009 [P] Create the summarizer contract and fake:
  - Create `src/agents/history-summarizer.ts` with only the exported types for now:

    ```ts
    SummarizeInput { previous: string | null; messages: readonly ConversationMessage[] }
    HistorySummarizer { summarize(input, options?: { signal?: AbortSignal }): Promise<string> }
    ```

  - Create `src/agents/fake-summarizer.ts`, test-only like `src/memory/fake-embedder.ts`, with a
    header comment saying production code never imports it. It exports
    `createFakeSummarizer({ fail?, respond? })`, which returns a `FakeSummarizer` whose `calls`
    array records every input in order.
    - Default output: `previous` (when present) followed by one `role: content` entry per
      message, all joined with `" | "`.
    - `fail: true` (or `(call) => boolean`) makes it throw `new Error("fake summarizer failure")`.
    - `respond` overrides the output.

**Checkpoint**: The store, the tokens helper, the types and the fake are ready, and
`npm run test` and `npm run typecheck` are green with the behavior unchanged.

---

## Phase 3: User Story 1 - Keep early decisions in a long conversation (Priority: P1) 🎯 MVP

**Goal**: Messages that leave the 8-message window are folded into a persisted summary, which goes
into the context in the order memories → summary → recent messages → new message.

**Independent Test**: Seed a conversation whose early message records a decision ("congelar
deploys"), then push it out of the window so that a summary is produced. Send a new message.

- The strategy input contains the summary block with the decision.
- Only the unsummarized messages appear word for word.
- A short conversation gets no summary.

### Tests for User Story 1 ⚠️

> Write these first and confirm they fail.

- [X] T010 [P] [US1] Create `src/agents/conversation-summary.test.ts` with these tests:
  - **`planHistory` below the threshold**: for 0, 5, 8 and 15 unsummarized messages it returns
    `batch: null` and all messages as `verbatim`.
  - **`planHistory` at the threshold**: for 16 messages it returns the oldest 8 as `batch` and the
    other 8 as `verbatim`; for 20 messages, 8 as `batch` and 12 as `verbatim`.
  - **No message dropped**: `batch` and `verbatim` together always equal the input, in order.
  - **`formatSummaryBlock`**: `null` gives `""`, and a text gives the labelled block.
  - **`composeInputWithSummary`**: a `null` summary returns the input unchanged. A text places the
    block before the input.
  - **`withConversationSummary`**: the wrapped strategy receives the composed input and keeps its
    `name`.
- [X] T011 [P] [US1] Add tests to `src/agents/history-summarizer.test.ts`, using a capturing
  `FakeListChatModel` like the `CapturingModel` in `src/memory/learning-reflector.test.ts`:
  - `createHistorySummarizer({ modelFactory })` sends one system and one user message.
  - The user message contains the previous summary (or `(nenhum)`) and the batch as `Usuário:` /
    `Assistente:` lines, oldest first.
  - It returns the model's text, trimmed.
  - The model is created once across calls.
- [X] T012 [US1] Add tests to `src/services/chat.test.ts`, wiring `createFakeSummarizer()` into
  `createChatService`:
  - **Decision kept**: seed 16 messages, `m1` = "decisão: congelar deploys". One turn makes the
    fake get called once with the first 8 messages. A row is stored with `coveredCount` 8. The
    strategy input contains the summary block with "congelar deploys", followed by the history
    block holding exactly `m9`…`m16`. `historyMessages` is 8, and `m1`…`m8` don't appear as
    history lines. Covers SC-003.
  - **Short conversation**: a conversation with 5 or 12 messages gets 0 summarizer calls, the
    strategy input has no summary block, all messages are word for word, and
    `contextBreakdown.summary` is 0.
  - **Order with memories**: with `userId` and a recalled memory, the order is memories block →
    summary block → history block → message. Reuse the memory test setup.
  - **Breakdown**: `contextBreakdown.summary` equals
    `estimateTokens(formatSummaryBlock(summary))` and is included in `total`.
  - **No summarizer**: without a summarizer dependency, a 20-message conversation sends only the
    last 8 messages and stores no summary (research R8).

  Replace the existing test `only the 12 most recent stored messages are sent, oldest first` (near
  line 191) with this no-summarizer window test, which drops the `HISTORY_LIMIT` assertion.

### Implementation for User Story 1

- [X] T013 [P] [US1] Create `src/agents/conversation-summary.ts`:
  - Export the constants `RECENT_WINDOW = 8` and `SUMMARY_BATCH = 8`, and re-export
    `SUMMARY_TOKEN_BUDGET` from `src/models/conversation-store.ts` (T006).
  - Export a pure `planHistory(unsummarized, { window = RECENT_WINDOW, batch = SUMMARY_BATCH })`,
    following data-model.md: when `unsummarized.length − window ≥ batch`, `batch` is the oldest
    `batch` messages and `verbatim` is the rest; otherwise `batch` is `null` and `verbatim` is all
    of them.
  - Export a pure `formatSummaryBlock(summary)`: `""` for `null`, otherwise
    `"Resumo da conversa anterior (mensagens mais antigas, já resumidas):\n" + summary`.
  - Export a pure `composeInputWithSummary(input, summary)`: the block, then a blank line, then
    the input.
  - Export the decorator `withConversationSummary(strategy, summary)`, mirroring
    `withConversationHistory` in `src/agents/conversation-history.ts`.
- [X] T014 [US1] Implement `createHistorySummarizer({ modelFactory?, timeoutMs = 30_000 })` in
  `src/agents/history-summarizer.ts`, following research R4:
  - Create the model lazily, once, with `modelFactory ?? createModel`.
  - Use the Portuguese system prompt: merge the previous summary with the new messages; keep
    decisions, confirmed facts (services, incident ids, times) and open items; drop greetings and
    noise; invent nothing; never copy credentials; answer only with the summary, at most about 600
    characters, as `Decisões: …; Fatos: …; Pendências: …`.
  - Build the user message as `Resumo anterior:\n<previous or (nenhum)>\n\nNovas mensagens (da
    mais antiga para a mais recente):\n<Usuário|Assistente>: <content>…`.
  - Call `model.invoke(messages, { signal: AbortSignal.any([options.signal,
    AbortSignal.timeout(timeoutMs)].filter(Boolean)) })`.
  - Return the text trimmed, extracted with `lastText` from `src/agents/trace.ts`.

  It never logs content. Depends on T009.
- [X] T015 [US1] Rework `src/services/chat.ts`:
  - Remove `HISTORY_LIMIT`.
  - Add an optional `summarizer?: HistorySummarizer` to `ChatServiceDependencies`.
  - In `run`, after the conversation check:
    1. Load `summary = await conversations.summary(id)` and
       `unsummarized = await conversations.messagesAfter(id, summary?.coveredUntilMessageId ?? 0)`.
       A new conversation gets `null` and `[]`.
    2. Without a summarizer, `verbatim` is `unsummarized.slice(-RECENT_WINDOW)`. Otherwise run
       `planHistory(unsummarized)`.
    3. When `plan.batch` is set, call `summarizer.summarize({ previous: summary?.content ?? null,
       messages: plan.batch }, { signal })`.
    4. Fit the result with `truncateToTokens(…, SUMMARY_TOKEN_BUDGET)`.
    5. Call `saveSummary(id, { content, coveredCount: (summary?.coveredCount ?? 0) + batch.length,
       coveredUntilMessageId: batch.at(-1).id })`.
    6. Use the new summary, with `plan.verbatim` as the history.
  - Compose `withConversationHistory(withConversationSummary(withRecalledMemories(core, recalled),
    summaryText), verbatim)`.
  - Set `historyMessages` to `verbatim.length`.
  - Pass the summary text into `contextBreakdownFor` and set
    `sources.summary = estimateTokens(formatSummaryBlock(summaryText))`.

  Depends on T013 and T007.
- [X] T016 [US1] In `src/http/server.ts`, drop the `HISTORY_LIMIT` import and change
  `historyMessages` to `z.number().int().nonnegative()`. In `src/index.ts`, pass
  `summarizer: createHistorySummarizer()` to `createChatService`. Depends on T014 and T015.
- [X] T017 [US1] Run `npm run typecheck` and `npm run test`. T010–T012 pass, and the existing chat,
  memory and metrics tests stay green.

**Checkpoint**: Long conversations carry a persisted summary of what left the window. This is the
MVP.

---

## Phase 4: User Story 2 - Summarize rarely, not on every request (Priority: P2)

**Goal**: The summary is rebuilt only when a full new batch of 8 messages has left the window,
merging the previous summary. Each such turn records a `summarize` event and counts the call.
Failures and races never fail the turn or move the summary backward.

**Independent Test**: Drive 30 turns with the fake summarizer. It is called exactly on turns 9, 13,
17, 21, 25 and 29, each time with the previous summary and 8 new messages, and only those turns
have a `summarize` event.

### Tests for User Story 2 ⚠️

- [X] T018 [US2] Add tests to `src/services/chat.test.ts` with the fake summarizer:
  - **Cadence (SC-001)**: 30 sequential turns on one conversation, using a strategy that returns a
    fixed answer. `fake.calls.length` is 6 and the calls happen on turns 9, 13, 17, 21, 25 and 29.
    `historyMessages` follows 0, 2, …, 14, 8, 10, 12, 14, 8, …
  - **Partition (SC-004)**: on every turn, the stored `coveredCount` plus `historyMessages` equals
    the number of messages stored before the turn.
  - **Merge (FR-004)**: the second call's `previous` equals the content stored by the first call,
    and its `messages` are messages 9–16 of the conversation.
  - **Event (FR-007)**: only the batch turns have a trace whose first entry is
    `{ type: "summarize", coveredMessages: 8k, summarizedMessages: 8, content }`, and `content`
    equals the stored text. Other turns have no `summarize` event.
  - **`llmCalls` (FR-008)**: on a batch turn, `llmCalls` is the strategy's count + 1, and
    `promptTokens` is still the strategy's value.
  - **Budget (FR-005, SC-002)**: a `respond` that returns 2000 characters leads to a stored
    `content` with `estimateTokens <= 150`, and the event carries the cut text.
- [X] T019 [US2] Add failure and race tests to `src/services/chat.test.ts` (FR-010, FR-011,
  SC-005):
  - **Throwing summarizer** (`fail: true`): the turn succeeds and nothing is saved. There is no
    `summarize` event, but `llmCalls` is still +1. All unsummarized messages, 16 in the test, are
    word for word. `console.error` is called with a message that holds no conversation content
    (stub `console.error`, as the existing recall-failure test does). The next turn with a healthy
    summarizer retries the same oldest 8 messages.
  - **Blank result** (`respond: () => "  "`): the same outcome as a throw.
  - **Lost race**: a store wrapper whose `saveSummary` returns `false` after another
    `saveSummary` with a larger `coveredCount` was applied. The turn uses the reloaded summary and
    `messagesAfter`, and adds no event.
- [X] T020 [P] [US2] Add tests to `src/http/server.test.ts`:
  - A service result whose trace starts with a valid `summarize` event is returned unchanged
    (200).
  - A malformed `summarize` event (for example `coveredMessages: 0` or empty `content`) gives
    500, matching the existing invalid-breakdown test.
  - `historyMessages: 15` is accepted.

### Implementation for User Story 2

- [X] T021 [US2] Extend `src/services/chat.ts` for US2:
  - **Call count**: add 1 to `llmCalls` for every summarizer attempt.
  - **Failure**: wrap the summarize → truncate → save step in try/catch. On a throw, or on a blank
    result after trim, call `console.error("History summarization failed.", error)` with no
    content, keep the previous summary, use all `unsummarized` messages as `verbatim`, and add no
    event.
  - **Lost race**: when `saveSummary` returns `false`, reload `summary` and `messagesAfter` and
    use them, with no event.
  - **Event**: on a successful save, prepend `{ type: "summarize", coveredMessages,
    summarizedMessages: batch.length, content }` to `result.trace`.

  Change `ChatResult` so that `trace` is `(ReasoningTraceEvent | SummarizeTraceEvent)[]`, by
  omitting `trace` from the extended `ReasoningResult`. Keep the `forget_preference` check working.
  Depends on T015 and T004.
- [X] T022 [US2] Add the `summarize` member to `traceEventSchema` in `src/http/server.ts`:

  ```ts
  z.object({ type: z.literal("summarize"), coveredMessages: z.number().int().positive(),
    summarizedMessages: z.number().int().positive(), content: z.string().min(1) })
  ```

  This follows contracts/history-summary.md.
- [X] T023 [US2] Run `npm run typecheck` and `npm run test`. T018–T020 pass.

**Checkpoint**: Summaries are rare, merged, visible in the trace, counted, and failure-safe.

---

## Phase 5: User Story 3 - Summaries survive restarts (Priority: P3)

**Goal**: A stored summary is reused after the application restarts, without a summarizer call.

**Independent Test**: Produce a summary on a file database, close and reopen the store, send one
more turn. There are 0 summarizer calls and `contextBreakdown.summary > 0`.

### Tests for User Story 3 ⚠️

- [X] T024 [P] [US3] Add a restart test to `src/store/sqlite-conversation-store.test.ts`. Use a
  file database in a temp directory (`mkdtempSync(join(tmpdir(), …))`, cleaned up in `finally`),
  never `data/`:
  1. Save a summary and close the store.
  2. Reopen a new `SqliteConversationStore` on the same path.
  3. `summary(id)` returns the same content, `coveredCount` and `coveredUntilMessageId`.
- [X] T025 [US3] Add a chat restart test to `src/services/chat.test.ts`. Use the same temp-file
  database:
  1. Run a batch turn with fake A, which stores a summary.
  2. Close the store and reopen it, then create a new chat service with fake B.
  3. Send one more turn.

  Expected: `fakeB.calls.length` is 0, there is no `summarize` event, the strategy input contains
  the stored summary block, and `contextBreakdown.summary > 0`. Covers SC-006.

### Implementation for User Story 3

- [X] T026 [US3] Fix whatever T024 and T025 expose. The persistence from T007 and the loading from
  T015 should already satisfy them. If not, fix those in `src/store/sqlite-conversation-store.ts`
  or `src/services/chat.ts`, then run `npm run test`.

**Checkpoint**: Summaries survive restarts.

---

## Phase 6: Polish & Cross-Cutting Concerns

- [X] T027 [P] Update `.github/copilot-instructions.md` (in Portuguese, like the rest of the file)
  with:
  - the 8-message window, plus unsummarized messages kept word for word (8–15);
  - the `conversation_summaries` table (one row per conversation, guarded upsert);
  - summarizing in batches of 8 that merge the previous summary, at most 150 tokens (chars/4);
  - the `summarize` trace event and `contextBreakdown.summary`;
  - the summarizer call counted in `llmCalls` but not in `promptTokens`;
  - summarizer failures never failing a turn;
  - `src/agents/fake-summarizer.ts` being for tests only.
- [X] T028 [P] Update the feature-012 metrics line in `.github/copilot-instructions.md` so that the
  `contextBreakdown` sources list includes `summary`.
- [X] T029 Review the privacy requirements:
  - grep the new code for `console.` calls and confirm none logs summary or message content;
  - confirm `src/agents/fake-summarizer.ts` is not imported by any non-test module (`grep -rn
    fake-summarizer src --include=*.ts`).
- [ ] T030 Run `npm run typecheck` and `npm run test`, then the manual checks in
  `specs/013-history-summarization/quickstart.md`, sections 2 and 3:
  - `bash scripts/conversa-longa.sh` shows `historyMessages` cycling 8 → 14 → 8 from turn 9;
  - a summary turn's `summarize` event has `content` ≤ 600 code points;
  - after a restart, the summary is reused.

  **Partially done**: `npm run typecheck` and `npm run test` pass (231 tests, 0 failures). The
  manual checks are still open: they need `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` and a running
  API, so the developer runs them.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: none.
- **Foundational (Phase 2)**: after T001. Blocks all stories.
  - T005 depends on T002.
  - T007 depends on T006, and T008 on T007.
  - T002, T003, T004, T006 and T009 touch different files ([P]).
- **US1 (Phase 3)**: after Phase 2.
- **US2 (Phase 4)**: after US1, because it extends the summarize step in `chat.ts` that T015
  creates.
- **US3 (Phase 5)**: after US1, because it needs T015's loading. It is independent of US2.
- **Polish (Phase 6)**: after the stories you want to ship.

### Within Each User Story

- Tests first, failing.
- In US1, the pure module (T013) and the summarizer (T014) come before the chat rework (T015),
  then the wiring (T016).
- In US2, T021 comes before T022, and both after T018–T020 are written.

### Parallel Opportunities

- Phase 2: T002 ∥ T004 ∥ T006 ∥ T009. T003 can be written alongside T002.
- US1: T010 ∥ T011 (tests), then T013 ∥ T014 (different files).
- US2: T020 (server tests) ∥ T018/T019 (chat tests).
- US3: T024 ∥ US2 work.
- Polish: T027 ∥ T028.

## Parallel Example: User Story 1

```bash
# Tests, in different files:
Task: "T010 planHistory / formatSummaryBlock / decorator tests in src/agents/conversation-summary.test.ts"
Task: "T011 Real summarizer prompt tests in src/agents/history-summarizer.test.ts"

# Implementation, in different files:
Task: "T013 conversation-summary.ts (constants, planHistory, block, decorator)"
Task: "T014 createHistorySummarizer in src/agents/history-summarizer.ts"
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Phase 1 → Phase 2 (green build, behavior unchanged).
2. Phase 3 (US1): the summary is produced, persisted and composed into the context.
3. **Stop and validate**: T017, plus the quickstart's manual check that the turn-3 decision
   survives.

### Incremental Delivery

1. US1: a persisted summary in the context (MVP).
2. US2: cadence proven, the `summarize` event, `llmCalls`, failure safety and the race guard.
3. US3: restart reuse proven.
4. Polish: agent guidance and the privacy review.

---

## Notes

- Each story must leave `npm run test` and `npm run typecheck` green (constitution III).
- Commit after each phase. Keep the commits focused (constitution V), for example `feat(store):
  conversation_summaries`, `feat(chat): history summarization`, `docs: copilot instructions`.
- Tests never touch `data/opspilot.db`; use `:memory:` or a temp directory.
