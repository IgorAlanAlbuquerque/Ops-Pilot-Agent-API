# Feature Specification: Context Builder with Per-Section Budgets

**Feature Branch**: `014-context-budget-builder`

**Created**: 2026-11-29

**Status**: Draft

**Input**: User description: "ContextBuilder com orçamento por seção: src/context/context-builder.ts monta o prompt de TODAS as estrategias com teto por seção via env CONTEXT_BUDGET_*: system e mensagens intocaveis, resumo 200, janela 1200 (corta as mais antigas), memorias 300 (cortar menor score). Testes: tetos baixos cortam na ordem certa"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Keep every turn's context within known limits (Priority: P1)

As the OpsPilot operator, I want the context sent to the assistant on each chat turn to be built
in one place, with a size limit for each part that can grow (the conversation summary, the recent
messages and the recalled memories). Then a long conversation, a run of very long messages or a
user with many memories can never make one turn's prompt grow without bound, whatever strategy
answers it.

**Why this priority**: Today the summary, recent messages and memories are added by three separate
wrappers, and nothing limits how large each one gets. When summarization fails (feature 013), every
unsummarized message is sent word for word, and long messages are sent in full. Per-section limits
are the core value of the feature, and building the context in one place is what makes the limits
apply the same way to every strategy.

**Independent Test**: Run a chat turn with a long conversation, a summary and several recalled
memories, using each strategy (ReAct, Plan-and-Execute, and either one with reflection) and a fake
model. Check that each strategy receives the same assembled context, that each limited section is
within its limit, and that the instructions and the new user message are exactly as given.

**Acceptance Scenarios**:

1. **Given** a turn whose summary, recent messages and memories all fit their limits, **When** the
   context is built, **Then** the text sent to the assistant is identical to what is sent today,
   in the same order: memories, summary, recent messages, new message.
2. **Given** a turn whose sections exceed their limits, **When** the context is built, **Then**
   each limited section is cut down to fit its own limit, and no other section changes.
3. **Given** any strategy, with or without reflection, **When** a chat turn runs, **Then** the
   context comes from the same builder and obeys the same limits.
4. **Given** a very long new user message or long fixed instructions, **When** the context is
   built, **Then** neither is cut, shortened or reordered, whatever the limits are.

---

### User Story 2 - Cut the least valuable content first (Priority: P2)

As an on-call engineer, when the context has to be cut, I want the assistant to lose the content I
am least likely to need: the oldest recent messages before the newest ones, and the least relevant
memories before the most relevant ones. Then the assistant still follows what I just said and still
knows the facts that matter most to my question.

**Why this priority**: A limit that cuts the wrong content (for example the last answer the user is
replying to, or the best-matching memory) would make answers worse than no limit at all. The cut
order is what makes the limits safe to turn on.

**Independent Test**: With very low limits, build the context for a conversation whose messages and
memories have known sizes and relevance scores. Check that messages are removed from the oldest
end, memories are removed from the lowest score up, and the summary is shortened only when it
exceeds its own limit.

**Acceptance Scenarios**:

1. **Given** recent messages that exceed the window limit, **When** the context is built, **Then**
   whole messages are removed starting from the oldest, and the messages kept are the newest ones,
   unbroken and in their original order.
2. **Given** recalled memories that exceed the memory limit, **When** the context is built,
   **Then** whole memories are removed starting from the lowest relevance score, and the memories
   kept keep their original order and exact wording.
3. **Given** a summary that exceeds the summary limit, **When** the context is built, **Then** the
   summary text is shortened to fit, and the stored summary is not changed.
4. **Given** a limit of 0 for a section, **When** the context is built, **Then** that section is
   left out entirely, with no header.

---

### User Story 3 - Tune the limits per environment and see what was cut (Priority: P3)

As the OpsPilot operator, I want to set each section's limit through environment configuration,
with sensible defaults, and to see in each turn's metrics how much of each section was cut. Then I
can tighten or relax the limits for a model or a deployment without changing code, and check the
effect in the response.

**Why this priority**: The defaults already protect the context; tuning and visibility make the
limits adjustable and verifiable, but the feature is useful without them.

**Independent Test**: Start the service with custom limit settings, run a turn that exceeds them,
and check that the custom limits are applied and that the turn's metrics report how many messages
and memories were left out and whether the summary was shortened. Start it with no settings, or
with invalid ones, and check that the defaults apply.

**Acceptance Scenarios**:

1. **Given** no limit settings, **When** the service starts, **Then** the limits are 200 for the
   summary, 1200 for the recent messages and 300 for the memories (estimated tokens).
2. **Given** a valid custom setting for a section, **When** the service starts, **Then** that
   section uses the custom limit and the other sections keep theirs.
3. **Given** an invalid setting (not a whole number, or negative), **When** the service starts,
   **Then** that section uses its default and a warning is logged naming the setting, with no
   conversation content.
4. **Given** a turn where content was cut, **When** the response is returned, **Then** its metrics
   report the number of recent messages left out, the number of memories left out and whether the
   summary was shortened, and the context breakdown and counts reflect only what was actually sent.

### Edge Cases

- **Newest message alone exceeds the window limit**: messages are only ever removed whole, never
  shortened, so the recent-messages section is empty for that turn (the new user message is still
  sent in full).
- **Summary header alone exceeds the summary limit**: the summary section is left out for that turn.
- **Memory header alone exceeds the memory limit**: the memories section is left out for that turn.
- **Two memories with the same score**: the one recalled later (lower in the recall order) is
  removed first, so the cut is deterministic.
- **A large message in the middle of the window**: removal stops at the first message that does not
  fit going back from the newest; older, smaller messages are not kept past it, so the kept messages
  never have gaps.
- **Messages cut by the window limit that the summary does not cover yet**: they are absent from
  that turn's context. They stay stored, unchanged, and are summarized on schedule (feature 013).
- **Empty sections** (new conversation, no summary, no user, nothing recalled): nothing is added for
  them and the new message is sent as is, exactly as today.
- **Very large limits**: nothing is cut and the context is identical to today's.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: A single context builder MUST assemble the context of every chat turn for every
  strategy (ReAct, Plan-and-Execute, and either one with reflection), replacing the separate
  summary, history and memory wrappers. Strategies MUST receive the assembled context and need no
  budget-specific logic.
- **FR-002**: The builder MUST treat the context as these sections: fixed instructions (the
  strategy's system prompt and tool definitions), recalled memories, conversation summary, recent
  messages and the new user message. The fixed instructions and the new user message MUST NOT be
  cut, shortened or reordered.
- **FR-003**: Each limited section MUST have its own limit in estimated tokens, measured with the
  project's existing estimation rule on the section's text exactly as sent, header included:
  summary (default 200), recent messages (default 1200) and memories (default 300).
- **FR-004**: The limits MUST be configurable through the environment settings
  `CONTEXT_BUDGET_SUMMARY`, `CONTEXT_BUDGET_WINDOW` and `CONTEXT_BUDGET_MEMORIES`, read once when
  the service starts. A missing setting MUST use its default; an invalid one (not a whole number,
  or negative) MUST use its default and log a warning that names the setting. A limit of 0 MUST
  leave the section out.
- **FR-005**: When the recent messages exceed their limit, the builder MUST remove whole messages
  from the oldest end until the section fits, keeping an unbroken run of the newest messages in
  their original order. Messages MUST never be shortened.
- **FR-006**: When the recalled memories exceed their limit, the builder MUST remove whole memories
  from the lowest relevance score up (ties: the later one in recall order first) until the section
  fits. Kept memories MUST keep their recall order and exact wording, so forgetting by the fact
  text keeps working.
- **FR-007**: When the summary section exceeds its limit, the builder MUST shorten the summary text
  with the project's existing truncation rule so the section fits, and MUST leave the section out
  if even its header does not fit. The stored summary MUST NOT change.
- **FR-008**: Each section MUST be limited independently: cutting one section MUST NOT change any
  other section, and unused room in one section MUST NOT be given to another.
- **FR-009**: When nothing is cut, the assembled context MUST be identical, character for
  character, to the context sent before this feature, in the order memories → summary → recent
  messages → new message.
- **FR-010**: The turn's metrics MUST describe what was actually sent: the context breakdown,
  `historyMessages` and `recalledMemories` MUST count only the kept content, and the metrics MUST
  report the number of recent messages left out, the number of memories left out and whether the
  summary was shortened.
- **FR-011**: The builder's cutting logic MUST be deterministic and free of side effects: the same
  sections and limits always give the same context, and building the context never changes stored
  messages, summaries or memories, nor when summaries are produced.
- **FR-012**: The `/chat` request contract MUST stay unchanged. Existing response fields MUST keep
  their meaning, apart from counting only kept content, and the only addition is the cut report of
  FR-010. The arena, benchmark and MCP server, which send no summary, history or memories, MUST
  behave exactly as before.
- **FR-013**: Automated tests MUST show, with low limits, that each section is cut in the right
  order (oldest messages first, lowest-score memories first, summary shortened), that the fixed
  instructions and the new message are never cut, that sections are limited independently, that a
  limit of 0 leaves a section out, and that the configuration defaults and invalid values behave as
  specified, with no network and no real model.

### Key Entities

- **Context section**: one part of the assembled context (fixed instructions, memories, summary,
  recent messages, new message), with its text as sent and its estimated size.
- **Section budget**: the limit, in estimated tokens, for one limited section (summary, recent
  messages, memories), with a default and an optional environment override.
- **Assembled context**: the ordered sections actually sent to the strategy for one turn.
- **Cut report**: per turn, how many recent messages and memories were left out and whether the
  summary was shortened.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: In 100% of checks, each limited section of the assembled context is within its limit,
  for any conversation length, message length or number of memories.
- **SC-002**: In 100% of checks, the fixed instructions and the new user message are sent exactly as
  given, whatever the limits.
- **SC-003**: With low limits, the tests show the right cut order in 100% of cases: the kept
  messages are always the newest unbroken run, and no kept memory has a lower score than a removed
  one.
- **SC-004**: With the default limits and a conversation, summary and memories that fit, the
  assembled context matches today's context character for character, for all three strategy setups.
- **SC-005**: Changing a section's limit takes only a configuration change and a restart, with 0
  code changes.
- **SC-006**: The new tests run with zero network requests and zero real model calls, and never
  modify the developer's local database.

## Assumptions

- **"Mensagens intocáveis"** is read as the new user message of the turn: it is never cut. The
  stored messages that make up the recent window are the section limited to 1200 tokens.
- **Tool definitions** count as part of the fixed instructions and are never cut or removed.
- **No overall cap**: only the three sections have limits; the total context is the fixed parts plus
  at most 200 + 1200 + 300 estimated tokens. An overall cap is out of scope.
- **Estimation rule**: limits use the same chars/4 estimate as features 012 and 013, applied to the
  section's text as sent, header included, so the limits line up with the context breakdown.
- **Summary limit vs. stored summary**: feature 013 already stores summaries of at most 150
  estimated tokens, so with the default limit of 200 the summary section is normally never
  shortened; the limit guards against lower settings and future changes.
- **Accepted trade-off**: feature 013 guaranteed that every stored message is in the summary or the
  word-for-word history. With a window limit, messages that are cut and not yet summarized are left
  out of that turn's context. This is intended: the limit wins over completeness.
- **Configuration is read at the edge**: the service reads the settings once at startup and passes
  the limits to the builder, which stays free of environment access, so tests pass limits directly.
- **Out of scope**: limiting tool results or intermediate reasoning steps inside a strategy,
  changing the summarizer, the recall threshold or the number of memories recalled, and per-request
  limits.
- **Implementation hints deferred to `/speckit-plan`**: the builder lives in
  `src/context/context-builder.ts`, as given in the request.
