# Tasks: Persistent Conversation

**Input**: Design documents from `/specs/009-persistent-conversation/`

**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md),
[data-model.md](./data-model.md), [contracts/chat-conversation.md](./contracts/chat-conversation.md),
[quickstart.md](./quickstart.md)

**Tests**: These are required by the request (testes ":memory:" + fake), by spec FR-011 and SC-006,
and by constitution Principle III.

- Stores use `new SqliteConversationStore(":memory:")`, or a temporary file for the restart test.
- Strategies are fakes that record their inputs; reflection uses `FakeListChatModel`.
- **No test may call a model, use the network, or touch `data/opspilot.db`.**

**Organization**: Tasks are grouped by user story so each story can be implemented and verified on
its own.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: US1, US2 or US3 from spec.md
- Every task names its exact file path

---

## Phase 1: Setup

- [X] T001 Record the baseline before any change: run `node --import tsx --test "src/**/*.test.ts"`
  and `npm run typecheck`. Expected: 95 tests pass and the typecheck is clean. Also record
  `md5sum data/opspilot.db` so you can prove later that the tests never touched it.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: The conversation contract and the SQLite schema that every story depends on.

**⚠️ CRITICAL**: No user story work starts until this phase is complete.

- [X] T002 [P] Create `src/models/conversation-store.ts` and export:
  - `conversationRoleSchema = z.enum(["user", "assistant"])` and `type ConversationRole`;
  - `conversationMessageInputSchema = z.object({ role: conversationRoleSchema, content: z.string().trim().min(1) })`
    and `type ConversationMessageInput`;
  - `interface ConversationRecord { id: string; createdAt: Date }`;
  - `interface ConversationMessage { id: number; conversationId: string; role: ConversationRole; content: string; createdAt: Date }`;
  - `interface ConversationStore`, with these methods:
    - `create(): Promise<ConversationRecord>`;
    - `exists(id: string): Promise<boolean>`;
    - `append(id: string, ...messages: ConversationMessageInput[]): Promise<void>`;
    - `lastMessages(id: string, limit: number): Promise<ConversationMessage[]>`;
    - `close(): void`.
- [X] T003 Create `src/store/sqlite-conversation-store.ts` with the class
  `SqliteConversationStore implements ConversationStore`. Write the constructor and schema only; the
  methods come in T009.
  - **Path resolution** is identical to `SqliteOpsStore`: `constructor(path = process.env.OPSPILOT_DB ?? "data/opspilot.db")`.
    `":memory:"` is used unchanged. Any other path is resolved with `resolve()`, and its parent
    directory is created with `mkdirSync(..., { recursive: true })`.
  - **Schema**: `PRAGMA foreign_keys = ON`, then this idempotent DDL:
    - `CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, created_at TEXT NOT NULL)`;
    - `CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, role TEXT NOT NULL CHECK (role IN ('user','assistant')), content TEXT NOT NULL CHECK (length(content) > 0), created_at TEXT NOT NULL)`;
    - `CREATE INDEX IF NOT EXISTS messages_conversation_id_idx ON messages(conversation_id, id)`.
  - **Statements**: prepare `insertConversation`, `findConversation`, `insertMessage` and
    `lastMessagesStatement`, the last one being
    `SELECT … FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?`. Use no SQL
    concatenation.

**Checkpoint**: The schema is created by the constructor, and the typecheck passes.

---

## Phase 3: User Story 1 - Continue an on-call conversation across requests (Priority: P1) 🎯 MVP

**Goal**:
- `/chat` returns a `conversationId`.
- A follow-up with that id reaches the strategy with the earlier exchange composed into its input,
  and `historyMessages` reports how many messages were used.
- Successful turns are stored; failed or timed-out turns are not.

**Independent Test**: Two `/chat` requests through the HTTP app, using a fake strategy and a
`:memory:` conversation store. The second request carries the id from the first, and its strategy
input contains the first exchange.

### Tests for User Story 1 ⚠️ (write first, confirm they fail)

- [X] T004 [P] [US1] Create `src/store/sqlite-conversation-store.test.ts`, using `:memory:`.
  - `create()` returns an `id` that matches the UUID format and a `createdAt` `Date`.
  - `exists` returns `true` for that id and `false` for `crypto.randomUUID()`.
  - `append(id, { role: "user", content: "a" }, { role: "assistant", content: "b" })` followed by
    `lastMessages(id, 12)` returns `[user "a", assistant "b"]` in that order.
  - The following are rejected **with no rows written**:
    - an invalid role (`"system"`);
    - empty content (`"   "`);
    - a valid message combined with an invalid one in the same call, so nothing is partially written.
  - `append` to an unknown id is rejected and writes nothing.
  - `lastMessages(unknownId, 12)` returns `[]`.
- [X] T005 [P] [US1] Create `src/agents/conversation-history.test.ts`.
  - `composeInputWithHistory("oi", [])` returns exactly `"oi"`.
  - With the history `[user "Q1", assistant "A1"]` and the message `"Q2"`, it returns exactly
    `"Histórico recente da conversa (do mais antigo para o mais recente):\nUsuário: Q1\nAssistente: A1\n\nNova mensagem do usuário:\nQ2"`.
  - `withConversationHistory(fake, history)` calls `fake.run` with the composed `input` and passes
    `maxIterations` and `responseStyle` through unchanged. It returns the fake's result unchanged and
    keeps the `name` of the wrapped strategy.
- [X] T006 [P] [US1] Create `src/services/chat.test.ts`. Build it with
  `createChatService({ strategies: new Map([["react", fake]]), conversations: new SqliteConversationStore(":memory:") })`,
  where the fake strategy records every input and returns
  `{ answer: "resposta N", trace: [], metrics: { llmCalls: 1, latencyMs: 1 } }`. Cover:
  - **First turn, no id**: the result has a UUID `conversationId` and `metrics.historyMessages === 0`.
    The strategy input equals the raw message, and `lastMessages(id, 12)` then has 2 messages.
  - **Second turn with that id**: `historyMessages === 2`, the strategy input contains `Usuário: <msg1>`
    and `Assistente: resposta 1`, and the stored count is 4.
  - **Unknown id**: `run` rejects with `ConversationNotFoundError`, which carries `conversationId`. The
    strategy is never called, and no conversation is created.
  - **Strategy throws**: nothing is appended. For a turn with no id, no conversation is created either.
  - **`{ signal }` aborted before the strategy resolves**: nothing is appended.
  - **`reflect: true`** with `reflectionOptions: { modelFactory: () => new FakeListChatModel({ responses: [JSON.stringify({ approved: true, feedback: "" })] }) }`:
    exactly 2 messages are stored, and the assistant message equals the final `answer`.
- [X] T007 [P] [US1] Update `src/http/server.test.ts`.
  - Every existing `createChatService({ strategies, ... })` call also gets
    `conversations: new SqliteConversationStore(":memory:")`.
  - Every fake `chatService.run` result also returns `conversationId: crypto.randomUUID()` and
    `metrics.historyMessages: 0`.
  - Add a continuity test: POST `/chat` `{ message: "primeira" }`, then POST again with the returned
    `conversationId`. Both responses are 200 and carry the same `conversationId`; the second has
    `metrics.historyMessages === 2`; and the second strategy input contains `Usuário: primeira`.
  - Add a timeout test: create a conversation and start a fake strategy that resolves after the
    deadline, with `timeoutMs: 50`. The response is 504. After the strategy finally resolves, assert
    `lastMessages(id, 12)` is still `[]`.

### Implementation for User Story 1

- [X] T008 [US1] Implement `src/agents/conversation-history.ts`:
  - `composeInputWithHistory(message: string, history: readonly ConversationMessage[]): string`, a
    pure function. With an empty history it returns `message`. Otherwise it returns the header line,
    one `Usuário: …` or `Assistente: …` line per message, a blank line, `Nova mensagem do usuário:`,
    and the message, in exactly the format of T005.
  - `withConversationHistory(strategy, history): ReasoningStrategy`, which keeps `strategy.name` and
    whose `run(input)` calls `strategy.run({ ...input, input: composeInputWithHistory(input.input, history) })`.
- [X] T009 [US1] Implement the methods of `SqliteConversationStore` in
  `src/store/sqlite-conversation-store.ts`:
  - **`create()`**: insert `crypto.randomUUID()` with the ISO `created_at`.
  - **`exists(id)`**: `findConversation.get(id) !== undefined`.
  - **`append(id, ...messages)`**:
    1. Validate every message with `conversationMessageInputSchema.parse` **before** `BEGIN`.
    2. `BEGIN`, insert each message in argument order with the same ISO timestamp, then `COMMIT`;
       `ROLLBACK` and rethrow on error.
    3. An unknown id fails through the foreign key.
  - **`lastMessages(id, limit)`**: run `lastMessagesStatement.all(id, limit)`, `.reverse()` the rows,
    and map them to `ConversationMessage` with `createdAt: new Date(...)`.
  - **`close()`**: close the database.
- [X] T010 [US1] Update `src/services/chat.ts`:
  - export `HISTORY_LIMIT = 12` and `class ConversationNotFoundError extends Error { readonly conversationId }`;
  - add `conversationId?: string` to `ChatRequest`;
  - define `ChatResult` as `ReasoningResult & { conversationId: string; metrics: ReasoningMetrics & { historyMessages: number } }`;
  - add a **required** `conversations: ConversationStore` to `ChatServiceDependencies`.

  `run(request, options: { signal?: AbortSignal } = {})`:
  1. If `conversationId` is given and `!exists`, throw `ConversationNotFoundError`.
  2. Load `history = conversationId ? lastMessages(conversationId, HISTORY_LIMIT) : []`.
  3. Compose `withConversationHistory(reflect ? withReflection(base, reflectionOptions) : base, history)`
     and run it, with the same `maxIterations: 10` and `responseStyle: "structured"` as today.
  4. If `options.signal?.aborted`, return the result without persisting anything.
  5. Otherwise, use `id = conversationId ?? (await create()).id`, then
     `append(id, { role: "user", content: request.message }, { role: "assistant", content: result.answer })`.
     A new conversation is created only after a successful turn, so failures leave no empty
     conversations.
  6. Return `{ ...result, conversationId: id, metrics: { ...result.metrics, historyMessages: history.length } }`.
- [X] T011 [US1] Update `src/http/server.ts`:
  - add `conversationId: z.uuid().optional()` to `chatRequestSchema`;
  - add `conversationId: z.uuid()` to `chatResultSchema`, and
    `historyMessages: z.number().int().min(0).max(12)` to its `metrics`;
  - include `conversationId` in the 200 body, keeping `answer`, `trace` and `metrics`;
  - change `runWithDeadline` so it creates an `AbortController`, aborts it when the deadline fires,
    and calls `options.chatService.run(parsed.data, { signal })`;
  - widen the `ChatAppOptions.chatService.run` type to `(request, options?: { signal?: AbortSignal })`.
- [X] T012 [US1] Update `src/index.ts`:
  - create `const conversations = new SqliteConversationStore()` next to `SqliteOpsStore`, using the
    same `OPSPILOT_DB` resolution;
  - pass it to `createChatService({ strategies, conversations })`;
  - call `conversations.close()` on every path where `store.close()` is called today (startup failure
    and shutdown).

**Checkpoint**: T004–T007 pass. Two-turn continuity works through `/chat` with fakes.

---

## Phase 4: User Story 2 - Keep the context bounded (Priority: P2)

**Goal**: Only the 12 most recent stored messages are used as context, oldest first.
`historyMessages` reports the exact count used.

**Independent Test**: Store 20 messages, send a turn, and verify that exactly the last 12 reach the
strategy, in chronological order.

### Tests for User Story 2 ⚠️ (write first, confirm they fail)

- [X] T013 [US2] In `src/store/sqlite-conversation-store.test.ts`:
  - append 20 messages `m1…m20`, alternating `user` and `assistant`;
  - assert `lastMessages(id, 12)` returns exactly `m9…m20` in that order;
  - assert `lastMessages(id, 50)` returns all 20;
  - assert `lastMessages(id, 0)` and `lastMessages(id, -1)` reject, because `limit` must be a
    positive integer.
- [X] T014 [US2] In `src/services/chat.test.ts`, test two conversations.
  - **20 stored messages, then a turn**:
    - `historyMessages === 12`;
    - the strategy input contains `m9` and `m20` but not `m8` or `m1`;
    - `m9` appears before `m20` in the input.
  - **5 stored messages, then a turn**: `historyMessages === 5`, and all 5 appear in the input.

### Implementation for User Story 2

- [X] T015 [US2] In `src/store/sqlite-conversation-store.ts`, validate `limit` at the top of
  `lastMessages` with `z.number().int().positive().parse(limit)`. In `src/services/chat.ts`, make
  sure history is loaded only through `HISTORY_LIMIT`, with no other literal `12`.

**Checkpoint**: T013–T014 pass. The context never exceeds 12 messages (SC-002).

---

## Phase 5: User Story 3 - Survive restarts (Priority: P3)

**Goal**:
- Conversations survive a restart with the same storage.
- An unknown id is rejected with 404 and a malformed id with 400, and neither stores anything.

**Independent Test**:
1. Append messages to a temporary database file and close the store.
2. Reopen the file and read the same messages.
3. Through HTTP, check that an unknown UUID returns 404 and a malformed id returns 400.

### Tests for User Story 3 ⚠️ (write first, confirm they fail)

- [X] T016 [US3] In `src/store/sqlite-conversation-store.test.ts`:
  1. Create a temporary directory with `mkdtempSync(join(tmpdir(), "opspilot-conv-"))` and open
     `ops.db` inside it.
  2. `create` a conversation, append 4 messages, and `close()`.
  3. Reopen with a new `SqliteConversationStore(path)`.
  4. Assert `exists` is `true`, `lastMessages(id, 12)` returns the same 4 messages in order, and
     constructing the store a third time does not fail, which shows the DDL is idempotent.
  5. Remove the directory in `finally`.
- [X] T017 [US3] In `src/http/server.test.ts`:
  - **Malformed id**: POST `{ message: "x", conversationId: "not-a-uuid" }` returns 400 with `issues`.
  - **Unknown id**: POST `{ message: "x", conversationId: crypto.randomUUID() }` returns 404 with body
    `{ error: "Conversation not found", conversationId: <that id> }`. The fake strategy was never
    called.

### Implementation for User Story 3

- [X] T018 [US3] In the `errorHandler` of `src/http/server.ts`, map `ConversationNotFoundError` to
  `response.status(404).json({ error: "Conversation not found", conversationId: error.conversationId })`.
  Place it before the generic 500 branch, and import the error from `../services/chat.ts`.

**Checkpoint**: T016–T017 pass. State survives a restart, and unknown or malformed ids are rejected.

---

## Phase 6: Polish & Cross-Cutting Concerns

- [X] T019 Run `node --import tsx --test "src/**/*.test.ts"` and `npm run typecheck`. Expected: the
  baseline from T001 plus all new tests pass, and the typecheck is clean. Confirm that `md5sum
  data/opspilot.db` matches the value recorded in T001.
- [X] T020 Optional manual check from quickstart §2–§3, which uses the real model: run two turns
  through `npm run dev` with the same `conversationId`, restart, then run a third turn. Expect
  `historyMessages` of 0, then 2, then 4. Record the observed results in
  `specs/009-persistent-conversation/quickstart.md`, and note that the conversation is stored in the
  local `data/opspilot.db`.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (T001)**: none.
- **Foundational (T002, T003)**: T003 imports types from T002, so T002 comes first. Together they
  block every story.
- **US1 (T004–T012)**: depends on Foundational. This is the MVP.
- **US2 (T013–T015)**: depends on T009 and T010, because it extends the same store and service.
- **US3 (T016–T018)**: T016 depends on T009, and T017/T018 depend on T011. US3 is independent of
  US2.
- **Polish (T019, T020)**: after all stories.

### Within Each User Story

- Tests are written first and must fail before implementation.
- The order is store → decorator → service → HTTP → composition root (T009 → T008 → T010 → T011 →
  T012). T008 and T009 touch different files and can be done in either order.
- These tasks share a file and therefore run in order:
  - `sqlite-conversation-store.test.ts`: T004 → T013 → T016;
  - `chat.test.ts`: T006 → T014;
  - `server.test.ts`: T007 → T017;
  - `server.ts`: T011 → T018;
  - `sqlite-conversation-store.ts`: T003 → T009 → T015;
  - `chat.ts`: T010 → T015.

### Parallel Opportunities

- T004, T005, T006 and T007 are four different test files and can be written together.
- After T002, T003 and the US1 tests, T008 (decorator) and T009 (store methods) can proceed in
  parallel.
- After US1, US3's T016 (store file) and T017 (HTTP) can be done alongside US2's tasks in other
  files.

---

## Parallel Example: User Story 1

```text
Task: "Store contract tests in src/store/sqlite-conversation-store.test.ts"   (T004)
Task: "Composition tests in src/agents/conversation-history.test.ts"         (T005)
Task: "Chat service tests in src/services/chat.test.ts"                      (T006)
Task: "HTTP continuity + timeout tests in src/http/server.test.ts"           (T007)
```

## Parallel Example: User Story 2

```text
Task: "20-message window test in src/store/sqlite-conversation-store.test.ts" (T013)
Task: "12-message composition test in src/services/chat.test.ts"              (T014)
```

## Parallel Example: User Story 3

```text
Task: "Reopen-from-file test in src/store/sqlite-conversation-store.test.ts"  (T016)
Task: "400/404 HTTP tests in src/http/server.test.ts"                         (T017)
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Phase 1, then Phase 2.
2. Phase 3 (T004–T012): `/chat` follow-ups remember the previous turns, and failed or timed-out
   turns are not stored.
3. **Stop and validate**: run the tests, and optionally run the two-turn manual check.

### Incremental Delivery

1. US1: conversational `/chat` (MVP).
2. US2: bounded 12-message window.
3. US3: restart durability and explicit 404/400 handling.
4. Polish: full validation and the manual run.

## Notes

- Do not change `react.ts`, `plan-and-execute.ts` or `reflection.ts` (FR-006). History enters only
  through `withConversationHistory`.
- Known limitation (research R4): the Plan-and-Execute `sev<N>` guard scans the composed input. Do
  not "fix" it in this feature.
- Prepared statements only; no SQL concatenation; `data/` stays ignored.
- Commit after each phase checkpoint.
