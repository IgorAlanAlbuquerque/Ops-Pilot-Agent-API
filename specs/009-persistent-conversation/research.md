# Research: Persistent Conversation

**Feature**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md) | **Date**: 2026-11-28

## R1. Store contract and placement

- **Decision**:
  - Define the contract in `src/models/conversation-store.ts`:

    ```text
    ConversationStore {
      create(): Promise<ConversationRecord>
      exists(id): Promise<boolean>
      append(id, ...messages): Promise<void>
      lastMessages(id, limit): Promise<ConversationMessage[]>
      close(): void
    }
    ```

  - Implement it in `src/store/sqlite-conversation-store.ts` as `SqliteConversationStore`, built the
    same way as `SqliteOpsStore`.
- **Rationale**:
  - This matches the requested shape (`create`, `append`, `lastMessages`) and the existing
    model/store split (`ops-store.ts` → `sqlite-ops-store.ts`).
  - `exists` is needed to reject unknown ids before running the assistant (FR-009) without creating
    anything.
  - `append` is variadic so a user message and its answer are written in **one** transaction
    (concurrency edge case).
- **Alternatives considered**:
  - Adding conversations to `OpsStore` was rejected. It mixes chat history into the operational
    contract and forces `InMemoryOpsStore` and benchmarks to carry it.
  - Two separate `append` calls per turn were rejected. They allow a partial exchange if the second
    write fails.

## R2. Schema "like SqliteOpsStore"

- **Decision**: In the constructor, after `PRAGMA foreign_keys = ON`, run this idempotent DDL:
  - **`conversations`**: `id TEXT PRIMARY KEY`, `created_at TEXT NOT NULL`.
  - **`messages`**:
    - `id INTEGER PRIMARY KEY AUTOINCREMENT`;
    - `conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE`;
    - `role TEXT NOT NULL CHECK (role IN ('user','assistant'))`;
    - `content TEXT NOT NULL CHECK (length(content) > 0)`;
    - `created_at TEXT NOT NULL`.
  - **Index**: `CREATE INDEX IF NOT EXISTS messages_conversation_id_idx ON messages(conversation_id, id)`.

  Every statement is prepared once and parameterized.
  - The database path is `OPSPILOT_DB`, defaulting to `data/opspilot.db`; `:memory:` is accepted
    unchanged.
  - The directory is created as in `SqliteOpsStore`.
  - Writes run inside `BEGIN`/`COMMIT`, with `ROLLBACK` on error.
- **Rationale**:
  - The constitution requires prepared statements and idempotent DDL.
  - The global autoincrement `id` gives a stable total order, so "last N in chronological order" is
    `ORDER BY id DESC LIMIT ?` reversed in code.
  - The `CHECK` constraints back up the Zod validation at the edge, keeping the role domain closed.
- **Alternatives considered**:
  - A per-conversation `seq` column needs a read-then-write to compute the next value; autoincrement
    is simpler.
  - Ordering by `created_at` can tie at millisecond resolution.

## R3. Same database file, second connection

- **Decision**: `SqliteConversationStore` opens its own `DatabaseSync` on the same path as
  `SqliteOpsStore` (same `OPSPILOT_DB` resolution). `src/index.ts` creates both stores and closes both
  on shutdown.
- **Rationale**:
  - This keeps conversations in the same local, ignored `data/opspilot.db` (spec Assumptions) without
    coupling the two classes.
  - `node:sqlite` is synchronous and Node is single-threaded, so the two connections never write at
    the same instant inside one process.
  - With `:memory:`, each connection gets its own isolated database, which is ideal for tests.
- **Alternatives considered**: Sharing one connection would mean exposing or injecting the
  `DatabaseSync` from `SqliteOpsStore`, widening its surface for little benefit.

## R4. History "via composição" without touching strategies (FR-006)

- **Decision**: Add a strategy decorator in `src/agents/conversation-history.ts`:
  - `composeInputWithHistory(message, history)` is a pure function that returns `message` unchanged
    when the history is empty. Otherwise it returns a Portuguese block: the header
    `Histórico recente da conversa (do mais antigo para o mais recente):`, one line per message
    (`Usuário: …` / `Assistente: …`), a blank line, then `Nova mensagem do usuário:` and the message.
  - `withConversationHistory(strategy, history)` returns a `ReasoningStrategy` that calls
    `strategy.run({ ...input, input: composeInputWithHistory(input.input, history) })`.
- **Rationale**:
  - All strategies take `input: string`. Wrapping, the same pattern as `withReflection`, adds history
    to ReAct, Plan-and-Execute and reflection with zero changes to them.
  - A new conversation (empty history) sends exactly the original message, so behavior is unchanged
    for stateless clients (FR-010, SC-005).
- **Alternatives considered**: Passing history as LangChain message objects would need changes in
  every strategy (ReAct builds messages, Plan-and-Execute builds prompts from `input`), which violates
  FR-006.
- **Known limitation**: Plan-and-Execute rejects `open_incident` when `unsupportedRequestedSeverity`
  finds `sev<N>` anywhere in the input. With history composed into the input, an earlier message that
  mentions "sev2" can block a later `open_incident` in that conversation. ReAct, the default strategy,
  is unaffected. Fixing it would require a strategy change, so it is out of scope here and should be
  tracked as a follow-up.

## R5. Where history is loaded and saved

- **Decision**: `createChatService({ strategies, conversations, reflectionOptions? })`, where
  `conversations` is required. `run(request, { signal? })` does the following:
  1. If `request.conversationId` is present and `exists()` is false, throw
     `ConversationNotFoundError`. Nothing is created.
  2. Otherwise use the id, or `create()` a new conversation.
  3. Load `history = lastMessages(id, 12)`.
  4. Compose the strategy: `withConversationHistory(reflect ? withReflection(base) : base, history)`.
     The reflection critic therefore sees the same composed request.
  5. Run the composed strategy.
  6. If `signal?.aborted`, return without writing.
  7. Otherwise `append(id, { role: "user", content: message }, { role: "assistant", content: answer })`.
  8. Return the result with `conversationId` and `metrics.historyMessages = history.length`.
- **Rationale**:
  - The chat service is already the single place where a strategy is chosen and composed.
  - Loading before the run and saving after a success guarantees that failed turns store nothing
    (FR-007).
  - `HISTORY_LIMIT = 12` is a named constant.
- **Alternatives considered**: Doing this in the HTTP handler was rejected. It would put persistence
  logic in the controller, against constitution Principle I.

## R6. Timeout must not persist a late turn (FR-007, SC-004)

- **Decision**: `runWithDeadline` in `src/http/server.ts` creates an `AbortController`, aborts it when
  the deadline fires, and passes `{ signal }` to `chatService.run(request, { signal })`. The chat
  service checks `signal.aborted` after the strategy resolves and before `append`.
- **Rationale**: Today the deadline only rejects the HTTP promise; the strategy keeps running and
  would store its answer after the client has already received 504. The signal closes that gap
  without trying to cancel the model call mid-flight. The parameter is optional, so existing fake
  chat services in tests keep working.
- **Alternatives considered**: Moving the deadline into the chat service was rejected. It duplicates
  timing logic and changes the HTTP error mapping that 004 established.

## R7. HTTP contract changes

- **Decision**:
  - **Request schema**: add `conversationId: z.uuid().optional()`. A malformed id is rejected with 400
    `issues`.
  - **Response**: add a top-level `conversationId` (uuid) and `metrics.historyMessages` (int, 0–12).
    Every existing field is kept.
  - **New error mapping**: `ConversationNotFoundError` returns
    404 `{ "error": "Conversation not found", "conversationId": "<id>" }`, distinct from 400
    validation errors and 422 unknown strategy.
  - **Ids**: generated with `crypto.randomUUID()`.
- **Rationale**: These satisfy FR-003, FR-004, FR-008 and FR-009. Using a uuid makes "malformed" a
  cheap edge check, separate from "unknown".

## R8. Test strategy (FR-011, SC-006)

- **Decision**:
  - **`src/store/sqlite-conversation-store.test.ts`**, over `:memory:`:
    - create and exists;
    - append order;
    - `lastMessages` limit and chronological order with more than 12 messages;
    - an exchange appended in one transaction;
    - role or empty-content violations rejected with nothing written;
    - an unknown conversation rejected by the foreign key;
    - a temporary file reopened, which preserves messages (SC-003).
  - **`src/agents/conversation-history.test.ts`**: the pure composition (empty history is unchanged;
    order, labels and header), and the decorator forwarding the composed input to a fake strategy.
  - **`src/services/chat.test.ts`** (new), with a fake strategy that records its inputs and a
    `:memory:` conversation store:
    - a new conversation returns an id with `historyMessages` 0;
    - a follow-up gets the history, and the count is correct;
    - 20 stored messages yield exactly the last 12;
    - an unknown id throws `ConversationNotFoundError` and creates nothing;
    - a strategy error appends nothing;
    - an aborted signal appends nothing;
    - with reflection enabled, only the final answer is stored.
  - **`src/http/server.test.ts`**:
    - existing tests updated to pass a `:memory:` conversation store, and fake chat services to
      return `conversationId` and `historyMessages`;
    - new checks: malformed id → 400, unknown id → 404, two-request continuity through HTTP;
    - a timeout test shows no messages are stored after 504.
- **Rationale**: These are the ":memory:" + fake tests the request asked for. They use no model and
  no network, and never touch `data/opspilot.db`.
