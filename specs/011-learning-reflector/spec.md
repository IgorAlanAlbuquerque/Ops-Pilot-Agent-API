# Feature Specification: Learning Reflector

**Feature Branch**: `011-learning-reflector`

**Created**: 2026-11-28

**Status**: Draft

**Input**: User description: "Refletor de aprendizado: após cada resposta, um withStructuredOutput({hasLearning, fact}) lê a última mensagem do usuário e destila fatos duráveis (nunca pedido pontual, nunca segredo) -> memories.remember assíncrono; tool forget_preference."

## Clarifications

### Session 2026-11-28

- Q: How do the reflector and `forget_preference` relate to feature 010's `remember_fact` and
  `forget_fact`? → A: The automatic reflector **replaces** `remember_fact`, and `forget_preference`
  **replaces** `forget_fact`. There is a single automatic write path, and the assistant keeps one
  memory tool.
- Q: How does `forget_preference` find the memory to remove? → A: **By description**. It takes the
  preference text and removes the user's single most similar memory, only if the similarity is at
  least **0.6**.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - OpsPilot learns durable facts without being asked (Priority: P1)

As an on-call engineer, I want OpsPilot to notice lasting facts and preferences I mention in passing
(for example "sou o responsável pelo checkout" or "prefiro respostas curtas"), even when the
assistant did not decide to save them during the turn, so that later conversations already know
them.

**Why this priority**: Feature 010 only stores a fact when the assistant chooses to call a tool
mid-turn, which it may skip. A dedicated reflection step after each answer makes learning reliable
and consistent. It becomes the **only** way facts are written: the `remember_fact` tool is removed.

**Independent Test**: Send a chat turn with a user identifier whose message contains a durable fact.
After the response has been returned, verify that the fact was distilled and stored as a memory for
that user, and that a new conversation recalls it.

**Acceptance Scenarios**:

1. **Given** a successful chat turn with a user identifier, **When** the user's message states a
   durable fact or preference, **Then** a short, self-contained version of that fact is stored as a
   memory for that user.
2. **Given** a successful chat turn with a user identifier, **When** the user's message is a one-off
   request or question (for example "quais alertas estão disparando?" or "abra um incidente
   medium"), **Then** nothing is stored.
3. **Given** a message that contains a secret (a password, token, API key, or credential), **When**
   the reflection runs, **Then** the secret is never stored, not even as part of a larger fact.
4. **Given** the reflection runs, **When** the response is sent, **Then** the user receives the
   answer **without waiting** for the reflection to finish. Learning happens in the background.
5. **Given** the distilled fact is near-identical to an existing memory of that user, **When** it is
   stored, **Then** no duplicate is created (the deduplication of feature 010 applies).

---

### User Story 2 - Learning never hurts the conversation (Priority: P2)

As an on-call engineer, I want the background learning step to be invisible when it fails, so that
an error in reflection never breaks, delays, or changes my answer.

**Why this priority**: Reflection is an enhancement. A failure in the model call, the memory store or
the embedding model must not affect the primary chat flow.

**Independent Test**: Make the reflection step fail (model error, invalid structured output, storage
error) and verify that the chat response is unchanged and returned normally, and that the failure is
reported on the error channel.

**Acceptance Scenarios**:

1. **Given** the reflection model fails or returns an invalid result, **When** a turn completes,
   **Then** the response is identical to the one given without reflection, and the failure is
   logged.
2. **Given** the turn itself failed or timed out, **When** the request ends, **Then** no reflection
   runs for that turn.
3. **Given** a request without a user identifier, **When** it completes, **Then** no reflection runs
   and nothing is stored.

---

### User Story 3 - Forgetting a preference by asking (Priority: P3)

As an on-call engineer, I want to tell OpsPilot to forget a preference or fact it learned about me,
so that wrong or outdated learning stops influencing answers.

**Why this priority**: Automatic learning will occasionally store something unwanted, and users need
a simple way to undo it. Forgetting exists in feature 010, but this feature asks for a
`forget_preference` operation.

**Independent Test**: Store a preference for a user, ask the assistant to forget it, and verify the
memory is removed and is no longer recalled.

**Acceptance Scenarios**:

1. **Given** a stored preference, **When** the user asks to forget it with a description (for example
   "esqueça que prefiro respostas curtas"), **Then** the assistant calls `forget_preference` with that
   description, and the user's single most similar memory is removed when its similarity is at
   least 0.6.
2. **Given** no memory of the user reaches 0.6 similarity to the description, **When**
   `forget_preference` runs, **Then** nothing is removed and the assistant says it found nothing to
   forget.
3. **Given** `forget_preference` is available, **When** it is called, **Then** it can only affect the
   requesting user's memories, even if another user has a more similar memory.
4. **Given** the assistant's tools for a request with `userId`, **When** they are listed, **Then**
   `forget_preference` is offered, and `remember_fact` and `forget_fact` are **not**.

### Edge Cases

- **Mixed message**: a message that contains both a request and a durable fact ("sou do time de
  pagamentos — liste os alertas") stores only the durable fact.
- **Several facts**: a message with several durable facts is distilled into one fact per reflection
  (the structured result holds a single `fact`).
- **Secrets mixed with facts**: a secret mixed with a durable fact ("meu token é abc123 e eu cuido do
  checkout") never reaches storage. Only the non-secret part may be kept.
- **Learning from the assistant**: only the user's message is analyzed. The assistant's answer and
  tool outputs never become learned facts.
- **Timing**: the reflection runs after the response is produced. It must never delay the response,
  and a slow reflection must not hold the request open.
- **Overlapping reflections**: two quick turns from the same user can overlap. Deduplication
  prevents near-identical duplicates even then.
- **Shutdown**: shutting the application down while a reflection is pending may lose that single
  learning. This is acceptable, but it must not crash the shutdown.
- **Embedding model unavailable**: the remember step fails quietly (logged), as in US2.
- **Stateless entry points**: the arena, the benchmark and the MCP server never send a user
  identifier, so no reflection runs there.
- **Several memories match**: when several of the user's memories reach 0.6, only the single most
  similar one is removed. The user can repeat the request to remove the next one.
- **Forget and learn in the same turn**: a message that asks to forget something (for example
  "esqueça que prefiro respostas curtas") is a one-off request, so the reflector must not learn
  from it. The secret guard and the classification both apply.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: After each **successful** chat turn that carries a `userId`, the system MUST run a
  learning reflection on that turn's **user message only**.
- **FR-002**: The reflection MUST produce a structured result `{ hasLearning: boolean, fact: string }`.
  When `hasLearning` is true, `fact` is a short, self-contained statement of one durable fact or
  preference about the user. When `hasLearning` is false, nothing is stored.
- **FR-003**: The reflection MUST classify as **not** learnable:
  - one-off requests, questions and commands;
  - operational data (alerts, incidents, statuses);
  - anything that is not about the user.
- **FR-004**: The system MUST NOT store secrets (passwords, tokens, API keys, credentials, private
  keys), even if the reflection proposes them. Besides the reflection's own instruction, a
  deterministic safety check MUST reject any candidate fact that looks like a secret.
- **FR-005**: A learned fact MUST be stored through the semantic memory of feature 010 for the
  request's user, with its per-user deduplication (> 0.92) and isolation.
- **FR-006**: The reflection MUST run **asynchronously**: the chat response MUST be returned without
  waiting for it, and its outcome MUST NOT change the response.
- **FR-007**: Any failure in the reflection or in storing its result MUST be caught and logged on the
  error channel, and MUST NOT fail or alter the chat turn.
- **FR-008**: No reflection MUST run for failed or timed-out turns, or for requests without `userId`.
- **FR-009**: When a request carries `userId`, the assistant MUST be offered exactly one memory tool,
  `forget_preference`, bound to the requesting user. Feature 010's `remember_fact` and `forget_fact`
  MUST be removed. This supersedes 010's FR-010; writing memories is done only by the reflector
  (FR-001).
- **FR-010**: `forget_preference` takes a `preference` description (text). It MUST:
  - remove the requesting user's **single** most similar memory, only when its similarity is
    **at least 0.6**;
  - never accept a user identifier as input, and never affect another user's memories;
  - report whether something was removed and which fact it was.
- **FR-011**: Automated tests MUST cover these behaviors with a deterministic stand-in for the
  reflection model and for the embedder, with no network:
  - classification (durable fact vs one-off request);
  - the secret guard;
  - asynchrony (the response is returned before the reflection completes);
  - failure isolation;
  - no reflection without `userId` or on failed turns;
  - `forget_preference` isolation and its 0.6 threshold;
  - the absence of `remember_fact` and `forget_fact`.
- **FR-012**: The memory block given to the assistant (feature 010) MUST tell it to use
  `forget_preference` with a description of the preference, instead of `forget_fact` with an id.

### Key Entities *(include if feature involves data)*

- **Learning Reflection**: A background analysis of one user message that yields
  `{ hasLearning, fact }`.
- **Learned Fact**: A durable fact or preference distilled from a user message and stored as a
  feature-010 memory for that user.
- **Secret Guard**: A deterministic check that rejects candidate facts resembling credentials before
  they are stored.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: In automated checks, a message stating a durable fact results in exactly one stored
  memory for that user after the reflection completes, and a one-off request results in zero.
- **SC-002**: 0 secrets are stored across the automated secret-guard checks (passwords, tokens, API
  keys, private keys), including secrets embedded in otherwise valid facts.
- **SC-003**: The chat response time does not include the reflection. In the automated check, the
  response is returned while a deliberately slow reflection is still pending.
- **SC-004**: When the reflection fails, 100% of chat responses are identical to responses without
  reflection.
- **SC-005**: `forget_preference` removes only the requesting user's memory, and only when the
  similarity is at least 0.6, in 100% of automated checks. A description below 0.6 removes nothing.
- **SC-006**: All existing tests keep passing, and clients without `userId` see no change.

## Assumptions

- This feature builds on feature 010: the memory store, deduplication, `userId` on `/chat`, and the
  per-run tool mechanism. It **changes** 010's tool set: the reflector replaces `remember_fact`, and
  `forget_preference` replaces `forget_fact`.
- The 0.6 forget threshold comes from the feature 010 measurements: paraphrases of the same fact
  scored 0.47–0.93, while unrelated facts scored below 0.25. At 0.6, a removal requires a clearly
  related description. The plan may refine the value with measurements.
- One reflection per successful turn yields at most one fact. Richer multi-fact extraction is out of
  scope.
- The reflection uses the same chat model configuration as the assistant. It adds one model call per
  turn with `userId`, which runs in the background and is not counted in the turn's `llmCalls`
  metric.
- Learned facts are stored in the user's language, as distilled by the model.
- Losing a pending reflection on shutdown is acceptable.
- Implementation constraints supplied with the request are deferred to `/speckit-plan`:
  - structured output with the shape `{ hasLearning, fact }`;
  - storage through `memories.remember`;
  - the tool name `forget_preference`.
