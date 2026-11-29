# Feature Specification: Context Token Metrics

**Feature Branch**: `012-context-token-metrics`

**Created**: 2026-11-29

**Status**: Draft

**Input**: User description: "Instrumente a medição de contexto: src/context/tokens.ts com estimateTokens (chars/4) e o usage real do LangChain; métricas do /chat com promptTokens real e contextBreakdown estimado por fontes; conversa-longa.sh imprime o promptTokens por turno. Com testes"

## Clarifications

### Session 2026-11-29

- Q: Which real count does `promptTokens` represent when a turn makes several model calls? → A:
  **Only the first call**, the one that carries the context the turn assembled (instructions, tools,
  memories, history, message). Then `promptTokens` can be compared directly with
  `contextBreakdown.total`, and it measures how the context grows turn by turn. The later calls in
  the loop, the reflection calls and the cost of the whole turn are out of scope.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - See the real prompt size of each chat turn (Priority: P1)

As the OpsPilot developer, I want every `/chat` response to report how many prompt tokens the model
provider actually counted for that turn. Then I can see how much context a turn really costs, and
how it grows as a conversation gets longer.

**Why this priority**: Features 009 and 010 add history and memories to every prompt, but today
nothing shows how big that prompt really is. The provider's own count is the only exact number, and
every later decision about trimming or compacting context depends on it.

**Independent Test**: Send one `/chat` turn using a model that reports usage. Check that the
response metrics contain `promptTokens` equal to the usage the model reported.

**Acceptance Scenarios**:

1. **Given** a model that reports prompt usage, **When** a turn completes, **Then** the response
   metrics include `promptTokens` with the provider's real count, following FR-003.
2. **Given** a turn that makes several model calls (tool use, planning, reflection), **When** it
   completes, **Then** `promptTokens` is the prompt usage of the turn's **first** model call only,
   and not of any later call.
3. **Given** a model that reports no usage, **When** a turn completes, **Then** `promptTokens` is
   `null`. It is never replaced by an estimate, and the turn itself succeeds normally.

---

### User Story 2 - See which sources fill the context (Priority: P2)

As the OpsPilot developer, I want each `/chat` response to include an estimated breakdown of the
context by source (instructions, tool definitions, recalled memories, conversation history, the new
message). Then I can tell what is making the prompt grow.

**Why this priority**: A single real number shows *that* the context grows, but not *why*. An
estimate per source is cheap, deterministic and good enough to compare sources, even though only
the total is exact.

**Independent Test**: Send a turn with a known history, known recalled memories and a known
message. Check that each breakdown entry equals the estimate of that source's text, and that the
total equals the sum of the entries.

**Acceptance Scenarios**:

1. **Given** a turn with history and recalled memories, **When** it completes, **Then**
   `contextBreakdown` has one estimated entry per source plus a total equal to the sum of the
   entries.
2. **Given** a new conversation with no `userId`, **When** it completes, **Then** the `history`
   and `memories` entries are 0.
3. **Given** the same inputs, **When** the breakdown is computed twice, **Then** the results are
   identical, because the estimate is deterministic.

---

### User Story 3 - Watch the context grow over a long conversation (Priority: P3)

As the OpsPilot developer, I want the long-conversation script (`scripts/conversa-longa.sh`, 30 turns
in one conversation) to print the real `promptTokens` of every turn. Then I can watch the prompt
grow turn by turn and compare it with the local estimate.

**Why this priority**: It only reads the metrics from User Stories 1 and 2, but it turns them into a
repeatable experiment on a realistic on-call session.

**Independent Test**: Run the script against a running API. Each printed turn line shows the
`promptTokens` returned by that turn, or `n/a` when it is `null`.

**Acceptance Scenarios**:

1. **Given** a running API with a model that reports usage, **When** the script runs, **Then**
   every turn line shows that turn's `promptTokens` as a number.
2. **Given** a turn whose `promptTokens` is `null`, **When** the script prints it, **Then** it shows
   `n/a` and keeps going.
3. **Given** messages with accented characters, **When** the script estimates tokens locally,
   **Then** it counts characters, not bytes, and so matches the server-side estimate for the same
   text.

### Edge Cases

- **Empty text**: the estimate of empty text is 0.
- **Partial usage**: only the first call matters. If it reports usage, that number is used even
  when later calls report nothing. If it reports none, the result is `null` even when later calls
  do report usage (FR-004).
- **Failed or aborted turn**: no metrics are returned (the HTTP error contract is unchanged), and no
  partial count leaks into a later turn.
- **Reflection enabled**: with `reflect: true`, the critic and the regenerator run after the
  strategy's first call. Their calls are counted in `llmCalls` but not in `promptTokens`, so the
  same turn gives the same `promptTokens` with or without reflection.
- **Background learning**: the learning reflector (feature 011) runs after the response is returned,
  so its model call can't be, and isn't, counted in that turn's `promptTokens`.
- **Very long conversation**: history is capped at 12 messages (feature 009), so the `history`
  entry stops growing once the conversation passes that cap.
- **Privacy**: metrics carry only numbers. No prompt text, memory or message content is added to
  the response metrics or to the logs.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The system MUST provide one deterministic token-estimation rule: the estimate of a
  text is its character count divided by 4, rounded down (empty text is 0, and the result is never
  negative). Every estimate in this feature MUST use this single rule.
- **FR-002**: The system MUST read the real prompt usage that the model provider reports for each
  model call in a chat turn, without making any extra model call.
- **FR-003**: The `promptTokens` of a turn MUST be the prompt usage that the provider reported for
  the turn's **first** model call, which is the call that carries the assembled context. It MUST
  NOT include any of the following:
  - later calls in the ReAct or Plan-and-Execute loop;
  - the reflection layer's calls (critic and regeneration);
  - background learning.
- **FR-004**: When the first call reported no prompt usage, `promptTokens` MUST be `null`, even if
  later calls in the turn did report it. It MUST NOT be replaced by an estimate or by a later
  call's usage. The turn result MUST NOT change.
- **FR-005**: Every successful `/chat` response MUST include `promptTokens` in its metrics, next to
  the existing `llmCalls`, `latencyMs`, `historyMessages` and `recalledMemories`, which stay
  unchanged.
- **FR-006**: Every successful `/chat` response MUST include a `contextBreakdown` in its metrics,
  estimated with FR-001. It holds one entry per source of the context assembled for the turn:
  - `instructions`: the fixed system and answer-style instructions;
  - `tools`: the definitions of the tools offered in this turn, including per-user memory tools;
  - `memories`: the recalled-memories block (feature 010);
  - `history`: the conversation-history block (feature 009);
  - `message`: the new user message;
  - `total`: the sum of the entries above.
- **FR-007**: A source that is absent in a turn MUST be reported as 0, never omitted, so every
  response has the same breakdown shape.
- **FR-008**: The breakdown MUST be clearly labelled as an estimate and `promptTokens` as the real
  count, so the two are never confused. The system MUST NOT adjust either one to make them match.
- **FR-009**: Measuring tokens MUST NOT fail a turn. Any measurement error MUST be logged, without
  prompt content, and the affected metric MUST fall back to `null` (`promptTokens`) or to the
  entries it could still compute (`contextBreakdown`).
- **FR-010**: The `/chat` response schema MUST validate the new metrics at the HTTP boundary, and
  existing clients that ignore the new fields MUST keep working.
- **FR-011**: `scripts/conversa-longa.sh` MUST be versioned with the feature and MUST print, for
  each turn, the real `promptTokens` returned by `/chat` (or `n/a` when it is `null`). Its local
  estimate MUST apply the FR-001 rule to characters, not bytes.
- **FR-012**: The estimation rule, the real-usage reading and the breakdown MUST have automated
  tests that need no network and no real model (fake models that report a known usage).

### Key Entities

- **Token estimate**: a non-negative whole number derived from a text by the FR-001 rule. It is
  deterministic and approximate.
- **Prompt usage**: the prompt token count the model provider reports for one model call. It may be
  missing.
- **Prompt tokens (turn)**: the real count for a chat turn, equal to the prompt usage of the turn's
  first model call (FR-003), or `null`.
- **Context breakdown**: the estimated tokens per context source (`instructions`, `tools`,
  `memories`, `history`, `message`) plus their `total`.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of successful `/chat` responses include `promptTokens` (a number or `null`) and a
  complete `contextBreakdown` with all six entries.
- **SC-002**: With a model that reports usage, `promptTokens` equals the usage reported for the
  first call in 100% of the tested turns, including multi-call and reflection turns. In those
  turns, the later calls' usage never changes the value.
- **SC-007**: For a turn that uses no tools, `promptTokens` and `contextBreakdown.total` measure the
  same assembled context. The developer can therefore read the gap between them as the error of
  the chars/4 estimate.
- **SC-003**: For a fixed input, the breakdown is identical across repeated runs, and its `total`
  always equals the sum of its entries.
- **SC-004**: Over the 30-turn long-conversation run, the script prints one `promptTokens` value per
  turn (30 of 30 lines), and the developer can see the context growth without any other tool.
- **SC-005**: Measurement adds no extra model calls: `llmCalls` for a turn is the same with and
  without this feature.
- **SC-006**: A failure in measurement never turns a successful turn into an error (0 failed turns
  caused by measurement in the tests).

## Assumptions

- **Real usage source**: the real count is whatever the model provider reports for each call (via
  OpenRouter). No local tokenizer is added; the chars/4 rule is the only estimate.
- **What "characters" means**: they are the characters of the text as the application stores it,
  not its UTF-8 bytes, so accented Portuguese text is not over-counted.
- **What the breakdown covers**: it estimates the context *assembled for the turn* (what goes into
  the first model call). Tool results and intermediate messages that pile up during a ReAct or
  Plan-and-Execute loop are not a separate source, so they show up in the real count and not in the
  breakdown.
- **Out of scope**: completion tokens and cost, trimming or compressing the context, limits or
  alerts based on token counts, per-call detail in the response, and metrics for the MCP server and
  the benchmark. These can build on this feature later.
- **The script already exists**: `scripts/conversa-longa.sh` is in the working tree but not yet
  versioned, and it already reads `.metrics.promptTokens`. This feature versions it and fixes its
  local estimate to count characters. It keeps its 30 turns and its turn-3 "freeze" decision.
- **Script testing**: the script is checked by running it manually against the API. The automated
  tests cover the TypeScript code only.
