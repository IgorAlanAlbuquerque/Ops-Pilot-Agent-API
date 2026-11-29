---

description: "Task list for feature 014: Context Builder with Per-Section Budgets"
---

# Tasks: Context Builder with Per-Section Budgets

**Input**: Design documents from `/specs/014-context-budget-builder/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/context-builder.md, quickstart.md

**Tests**: Required. FR-013 asks for them ("tetos baixos cortam na ordem certa"), and constitution
III makes them part of the delivery. They use `node:test` via `tsx`, literal low limits,
`SqliteConversationStore(":memory:")`, recording fake strategies, `FakeListChatModel`, and the fake
summarizer and embedder. They make no network calls and no real model calls. Within each story,
write the tests first and confirm they fail.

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
  before any change.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: The builder's types and default limits, which every story uses. When this phase ends,
the behavior is unchanged and the build is green.

**⚠️ CRITICAL**: No user story work can begin until this phase is complete.

- [X] T002 Create `src/context/context-builder.ts` with the types and constants from
  `contracts/context-builder.md`. Add no logic yet.
  - `ContextBudgets`: `{ summary: number; window: number; memories: number }`, each an
    "int ≥ 0" in estimated tokens.
  - `DEFAULT_CONTEXT_BUDGETS`: `Object.freeze({ summary: 200, window: 1200, memories: 300 })`.
  - `ContextSections`: `{ message: string; summary: string | null; history: readonly
    ConversationMessage[] /* oldest first */; memories: readonly RecalledMemory[] /* recall order */ }`.
  - `ContextTrim`: `{ historyMessagesDropped: number; memoriesDropped: number; summaryTruncated:
    boolean }`.
  - `BuiltContext`: `{ prompt: string; memories: RecalledMemory[]; summary: string | null; history:
    ConversationMessage[]; estimates: { memories: number; summary: number; history: number;
    message: number }; trim: ContextTrim }`.

  Import types only: `ConversationMessage` from `../models/conversation-store.ts` and
  `RecalledMemory` from `../memory/memory-store.ts`. Add a module doc comment stating that the
  builder is pure, never receives the fixed instructions or the tool definitions (research R2),
  and never cuts the message. Run `npm run typecheck`.

**Checkpoint**: The types compile and nothing uses them yet.

---

## Phase 3: User Story 1 - Keep every turn's context within known limits (Priority: P1) 🎯 MVP

**Goal**: One builder assembles every chat turn's context for every strategy. Each budgeted section
is at or under its limit, the message is never cut, and a turn that fits gets the exact
pre-feature prompt.

**Independent Test**: Run chat turns with a long conversation, a summary and recalled memories
through `react`, `plan-and-execute` and `react` with reflection, using recording fakes and low
limits. Each strategy receives the same built prompt, each `contextBreakdown` budgeted entry is at
or under its limit, and the message ends the prompt verbatim.

### Tests for User Story 1 ⚠️

> **NOTE: Write these tests FIRST, ensure they FAIL before implementation**

- [X] T003 [P] [US1] Create `src/context/context-builder.test.ts` with the bounds and invariant
  tests for `buildContext`. Build messages as `{ id, conversationId: "c", role, content, createdAt:
  new Date(0) }` and memories as `{ memory: { id, userId: "u", fact, … }, score }`, typed as
  `RecalledMemory`. Tests:
  1. With every limit large (e.g. 10_000), `prompt` equals the literal
     `${formatMemoriesBlock(m)}\n\n${formatSummaryBlock(s)}\n\n${formatHistoryBlock(h)}\nMSG`. The
     kept sections equal the inputs, and `trim` is `{ historyMessagesDropped: 0, memoriesDropped:
     0, summaryTruncated: false }` (FR-009).
  2. With all sections empty (`summary: null`, `[]`, `[]`), `prompt === message` and every estimate
     but `message` is 0.
  3. With low limits (e.g. `{ summary: 25, window: 40, memories: 20 }`) and over-limit inputs,
     `estimates.summary <= 25`, `estimates.history <= 40` and `estimates.memories <= 20`, and each
     estimate equals `estimateTokens` of the corresponding `format*Block` of the kept content
     (data-model invariant 1).
  4. A 5_000-character message under limits of `{ 0, 0, 0 }` and of `{ 1, 1, 1 }` is returned with
     `prompt.endsWith(message)` and `estimates.message === estimateTokens(message)` (FR-002,
     SC-002).
  5. Cutting one section leaves the other two sections, as kept, deep-equal to a build where only
     that section's limit is large (FR-008).
  6. Two calls with the same input and limits give deep-equal results, and the input arrays and
     objects are not mutated (FR-011).
- [X] T004 [P] [US1] In `src/services/chat.test.ts`, add a test with a `contextBudgets` dependency
  (e.g. `{ summary: 30, window: 60, memories: 25 }`) and recording strategies registered as both
  `react` and `plan-and-execute`. Use a seeded conversation of about 12 long messages, a stored
  summary (via `conversations.saveSummary`) and a memory store with the fake embedder. Run the
  same message three times: `react` without reflection, `plan-and-execute` without reflection, and
  `react` with `reflect: true` (critic: `FakeListChatModel` that approves).
  - All three strategies receive the same `input.input`, and it ends with the raw message.
  - `metrics.historyMessages` and `metrics.recalledMemories` equal the kept counts, which are
    smaller than the inputs.
  - `contextBreakdown.history <= 60`, `summary <= 30` and `memories <= 25`.

  Add one more test with no `contextBudgets`: the defaults apply, and the existing exact-prompt
  tests stay unchanged (FR-001, US1 scenarios 1–3).

### Implementation for User Story 1

- [X] T005 [US1] Implement `fitSummary(summary, budget)` in `src/context/context-builder.ts`
  (research R4):
  1. Return `null` for `null` or `""`.
  2. Return the summary unchanged when `estimateTokens(formatSummaryBlock(summary)) <= budget`.
  3. Otherwise compute `H` = the code points of the summary header line plus its newline, i.e.
     `[...formatSummaryBlock(summary)].length - [...summary].length`, and
     `allowance = budget - Math.ceil(H / 4)`.
  4. Return `null` when `allowance <= 0`. Otherwise return
     `truncateToTokens(summary, allowance)`, or `null` when that result is `""`.

  The function MUST guarantee `estimateTokens(formatSummaryBlock(result ?? "")) <= budget`.
- [X] T006 [US1] Implement `fitHistory(history, budget)` in `src/context/context-builder.ts`
  (research R4):
  1. Walk from the newest message (last index) backwards, prepending one message at a time.
  2. Stop at the first message whose addition makes `estimateTokens(formatHistoryBlock(candidate))
     > budget`, without skipping it to keep older ones.
  3. Return the kept suffix, oldest first, as a new array (`[]` when even the newest doesn't fit).
     Never shorten a message.
- [X] T007 [US1] Implement `fitMemories(memories, budget)` in `src/context/context-builder.ts`
  (research R4):
  1. Order the indices by `score` ascending, breaking ties by recall index descending.
  2. Remove entries in that order while `estimateTokens(formatMemoriesBlock(kept)) > budget`.
  3. Return the kept entries in their original recall order, as the same `RecalledMemory` objects.
     Never alter `memory.fact`.
- [X] T008 [US1] Implement `buildContext(sections, budgets)` in `src/context/context-builder.ts`:
  1. Apply `fitMemories`, `fitSummary` and `fitHistory`, each with only its own limit.
  2. Compose with
     `composeInputWithMemories(composeInputWithSummary(composeInputWithHistory(message, history), summary), memories)`
     (research R5).
  3. Return `estimates` as `estimateTokens` of `formatMemoriesBlock(kept)`,
     `formatSummaryBlock(kept)`, `formatHistoryBlock(kept)` and `message`.
  4. Return `trim` as `{ historyMessagesDropped: input.history.length - kept.length,
     memoriesDropped: input.memories.length - kept.length, summaryTruncated: input.summary is a
     non-empty string && kept !== input.summary }`.

  Import the `format*Block` and `compose*` helpers from `../agents/conversation-history.ts`,
  `../agents/conversation-summary.ts` and `../agents/memory-context.ts`, and `estimateTokens` and
  `truncateToTokens` from `./tokens.ts`. T003 passes.
- [X] T009 [US1] Wire the builder into `src/services/chat.ts`:
  1. Add `contextBudgets?: ContextBudgets` to `ChatServiceDependencies`, with the doc comment
     "Per-section limits; defaults to DEFAULT_CONTEXT_BUDGETS", and resolve it once in
     `createChatService`.
  2. In `run`, after `buildHistory` and `safeRecall`, call `buildContext({ message:
     request.message, summary, history, memories: recalled }, budgets)`.
  3. Replace the `withConversationHistory(withConversationSummary(withRecalledMemories(core, …)))`
     chain with `core.run({ input: built.prompt, maxIterations: 10, responseStyle: "structured" },
     runContext)`. `core` stays `withReflection(baseStrategy, …)` or `baseStrategy`.
  4. Make `historyMessages` = `built.history.length` and `recalledMemories` =
     `built.memories.length`.
  5. Change `contextBreakdownFor` to take `firstCallEstimate` and `built.estimates`, so it no longer
     re-formats the blocks. Keep its `validEstimate` fallback and the try/catch that logs no
     content.
  6. Update the composition-order comment to name the builder.

  Summarization (`buildHistory`) and `safeRecall` are unchanged (research R8). T004 passes.
- [X] T010 [US1] Delete the decorators, whose only caller was `chat.ts`:
  - `withConversationHistory` from `src/agents/conversation-history.ts`;
  - `withConversationSummary` from `src/agents/conversation-summary.ts`;
  - `withRecalledMemories` from `src/agents/memory-context.ts`;
  - the now-unused `ReasoningStrategy` type imports.

  Update the remaining doc comments that say "Decorator", or that the blocks are composed by
  decorators, to say they are composed by `buildContext`. Keep every `format*Block` and `compose*`
  function.
- [X] T011 [US1] Remove the decorator-only tests ("withConversationHistory forwards…",
  "withRecalledMemories forwards…", "withConversationSummary composes…") from
  `src/agents/conversation-history.test.ts`, `src/agents/memory-context.test.ts` and
  `src/agents/conversation-summary.test.ts`. Keep the pure `format*Block` and `compose*` tests.
  Then run `npm run typecheck` and `npm run test` and fix any reference to the removed exports.

**Checkpoint**: Every strategy gets its context from `buildContext`, each budgeted section is
within its limit, and a turn that fits gets an identical prompt. US1 is shippable as the MVP.

---

## Phase 4: User Story 2 - Cut the least valuable content first (Priority: P2)

**Goal**: Prove, with low limits, that each section loses the least valuable content first: the
oldest messages, the lowest-score memories, and the summary text only when it exceeds its own
limit.

**Independent Test**: Build contexts with messages and memories of known sizes and scores under
tiny limits, and check exactly which items are kept and in what order.

### Tests for User Story 2 ⚠️

> These tests pin the cut order that T005–T007 implement. Write them before changing any `fit*`
> helper, and fix the helper if one fails.

- [X] T012 [US2] In `src/context/context-builder.test.ts`, add the `fitHistory` order tests
  (FR-005):
  1. With 6 equal-size messages and a limit that fits exactly 3 (computed in the test as
     `estimateTokens(formatHistoryBlock(last3))`), the result is the last 3, in order.
  2. A large message at index 3 of 6, with a limit that fits messages 4–5 plus the large one minus
     one token, keeps only 4–5. Older small messages 0–2 are not kept past it (no gaps).
  3. The newest message alone over the limit gives `[]`, and `buildContext` then has no "Histórico
     recente" header in `prompt` and `estimates.history === 0`.
  4. A limit of `0` gives `[]`.
  5. The kept contents are the original strings, unshortened.
- [X] T013 [US2] In `src/context/context-builder.test.ts`, add the `fitMemories` order tests
  (FR-006):
  1. Memories recalled as `[0.9, 0.5, 0.7]` under a limit that fits two keep `[0.9, 0.7]` in
     recall order, so the 0.5 one is dropped.
  2. A limit that fits one keeps only `0.9`.
  3. Equal scores `[0.6, 0.6]` with room for one keep the first (the later one is dropped first).
  4. A low-score large memory goes before a high-score small one, even when that alone would have
     been enough (R4: no knapsack).
  5. Kept `memory.fact` strings are identical to the input.
  6. A limit of `0`, or a limit below the header's own estimate, gives `[]` and no memory header in
     `prompt`.
  7. No dropped memory scores higher than a kept one, checked over a small table of cases
     (data-model invariant 4).
- [X] T014 [US2] In `src/context/context-builder.test.ts`, add the `fitSummary` tests (FR-007):
  1. A summary whose block fits is returned identical (`summaryTruncated: false`).
  2. A 600-character summary under a limit of 40 is shortened, its block estimate is `<= 40`, it is
     a prefix of the original (ignoring the trailing `…`), and `summaryTruncated` is `true`.
  3. A limit below the header's estimate (e.g. 5) gives `null`, so `prompt` has no "Resumo da
     conversa anterior" header and `summaryTruncated` is `true`.
  4. A limit of `0` gives `null`.
  5. `null` and `""` give `null` with `summaryTruncated: false`.
  6. For every limit from 0 to 60, `estimateTokens(formatSummaryBlock(result ?? "")) <= limit`.
- [X] T015 [US2] In `src/services/chat.test.ts`, add the end-to-end cut-order tests:
  1. With `contextBudgets.window` sized to fit only the last 2 messages of a seeded 8-message
     conversation, the strategy input contains the last assistant answer and the last user message,
     and none of the older contents.
  2. With `contextBudgets.memories` sized for one fact and the table embedder giving three memories
     known scores, only the best-scoring fact is in the input.
  3. Using the existing 30-turn fake-summarizer flow with `contextBudgets.window: 30`, the
     summarizer is still called on turns 9, 13, 17, 21, 25 and 29 only, `conversations.summary`
     covers the same counts as without limits, and every stored message is unchanged (FR-011,
     research R8).
  4. After a turn with a low summary limit, `conversations.summary(id).content` is still the full
     stored text.

**Checkpoint**: The cut order is pinned by tests at the builder level and through the chat service.

---

## Phase 5: User Story 3 - Tune the limits per environment and see what was cut (Priority: P3)

**Goal**: The limits come from `CONTEXT_BUDGET_SUMMARY`, `CONTEXT_BUDGET_WINDOW` and
`CONTEXT_BUDGET_MEMORIES`, with defaults and a warning for invalid values, and every `/chat`
response reports what was cut in `metrics.contextTrim`.

**Independent Test**: `readContextBudgets` with custom, missing, blank and invalid values returns
the expected limits and warnings, and a `/chat` turn over its limits returns a valid `contextTrim`
with non-zero counts.

### Tests for User Story 3 ⚠️

> **NOTE: Write these tests FIRST, ensure they FAIL before implementation**

- [X] T016 [P] [US3] In `src/context/context-builder.test.ts`, add the `readContextBudgets(env,
  warn)` tests, passing a recording `warn` (FR-004, research R6):
  1. `{}` returns `DEFAULT_CONTEXT_BUDGETS` with 0 warnings.
  2. `{ CONTEXT_BUDGET_WINDOW: "500" }` returns `{ summary: 200, window: 500, memories: 300 }`.
  3. `" 80 "` is accepted as 80 (trimmed), and `"0"` gives 0.
  4. `""` and `"   "` give the default with 0 warnings.
  5. Each of `"-1"`, `"1.5"`, `"12abc"`, `"1e3"`, `"abc"` and `"99999999999999999999"` gives the
     default and exactly one warning. The warning contains the setting name and the default
     (`"CONTEXT_BUDGET_WINDOW is not a non-negative integer; using the default 1200."`) and does
     not contain the invalid value.
  6. Three invalid settings give three warnings.
  7. The function never throws.
- [X] T017 [P] [US3] In `src/services/chat.test.ts`, add the `contextTrim` tests (FR-010):
  1. With low limits and a seeded conversation, summary and memories that exceed them,
     `metrics.contextTrim` has a positive `historyMessagesDropped`, a positive `memoriesDropped`,
     and `summaryTruncated: true` when the summary limit is below its block.
  2. A short turn with the defaults gives `{ historyMessagesDropped: 0, memoriesDropped: 0,
     summaryTruncated: false }`.
  3. `historyMessages + contextTrim.historyMessagesDropped` equals the number of word-for-word
     messages before the cut.
- [X] T018 [P] [US3] In `src/http/server.test.ts`:
  1. A `/chat` response includes `metrics.contextTrim` with the three fields. Without the schema
     change, Zod would strip it.
  2. A chat service stub returning a malformed `contextTrim` (e.g. `memoriesDropped: -1` or a
     missing `summaryTruncated`) gives the existing 500 response.

### Implementation for User Story 3

- [X] T019 [US3] Implement `CONTEXT_BUDGET_ENV` and `readContextBudgets` in
  `src/context/context-builder.ts`:
  - `CONTEXT_BUDGET_ENV` is `Object.freeze({ summary: "CONTEXT_BUDGET_SUMMARY", window:
    "CONTEXT_BUDGET_WINDOW", memories: "CONTEXT_BUDGET_MEMORIES" })`.
  - `readContextBudgets(env, warn = console.error)` parses each setting with one Zod schema:
    `z.string().trim().regex(/^\d+$/).transform(Number).refine(Number.isSafeInteger)`.
  - An absent or blank value gives the default, silently.
  - A value that passes the schema is used.
  - Anything else gives the default and calls `warn` once with
    `` `${name} is not a non-negative integer; using the default ${default}.` ``. The value itself
    is never logged.

  T016 passes.
- [X] T020 [US3] In `src/services/chat.ts`, add `contextTrim: ContextTrim` to `ChatResult.metrics`
  and set it to `built.trim`. Also add a short doc comment: "What the per-section limits cut on
  this turn (feature 014)". T017 passes.
- [X] T021 [US3] In `src/http/server.ts`, add to `chatResultSchema.metrics`:

  ```ts
  contextTrim: z.object({
    historyMessagesDropped: z.number().int().nonnegative(),
    memoriesDropped: z.number().int().min(0).max(RECALL_LIMIT),
    summaryTruncated: z.boolean(),
  })
  ```

  Add a doc comment pointing to feature 014. T018 passes.
- [X] T022 [US3] In `src/index.ts`, read the limits once with
  `const contextBudgets = readContextBudgets(process.env);` before creating the chat service, and
  pass `contextBudgets` to `createChatService`. Then add one `console.info` line after the
  "listening" message with the applied limits, e.g.
  `Context budgets (estimated tokens): summary 200, window 1200, memories 300.`, which contains no
  conversation content.

**Checkpoint**: The limits can be tuned through the environment, and every response shows what was
cut.

---

## Phase 6: Polish & Cross-Cutting Concerns

**Purpose**: Guidance, scripts and final validation.

- [X] T023 [P] Update `.github/copilot-instructions.md`, keeping the existing Portuguese style:
  1. Replace "sempre por composição (decorators), sem mudar ReAct, Plan-and-Execute nem a
     reflexão" with: the prompt is assembled only by `buildContext` in
     `src/context/context-builder.ts`, for every strategy.
  2. Add the per-section limits, with their `CONTEXT_BUDGET_*` settings and defaults (resumo 200,
     janela 1200, memórias 300), how each is cut (mais antigas primeiro, menor score primeiro,
     resumo encurtado), that system, tools and the new message are never cut, and the
     `metrics.contextTrim` field.
  3. Correct "nada é descartado" in the summarization bullet: messages stay stored, but the window
     limit can leave unsummarized ones out of a turn's prompt.
- [X] T024 [P] Update `scripts/conversa-longa.sh` to also print `metrics.contextTrim` per turn
  (e.g. `cut h=<historyMessagesDropped> m=<memoriesDropped> s=<summaryTruncated>`) with `jq`, and
  document the `CONTEXT_BUDGET_*` settings in its header comment.
- [X] T025 Search `src/` and `scripts/` for `withConversationHistory`, `withConversationSummary`
  and `withRecalledMemories`, and confirm 0 matches. Confirm that `src/context/context-builder.ts`
  doesn't read `process.env` (only `src/index.ts` does) and that nothing under `src/agents/`
  imports `context-builder.ts` (no import cycle).
- [X] T026 Run `npm run typecheck` and `npm run test` and confirm both pass with no network access.
- [ ] T027 Run the manual validation in `specs/014-context-budget-builder/quickstart.md` sections 2
  and 3 (low limits through `npm run dev` with `scripts/conversa-longa.sh`, and an invalid
  `CONTEXT_BUDGET_WINDOW`). Record the observed `contextBreakdown` and `contextTrim` values.
  _Not run in this environment: it needs a live server, an OpenRouter key, network access and `jq`.
  The script's cut column and the startup/warning lines are wired and syntax-checked; run this when
  a configured environment is available._

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: no dependencies.
- **Foundational (Phase 2)**: depends on T001 and blocks every story.
- **US1 (Phase 3)**: depends on Phase 2. This is the MVP.
- **US2 (Phase 4)**: depends on US1's `fit*` helpers (T005–T007) and on the chat wiring (T009)
  for T015.
- **US3 (Phase 5)**: depends on Phase 2, on `buildContext` producing `trim` (T008) and on the chat
  wiring (T009). T016 and T019 (`readContextBudgets`) only need Phase 2.
- **Polish (Phase 6)**: depends on every story that is delivered.

### Within Each Story

- Write the tests first and see them fail, then implement.
- In `src/context/context-builder.ts`, the order is T005 → T006 → T007 → T008, then T019. The tasks
  share one file, so none of them runs in parallel with another.
- In US1, T009 needs T008, and T010 and T011 need T009.
- In US3, T020 needs T009, T021 is independent of T020 (different file), and T022 needs T019.

### Parallel Opportunities

- T003 and T004 (different test files).
- T012, T013 and T014 are independent of each other but edit the same file, so they run in sequence.
- T016, T017 and T018 (three different test files).
- T021 can run alongside T019 and T020 (different files).
- T023 and T024 (docs and script).

---

## Parallel Example: User Story 1

```bash
# Write both US1 test files together:
Task: "Bounds and invariant tests for buildContext in src/context/context-builder.test.ts"
Task: "Every strategy gets the same built prompt, in src/services/chat.test.ts"
```

## Parallel Example: User Story 3

```bash
Task: "readContextBudgets tests in src/context/context-builder.test.ts"
Task: "contextTrim chat tests in src/services/chat.test.ts"
Task: "contextTrim response schema tests in src/http/server.test.ts"
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Phase 1 (T001) and Phase 2 (T002).
2. Phase 3 (T003–T011): every turn's context is bounded per section, for every strategy, with the
   default limits.
3. **Stop and validate**: run `npm run test`. Then check `contextBreakdown` on a long conversation
   with `npm run dev`.

### Incremental Delivery

1. US1: limits enforced, with the decorators replaced by the builder.
2. US2: the cut order pinned by tests, with any `fit*` fix they reveal.
3. US3: environment configuration and `contextTrim` in the response.
4. Polish: guidance, the script and the manual quickstart.

---

## Notes

- `src/context/context-builder.ts` stays pure. Only `src/index.ts` reads `process.env`
  (constitution II).
- Messages and memories are only ever removed whole. Only the summary text is shortened.
- The system prompt, the tool definitions and the new message never reach the builder's cutting
  logic.
- Commit after each phase, in small, revertible steps (constitution V).
