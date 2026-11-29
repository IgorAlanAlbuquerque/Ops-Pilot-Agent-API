# Feature Specification: Persistent Conversation

**Feature Branch**: `009-persistent-conversation`

**Created**: 2026-11-28

**Status**: Draft

**Input**: User description: "Conversa persistente: ConversationStore {append/lastMessages/create} + tabela messages como no SqliteOpsStore; /chat: conversationID opcional, devolvido na resposta; 12 últimas mensagens no prompt via composição; métrica historyMessages; testes \":memory:\" + fake."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Continue an on-call conversation across requests (Priority: P1)

As an on-call engineer using the OpsPilot chat, I want my follow-up questions to remember what we
already discussed, so I can say "resolve that incident" or "and the payments one?" without repeating
the context in every message.

**Why this priority**: Today every `/chat` request is stateless. Follow-ups fail or force the user to
restate everything. Remembering the recent exchange is the core value of the feature.

**Independent Test**:

1. Send a first message without a conversation identifier and receive a new identifier in the
   response.
2. Send a follow-up with that identifier.
3. Verify that the assistant receives the earlier exchange as context, and that the response reports
   how many earlier messages were used.

**Acceptance Scenarios**:

1. **Given** no conversation identifier, **When** a message is sent, **Then** a new conversation is
   started and its identifier is returned with the answer.
2. **Given** an existing conversation identifier, **When** a follow-up is sent, **Then** the
   assistant answers with the earlier messages of that conversation as context. The same identifier
   is returned.
3. **Given** a conversation identifier, **When** a turn completes successfully, **Then** both the
   user message and the assistant answer are added to that conversation, in order.
4. **Given** any successful response, **When** it is returned, **Then** it reports how many earlier
   messages were used as context (`historyMessages`): `0` for a new conversation.

---

### User Story 2 - Keep the context bounded (Priority: P2)

As an operator, I want only the most recent part of a long conversation to be used as context, so
long investigations do not grow the prompt without limit or slow down every answer.

**Why this priority**: Without a bound, cost and latency grow with every turn. The bound only matters
once conversations get long, so it comes after the core continuity.

**Independent Test**: Build a conversation with more than 12 stored messages, send another message,
and verify that exactly the 12 most recent earlier messages are used, in chronological order, with
`historyMessages` = 12.

**Acceptance Scenarios**:

1. **Given** a conversation with 20 stored messages, **When** a new message is sent, **Then** only
   the 12 most recent stored messages are used as context, oldest first, and `historyMessages` is 12.
2. **Given** a conversation with 5 stored messages, **When** a new message is sent, **Then** all 5
   are used and `historyMessages` is 5.
3. **Given** messages beyond the most recent 12, **When** context is assembled, **Then** older
   messages remain stored but are not used.

---

### User Story 3 - Survive restarts (Priority: P3)

As an on-call engineer, I want a conversation to survive an application restart, so a deploy or
crash during an incident does not erase the investigation context.

**Why this priority**: Restarts are less frequent than follow-ups, but losing the context in the
middle of an incident is costly. This reuses the existing durable local storage.

**Independent Test**: Start a conversation, restart the application with the same local storage,
send a follow-up with the same identifier, and verify the earlier messages are still used.

**Acceptance Scenarios**:

1. **Given** a conversation with stored messages, **When** the application restarts with the same
   storage, **Then** a follow-up with that identifier uses the stored messages as context.
2. **Given** an identifier that does not exist, **When** a message is sent with it, **Then** the
   request is rejected as "conversation not found". No conversation is created, and nothing is
   stored.

### Edge Cases

- **Malformed or empty identifier**: the request is rejected by input validation before any
  processing.
- **Unknown identifier**: rejected as "conversation not found". The server never silently creates a
  conversation with a client-chosen identifier.
- **Failed or timed-out turn**: if the assistant fails, or the request exceeds the time limit,
  neither the user message nor any answer is added to the conversation. History contains only
  completed exchanges.
- **Turn with reflection enabled**: the same history rules apply. Only the final answer is stored.
- **Concurrent requests on one conversation**: each completed turn is appended with its user message
  and answer adjacent and in order. Turns are not interleaved inside a single exchange.
- **New conversation**: `historyMessages` is 0, and the response still includes the identifier.
- **Clients that never send an identifier**: each request starts a new conversation. Responses keep
  every existing field and add the new ones.
- **Arena, benchmark and MCP server**: they stay stateless and unaffected.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The system MUST provide a conversation store with three operations:
  - create a conversation and return its identifier;
  - append a message (role and content) to a conversation;
  - read the last N messages of a conversation in chronological order.
- **FR-002**: Conversations and their messages MUST be stored durably, in the same local storage and
  with the same safety rules as the operational store:
  - idempotent schema setup;
  - parameterized queries only;
  - closed role domain (`user`, `assistant`);
  - messages always tied to an existing conversation.
- **FR-003**: `/chat` MUST accept an optional conversation identifier (`conversationId`).
- **FR-004**: When `conversationId` is omitted, the system MUST create a new conversation. Every
  successful `/chat` response MUST include the `conversationId` used.
- **FR-005**: When `conversationId` refers to an existing conversation, the system MUST give the
  assistant up to the 12 most recent stored messages of that conversation as context, in
  chronological order, before the new message.
- **FR-006**: The history MUST be added by composition around the existing reasoning strategies and
  chat flow. The ReAct, Plan-and-Execute and reflection logic MUST NOT need history-specific changes.
- **FR-007**: After a successful turn, the system MUST append the user message and the final answer
  to the conversation. A failed or timed-out turn MUST NOT append anything.
- **FR-008**: The response metrics MUST include `historyMessages`, the number of earlier messages
  given as context (0–12), alongside the existing `llmCalls` and `latencyMs`.
- **FR-009**: An unknown `conversationId` MUST be rejected with a "conversation not found" error that
  is distinct from validation errors. A malformed one MUST be rejected as a validation error.
- **FR-010**: Existing `/chat` behavior and response fields MUST remain unchanged for clients that do
  not send `conversationId`, apart from the added `conversationId` and `historyMessages`.
- **FR-011**: Automated tests MUST cover the store and the `/chat` history flow using throwaway
  in-memory storage and a fake assistant, with no network and no model calls.

### Key Entities *(include if feature involves data)*

- **Conversation**: A chat thread with an identifier and a creation time. It has an ordered sequence
  of messages.
- **Message**: One entry in a conversation, with a role (`user` or `assistant`), text content, a
  creation time and a stable order within its conversation.
- **History Window**: The up to 12 most recent messages of a conversation that are given to the
  assistant as context for the next turn.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: In 100% of automated checks, a follow-up sent with a returned `conversationId` reaches
  the assistant with the earlier exchange as context.
- **SC-002**: The context given to the assistant never exceeds 12 earlier messages, regardless of
  conversation length, and `historyMessages` always equals the number actually given.
- **SC-003**: A conversation remains usable after an application restart with the same storage in
  100% of restart checks.
- **SC-004**: Failed or timed-out turns add 0 messages to the conversation in 100% of checks.
- **SC-005**: Existing `/chat` clients that do not send `conversationId` keep working without
  changes: all current response fields remain, and the existing tests still pass.
- **SC-006**: The new tests run with zero network requests and zero model calls, and never modify
  the developer's local database.

## Assumptions

- The request field is named `conversationId` (camelCase), matching the existing JSON style
  (`llmCalls`, `latencyMs`). The input called it "conversationID".
- Identifiers are generated by the server. Clients only reuse identifiers they received.
- "12 últimas mensagens" means 12 stored messages (about 6 user/assistant exchanges), not 12
  exchanges.
- Only the user message and the final answer are stored. Traces, tool calls and reflection
  critiques are not stored as conversation messages.
- Conversations live in the same local database as the operational data (`OPSPILOT_DB`, default
  `data/opspilot.db`). There is no retention limit or deletion in this feature.
- Conversations are not tied to user accounts, because the API has no authentication yet. Anyone
  with an identifier can continue that conversation.
- Implementation constraints supplied with the request are deferred to `/speckit-plan`: a
  `ConversationStore` with `create`/`append`/`lastMessages`, a `messages` table built like the
  existing SQLite store, history injected by composition, and tests using `:memory:` and fakes.
