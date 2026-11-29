# Feature Specification: Semantic Memory

**Feature Branch**: `010-semantic-memory`

**Created**: 2026-11-28

**Status**: Draft

**Input**: User description: "Memória semântica: MemoryStore por userId — remember (dedup > 0.92), recall top-3 por produto escalar (min 0.3), forget; tabela memories, embedding all-MiniLM-L6-v2 local em BLOB; /chat ganha userId e injeta o recall no prompt; teste: recall acha fato sem palavra em comum. Usar @huggingface/transformers com pooling: mean + normalize: true e lazy singleton em src/memory/embeddings.ts e src/memory/memory-store.ts. Colunas de memories: id, user_id, fact, embedding, created_at."

## Clarifications

### Session 2026-11-28

- Q: How is a fact stored (and forgotten) from the chat? → A: The assistant decides. Two new
  operational tools, `remember_fact` and `forget_fact`, are offered when the request carries a
  `userId`. The model calls them when the user states a durable fact or asks to forget one.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The assistant remembers durable facts about me across conversations (Priority: P1)

As an on-call engineer, I want OpsPilot to remember lasting facts I tell it (my name, the services I
own, how I like answers) and use them in later chats, even in a brand-new conversation, so I don't
have to repeat myself.

**Why this priority**: Conversation history (feature 009) only covers the current thread. Facts that
belong to the person and outlive a conversation are the core value of memory.

**Independent Test**:

1. For one user, store the fact "Sou responsável pelo serviço de pagamentos".
2. In a new conversation, ask "quem cuida do checkout financeiro?", which shares no words with the
   fact.
3. Verify that the fact reaches the assistant as context.

**Acceptance Scenarios**:

1. **Given** a stored fact for a user, **When** that user sends a semantically related message that
   shares no words with the fact, **Then** the fact is retrieved and given to the assistant as
   context.
2. **Given** facts stored for user A, **When** user B chats, **Then** none of A's facts are retrieved
   or shown.
3. **Given** several stored facts, **When** a message is sent, **Then** at most 3 facts are given as
   context, ordered from most to least similar, and only those with a similarity of at least 0.3.
4. **Given** no fact reaches the 0.3 similarity minimum, **When** a message is sent, **Then** no
   memory is added to the context, and the request behaves exactly as it does without memory.
5. **Given** a successful response for a request with a user identifier, **When** it is returned,
   **Then** it reports how many facts were used as context (`recalledMemories`, 0–3).

---

### User Story 2 - Memory stays clean: no duplicates, and I can make it forget (Priority: P2)

As an on-call engineer, I want repeated statements of the same fact to be stored once, and I want to
be able to remove a fact, so memory does not fill with near-copies or keep information I no longer
want used.

**Why this priority**: Without deduplication, memory degrades with every repetition. Without
forgetting, wrong or outdated facts would keep influencing answers.

**Independent Test**: Store the same fact twice with slightly different wording, then verify only one
is kept. Remove it, then verify it is no longer retrieved.

**Acceptance Scenarios**:

1. **Given** a stored fact, **When** a new fact for the same user has a similarity above 0.92 to it,
   **Then** no new memory is created and the existing one is kept.
2. **Given** a stored fact, **When** a new fact for the same user has a similarity of 0.92 or less,
   **Then** it is stored as a separate memory.
3. **Given** the same fact stored for two different users, **When** both are remembered, **Then**
   each user keeps their own copy (deduplication is per user).
4. **Given** a stored fact, **When** it is forgotten, **Then** it is permanently removed and never
   retrieved again.
5. **Given** a user asks to forget a fact that belongs to another user, **When** forget runs,
   **Then** nothing is removed.

---

### User Story 3 - Memories are written and forgotten from the chat (Priority: P3)

As an on-call engineer, I want facts to be stored and removed as part of normal chatting, so memory
is useful without a separate admin step.

**Why this priority**: Recall (US1) and hygiene (US2) can be verified with programmatically stored
facts. Writing from the chat is what makes memory usable day to day.

**Independent Test**:

1. Through `/chat` with a user identifier, state a durable fact.
2. In a separate conversation with the same user identifier, ask about it and verify it is recalled.
3. Ask to forget it, then verify it is gone.

**Acceptance Scenarios**:

1. **Given** a chat request with a user identifier, **When** the user states a durable fact (for
   example "me chame de Igor"), **Then** the assistant calls `remember_fact`, and the fact becomes a
   stored memory for **that** user, subject to deduplication.
2. **Given** a stored memory that is recalled into the context, **When** the user asks in the chat
   to forget it, **Then** the assistant calls `forget_fact` with that memory's identifier, and the
   memory is removed.
3. **Given** a chat request **without** a user identifier, **When** it is processed, **Then** the
   memory tools are not offered, and no memory is read or written.
4. **Given** a chat request with a user identifier, **When** the assistant uses a memory tool,
   **Then** the tool can only act on that user's memories, and the assistant cannot choose or change
   the user identifier.

### Edge Cases

- Chat without a user identifier: memory is skipped entirely and the response reports
  `recalledMemories: 0`. Existing clients keep working unchanged.
- An empty or whitespace-only user identifier, or one that is too long, is rejected by input
  validation.
- An empty or whitespace-only fact is rejected and nothing is stored.
- A user with no memories: recall returns nothing, and the prompt has no memory block.
- The local embedding model is unavailable (not yet downloaded, or the device is offline on first
  use): the chat still answers without memory. The failure is reported on the error channel and does
  not fail the request.
- Deduplication exactly at the boundary: a similarity of exactly 0.92 is **not** a duplicate (the
  rule is "above 0.92"). A recall score of exactly 0.3 **is** included (the rule is "at least 0.3").
- Forgetting a memory that does not exist, or that belongs to another user, removes nothing and
  reports that nothing was removed.
- Memory and conversation history together: both are given to the assistant. Memory comes first as
  durable facts, then recent history, then the new message.
- The arena, the benchmark and the MCP server stay stateless and do not use memory. They never send
  `userId`, so the memory tools are never offered there.
- The assistant calls `remember_fact` for a transient question (for example "quais alertas?"): the
  tool description discourages it. If it happens anyway, deduplication limits the growth, and the
  user can ask to forget it.
- The assistant calls `forget_fact` with an identifier that is unknown or belongs to another user:
  nothing is removed, and the tool returns a readable "not found" result instead of failing.
- The user asks to forget a fact that was not recalled in the current turn: the assistant can only
  forget memories whose identifiers it has seen. It tells the user it could not find that memory.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The system MUST provide a memory store scoped by user identifier with three
  operations:
  - **remember**: store a fact;
  - **recall**: return the most relevant facts for a query;
  - **forget**: remove a fact.
- **FR-002**: Each memory MUST persist the user identifier, the fact text, a numeric representation
  of the fact's meaning, and the creation time. It goes in the same local durable storage as the
  rest of OpsPilot, with idempotent schema setup and parameterized queries only.
- **FR-003**: Meaning representations MUST be computed locally, with no external service and no
  credentials. Their scale MUST be normalized, so that similarity between two facts is their dot
  product.
- **FR-004**: remember MUST NOT create a new memory when an existing memory of the **same user** has
  a similarity **above 0.92** to the new fact. In that case it returns the existing memory.
- **FR-005**: recall MUST return at most **3** memories of the given user, ordered by descending
  similarity to the query, and only those with similarity **at least 0.3**.
- **FR-006**: forget MUST remove a memory only when it belongs to the given user, and MUST report
  whether something was removed.
- **FR-007**: `/chat` MUST accept an optional user identifier (`userId`). When present, the system
  MUST recall memories for the new message and give them to the assistant as context. This MUST be
  done by composition, so ReAct, Plan-and-Execute and reflection need no memory-specific changes.
  Offering the memory tools (FR-010) may require a generic way for strategies to receive extra
  per-request tools. Such a mechanism is allowed as long as it is not memory-specific.
- **FR-008**: The response metrics MUST include `recalledMemories`, the number of memories given as
  context (0–3).
- **FR-009**: Requests without `userId` MUST behave exactly as today. No memory is read or written,
  and the existing response fields are unchanged (apart from the added metric).
- **FR-010**: When a request carries `userId`, the assistant MUST be offered two tools, in addition
  to the existing operational tools, in both reasoning strategies:
  - **`remember_fact`**: input `fact` (text). Stores the fact as a memory for the request's user,
    with deduplication (FR-004). Returns whether a new memory was created or an existing one was
    kept.
  - **`forget_fact`**: input `memoryId`. Removes that memory if it belongs to the request's user
    (FR-006). Returns whether something was removed.

  Both tool descriptions MUST explain when to use them:
  - remember only durable facts about the user (identity, ownership, preferences), not transient
    questions;
  - forget only when the user asks.

  When the request has no `userId`, the tools MUST NOT be offered.
- **FR-011**: When the embedding model is unavailable, the chat MUST still answer without memory.
  The failure MUST be reported on the error channel, and the request MUST NOT fail because of it.
- **FR-012**: An automated test MUST show that recall retrieves a stored fact for a query that
  shares no words with it. Other memory tests MUST run without network access, using a
  deterministic stand-in for the embedding model.
- **FR-013**: The memory tools MUST be bound to the request's user by the system. Neither tool
  accepts a user identifier as input, so the assistant cannot read or modify another user's
  memories.
- **FR-014**: Recalled memories MUST be given to the assistant together with their identifiers, so
  that a recalled fact can be forgotten by identifier in the same turn.

### Key Entities *(include if feature involves data)*

- **Memory**: A durable fact about a user. It has an identifier, the owning user identifier, the
  fact text, a normalized meaning representation, and a creation time.
- **User Identifier**: An opaque string chosen by the client. It scopes all memory operations, and
  is not authenticated in this feature.
- **Recall Result**: Up to 3 memories, each with its identifier and similarity score, ordered by
  descending similarity.
- **Memory Tools**: `remember_fact` and `forget_fact`. They are offered only for requests that carry
  a `userId`, and are bound to that user.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: In the automated semantic check, a fact is recalled for a query that shares zero words
  with it, with a similarity of at least 0.3.
- **SC-002**: Restating a fact with near-identical wording adds 0 new memories in 100% of
  deduplication checks.
- **SC-003**: Recall never returns more than 3 memories, never returns a memory scored below 0.3, and
  never returns another user's memory, in 100% of checks.
- **SC-004**: A forgotten memory is retrieved 0 times afterwards.
- **SC-005**: Clients that do not send `userId` see no behavior change, and all existing tests still
  pass.
- **SC-006**: Recall for a message adds no more than about 1 second to a chat turn on a developer
  machine once the model is loaded. The one-time model load on first use is excluded.
- **SC-007**: In 100% of automated checks, a memory tool call made during a request for user A
  stores or removes only user A's memories.

## Assumptions

- "rember" in the input means **remember**.
- The model name `all-MiniLM-L6-V2` refers to the public sentence-embedding model
  `sentence-transformers/all-MiniLM-L6-v2`, which produces 384-dimension vectors.
- The model runs locally. It is fetched once on first use and cached on disk. After that, memory
  works offline.
- The semantic test (FR-012, SC-001) needs the real model. The other memory tests use a
  deterministic fake embedder, so they need neither the model nor the network.
- The user identifier is not authenticated, because the API has no authentication yet. Anyone who
  knows a `userId` can recall or affect its memories. This is acceptable for the local, single-team
  scope of OpsPilot, and is a known privacy limitation.
- Memories have no expiry and no size limit in this feature.
- Memories live in the same local database as the operational and conversation data (`OPSPILOT_DB`,
  default `data/opspilot.db`), which is not versioned.
- Implementation constraints supplied with the request are deferred to `/speckit-plan`:
  - `@huggingface/transformers` with `pooling: "mean"` and `normalize: true`;
  - a lazily created, single shared model instance in `src/memory/embeddings.ts`;
  - the store in `src/memory/memory-store.ts`;
  - the table `memories (id, user_id, fact, embedding, created_at)`, with the embedding stored as
    binary data.
