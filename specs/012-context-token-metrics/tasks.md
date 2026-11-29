---

description: "Task list for feature 012: Context Token Metrics"
---

# Tasks: Context Token Metrics

**Input**: Design documents from `/specs/012-context-token-metrics/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/chat-metrics.md, quickstart.md

**Tests**: The spec requires tests ("Com testes", FR-012). Each story writes its tests first, and
they must fail before the implementation. Tests use no network and no real model.

**Organization**: Tasks are grouped by user story so each one can be implemented and tested on its
own.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (US1, US2, US3)

## Path Conventions

- A single project. Sources live in `src/`, tests sit next to them as `*.test.ts`, and scripts live
  in `scripts/`.

---

## Phase 1: Setup

**Purpose**: There are no new dependencies (plan, Technical Context), so only the baseline is
recorded.

- [X] T001 Record the baseline before any change.
  - Run `npm run test` and `npm run typecheck`; both must pass.
  - Record the fingerprint of `data/opspilot.db` (SHA-256, first 12 characters) so T029 can confirm
    the database is untouched.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: The token module and the optional metric fields that every story builds on.

**⚠️ CRITICAL**: No user story work can begin until this phase is complete.

- [X] T002 [P] Write the failing tests in `src/context/tokens.test.ts`.
  - **`estimateTokens`** counts code points, not UTF-16 units or bytes (R1):
    - `""` gives 0, `"abc"` gives 0, `"abcd"` gives 1, and 9 ASCII characters give 2;
    - `"decisão ação"` (12 code points) gives 3;
    - `"🔥🔥🔥🔥"` (4 code points, 8 UTF-16 units) gives 1.
  - **`readPromptTokens(LLMResult)`**:
    - it returns `generations[0][0].message.usage_metadata.input_tokens`;
    - when that is missing, it falls back to `llmOutput.tokenUsage.promptTokens`;
    - it returns `null` for missing, negative, fractional, `NaN` or non-number values, and for empty
      `generations`.
  - **`FirstCallUsageRecorder`**:
    - `awaitHandlers` is `true`, and `promptTokens` is `null` before any call;
    - after `handleLLMEnd` with 111 and then 222, it is 111;
    - if the first `handleLLMEnd` has no usage, it is `null` even after a later end reports 222;
    - a `handleLLMEnd` that throws internally leaves the value `null` and does not throw.
  - **`estimateToolDefinitions(tools)`** equals the sum of
    `estimateTokens(JSON.stringify(convertToOpenAITool(tool)))`, and gives 0 for `[]`.
  - **`buildContextBreakdown(parts)`**:
    - it returns `method: "chars/4"`;
    - `total` equals `instructions + tools + memories + history + message`;
    - it is deterministic for the same input.
- [X] T003 Implement `src/context/tokens.ts`, following `contracts/chat-metrics.md` (module
  section) and research R1–R3 and R6.
  - `CHARS_PER_TOKEN = 4`.
  - `estimateTokens(text)` returns `Math.floor([...text].length / CHARS_PER_TOKEN)`.
  - `readPromptTokens(output)` follows the order `usage_metadata.input_tokens` →
    `llmOutput.tokenUsage.promptTokens` → `null`. It accepts only
    `Number.isSafeInteger(n) && n >= 0`.
  - `FirstCallUsageRecorder extends BaseCallbackHandler`:
    - `name = "first-call-usage"`, and `awaitHandlers = true` is set in the constructor;
    - it records only the **first** `handleLLMEnd`. The body is wrapped in try/catch, and an error
      gives `null`;
    - a `promptTokens` getter returns `number | null`.
  - `estimateToolDefinitions(tools)` uses `convertToOpenAITool` from
    `@langchain/core/utils/function_calling`. On any error it returns 0 and logs
    `console.error("Tool definition estimate failed.")`, with no tool content.
  - Export `ContextBreakdown` and `buildContextBreakdown`.
  - Every function is pure except the recorder's state, with no I/O, and no text is logged.
  - Make T002 pass.
- [X] T004 Extend `ReasoningMetrics` in `src/agents/types.ts` with two **optional** fields, so the
  bench, the arena, the MCP server and the test fakes compile unchanged:
  - `promptTokens?: number | null`, documented as "real prompt tokens of the run's first model
    call; null when the provider reported none";
  - `firstCallEstimate?: { instructions: number; tools: number }`, documented as "chars/4 estimate
    of the first call's fixed parts".

**Checkpoint**: `npm run typecheck` passes and the `tokens.test.ts` tests are green.

---

## Phase 3: User Story 1 — Real prompt size of each turn (Priority: P1) 🎯 MVP

**Goal**: Every successful `/chat` response carries `metrics.promptTokens`: the provider's real
prompt usage for the turn's **first** model call, or `null` (FR-002–FR-005, FR-009, FR-010).

**Independent Test**: Run a ReAct turn whose scripted model reports 111 for the first call and 222
for the second. The response has `promptTokens: 111`, and `llmCalls` is unchanged.

### Tests for User Story 1 ⚠️ (write first; they must fail)

- [X] T005 [P] [US1] Add usage tests to `src/agents/strategies.test.ts`.
  - **Scripted model**: add a local `ScriptedUsageModel extends BaseChatModel`. Its `_generate`
    shifts queued `AIMessage`s, which carry `usage_metadata`. `bindTools` returns `this`. Research
    R2 proved this works.
  - **ReAct**: run one tool call (`list_alerts`, usage 111), then a final answer (usage 222). It
    must report `metrics.promptTokens === 111` and `llmCalls === 2`.
  - **ReAct without usage**: messages without `usage_metadata` give `promptTokens === null`.
  - **Plan-and-Execute**: the planner (usage 50), the executor (60) and the replanner `end` (70)
    give `promptTokens === 50`.
  - **First call without usage**: when the first call reports none and later calls do, the result
    is `null`.
- [X] T006 [P] [US1] Add tests to `src/agents/reflection.test.ts`.
  - `withReflection` over a fake base that returns
    `metrics: { llmCalls: 1, latencyMs: 1, promptTokens: 321, firstCallEstimate: { instructions: 5, tools: 7 } }`.
  - With an approving critic, the result keeps `promptTokens: 321` and that `firstCallEstimate`,
    and `llmCalls` grows only by the critic's calls.
  - The same holds with `maxReflections: 0`, and when a regeneration happens.
- [X] T007 [P] [US1] Add tests to `src/services/chat.test.ts`.
  - With a fake strategy that reports `promptTokens: 123`, the `ChatResult.metrics.promptTokens` is
    123.
  - With a fake that reports no `promptTokens`, it is `null`.
  - The existing metrics (`llmCalls`, `latencyMs`, `historyMessages`, `recalledMemories`) are
    unchanged.
- [X] T008 [P] [US1] Add tests to `src/http/server.test.ts`.
  - A response with `promptTokens: 42` is returned as-is, and one with `promptTokens: null` is
    accepted.
  - The `400`, `404` and `504` responses still carry no `metrics`.

### Implementation for User Story 1

- [X] T009 [US1] Wire the recorder into `src/agents/react.ts`.
  - Create `new FirstCallUsageRecorder()` per `run`.
  - Pass `callbacks: [recorder]` in the `agent.stream(...)` config, next to `recursionLimit` and
    `streamMode`.
  - Set `metrics.promptTokens = recorder.promptTokens`.
  - Do not change `llmCalls`.
- [X] T010 [US1] Wire the recorder into `src/agents/plan-and-execute.ts` in the same way.
  - Create one recorder per `run`.
  - Pass `callbacks: [recorder]` in the `graph.invoke(...)` config, next to `recursionLimit: 32`.
    LangGraph propagates it to config-less `invokeStructuredOutput` calls (R2).
  - Set `metrics.promptTokens = recorder.promptTokens`.
- [X] T011 [US1] Pass the new fields through in `src/agents/reflection.ts`.
  - `finalResult` copies `promptTokens` and `firstCallEstimate` from `base.metrics`, for example by
    spreading `...base.metrics` before overriding `llmCalls` and `latencyMs`.
  - The `maxReflections === 0` branch already spreads `base.metrics`; keep it.
  - The critic's and regeneration's usage is never read (FR-003).
- [X] T012 [US1] Add `promptTokens: number | null` to `ChatResult.metrics` in
  `src/services/chat.ts`, set to `result.metrics.promptTokens ?? null`.
- [X] T013 [US1] Add `promptTokens: z.number().int().nonnegative().nullable()` to
  `chatResultSchema.metrics` in `src/http/server.ts`.
  - Run T005–T008; they must be green.

**Checkpoint**: US1 is complete. `/chat` reports the real first-call `promptTokens` or `null`, and
`npm run test` and `npm run typecheck` pass.

---

## Phase 4: User Story 2 — Which sources fill the context (Priority: P2)

**Goal**: Every successful `/chat` response carries
`metrics.contextBreakdown = { method: "chars/4", instructions, tools, memories, history, message, total }`
(FR-006–FR-010).

**Independent Test**: Use a turn with a known history, known recalled memories and a known
message. Each entry equals the `estimateTokens` of its block, `total` is the sum of the entries,
and absent sources are 0.

### Tests for User Story 2 ⚠️ (write first; they must fail)

- [X] T014 [P] [US2] Add tests to `src/agents/memory-context.test.ts`.
  - `formatMemoriesBlock([])` is `""`.
  - With memories, it equals the header plus the `- fact` lines.
  - `composeInputWithMemories(input, recalled)` still equals
    `formatMemoriesBlock(recalled) + "\n\n" + input`, with a byte-identical output. The existing
    tests must still pass.
- [X] T015 [P] [US2] Add tests to `src/agents/conversation-history.test.ts`.
  - `formatHistoryBlock([])` is `""`.
  - With history, it equals the history header, the role lines, a blank line and
    "Nova mensagem do usuário:".
  - `composeInputWithHistory` keeps a byte-identical output, and the existing tests still pass.
- [X] T016 [P] [US2] Add `firstCallEstimate` tests to `src/agents/strategies.test.ts`.
  - **ReAct**, structured style: `instructions === estimateTokens(STRUCTURED_ANSWER_STYLE)` and
    `tools === estimateToolDefinitions(<base tools + extraTools>)`. Adding one extra tool increases
    `tools`.
  - **Plan-and-Execute**: `instructions` equals the `estimateTokens` of the planner's system text,
    including the extra-tool suffix when extra tools are given. `tools` equals the
    `estimateTokens(JSON.stringify(z.toJSONSchema(planSchema)))`.
  - The `promptTokens` assertions from T005 are unaffected.
- [X] T017 [P] [US2] Add breakdown tests to `src/services/chat.test.ts`.
  - With history (2 messages), recalled memories (1), a message and a fake strategy that reports
    `firstCallEstimate: { instructions: 10, tools: 20 }`:
    - `memories === estimateTokens(formatMemoriesBlock(recalled))`;
    - `history === estimateTokens(formatHistoryBlock(history))`;
    - `message === estimateTokens(message)`;
    - `total` is the sum of the entries, and `method === "chars/4"`.
  - A new conversation without `userId` gives `history === 0` and `memories === 0`.
  - A strategy without `firstCallEstimate` gives `instructions === 0` and `tools === 0`.
  - Two identical runs give deep-equal breakdowns.
  - If the breakdown computation throws (inject it through a stubbed estimate or a strategy whose
    metrics are malformed), the turn still succeeds (FR-009).
    - *As implemented*: a strategy reporting `firstCallEstimate: { instructions: NaN, tools: -5 }`
      gives 0 for both, and the turn answers normally.
    - The strategy-internal `firstCallEstimate` is not exposed in `ChatResult.metrics`; it is
      folded into the breakdown.
- [X] T018 [P] [US2] Add tests to `src/http/server.test.ts`.
  - A full `contextBreakdown` passes the schema and is returned.
  - A breakdown with a negative or non-integer entry, or without `method`, fails validation. The
    `chatResultSchema.parse` throws, and the error handler answers `500`, as it already does for
    any invalid service result.

### Implementation for User Story 2

- [X] T019 [P] [US2] In `src/agents/memory-context.ts`, export
  `formatMemoriesBlock(recalled): string`, which returns `""` when `recalled` is empty and
  otherwise `[MEMORY_HEADER, ...lines].join("\n")`.
  - Rebuild `composeInputWithMemories` on it so its output is unchanged.
- [X] T020 [P] [US2] In `src/agents/conversation-history.ts`, export
  `formatHistoryBlock(history): string`, which returns `""` when `history` is empty and otherwise
  `[HISTORY_HEADER, ...lines, "", NEW_MESSAGE_HEADER].join("\n")`.
  - Rebuild `composeInputWithHistory` on it so its output is unchanged.
- [X] T021 [US2] In `src/agents/react.ts`, report `metrics.firstCallEstimate`.
  - `instructions` is `estimateTokens(STRUCTURED_ANSWER_STYLE)` when
    `responseStyle === "structured"`, and 0 otherwise.
  - `tools` is `estimateToolDefinitions(tools)`, over the same `tools` array passed to
    `createReactAgent`, including `extraTools`.
- [X] T022 [US2] In `src/agents/plan-and-execute.ts`, extract the planner's system text into a
  local `plannerInstructions` constant, used both in the call and in the estimate. Report
  `metrics.firstCallEstimate`.
  - `instructions` is `estimateTokens(plannerInstructions)`.
  - `tools` is `estimateTokens(JSON.stringify(z.toJSONSchema(planSchema)))`.
  - The planner's prompt text is unchanged.
  - *As implemented*: the text comes from an exported pure `plannerInstructionsFor(extraToolNames)`,
    and `planSchema` is exported. The tests then compare against the exact text instead of a copy.
- [X] T023 [US2] In `src/services/chat.ts`, add `contextBreakdown: ContextBreakdown` to
  `ChatResult.metrics`.
  - Compute it with `buildContextBreakdown`:
    - `instructions` and `tools` come from `result.metrics.firstCallEstimate`, or 0;
    - `memories` is `estimateTokens(formatMemoriesBlock(recalled))`;
    - `history` is `estimateTokens(formatHistoryBlock(history))`;
    - `message` is `estimateTokens(request.message)`.
  - Wrap the computation in try/catch. On error, log `console.error("Context breakdown failed.")`
    with no content and return the entries computed so far, with 0 for the rest, so the turn never
    fails (FR-009).
- [X] T024 [US2] In `src/http/server.ts`, add `contextBreakdown` to `chatResultSchema.metrics`:
  `z.object({ method: z.literal("chars/4"), instructions, tools, memories, history, message, total })`,
  each entry `z.number().int().nonnegative()`.
  - Run T014–T018; they must be green.

**Checkpoint**: US1 and US2 are complete. Every response carries the real `promptTokens` and the
estimated `contextBreakdown`.

---

## Phase 5: User Story 3 — Watch the context grow over a long conversation (Priority: P3)

**Goal**: `scripts/conversa-longa.sh` is versioned and prints the real `promptTokens` of every
turn, and its local estimate counts characters (FR-011).

**Independent Test**: Run the script against a running API. It prints 30 turn lines, each with
`promptTokens=<n|n/a>` and `ctx≈<n|n/a>`.

- [X] T025 [US3] Update `scripts/conversa-longa.sh` (contract, script section; research R7).
  - Add `export LC_ALL="${LC_ALL:-C.UTF-8}"` after `set -euo pipefail`.
  - In `estimate_tokens`, replace `wc -c` with `wc -m`, and update the comment to "code points,
    alinhado a src/context/tokens.ts".
    - *As implemented*: the count uses `jq -rn --arg text "$text" '$text | length'`, not `wc -m`.
      Git Bash's `wc -m` counts an emoji as 2 (UTF-16 units), even under `C.UTF-8`, while `jq`
      counts code points, exactly like `estimateTokens`. See research R1 and R7.
  - Add a `ctx≈%s` column with `jq -r '.metrics.contextBreakdown.total // "n/a"'` next to
    `promptTokens`.
  - Update the header line so it says that `promptTokens` is real and that `ctx` and `req`/`res`
    are estimates.
  - Keep the 30 messages, the turn-3 "PLANTAR" decision, the failure exit and the existing columns.
- [ ] T026 [US3] Check the script offline.
  - `bash -n scripts/conversa-longa.sh` exits 0.
  - Source only `estimate_tokens` in a subshell and confirm `"decisão ação"` gives 3, the same as
    `estimateTokens` (12 code points).
  - Confirm `git status` lists `scripts/conversa-longa.sh` as a new file to be versioned, and that
    `.gitignore` does not exclude it.
  - **Status (2026-11-29): partial.**
    - `bash -n` passes, `git status` lists `scripts/` as untracked, and `git check-ignore` excludes
      nothing.
    - The `estimate_tokens` parity check is **blocked**, because `jq` is not installed on this
      machine (neither in Git Bash nor on the Windows PATH). Re-run it after installing `jq`.

**Checkpoint**: All three stories are functional.

---

## Phase 6: Polish & Cross-Cutting Concerns

- [X] T027 [P] In `.github/copilot-instructions.md`, add one bullet.
  - `/chat` metrics carry `promptTokens` (real, first model call, or `null`) and
    `contextBreakdown` (a chars/4 estimate by source).
  - Token helpers live in `src/context/tokens.ts`.
- [X] T028 Run the privacy check: `rg "console\.(log|error|warn)" src/context src/services/chat.ts`
  shows no message, memory, history or tool text being logged, and the metrics are numbers only
  (spec, Edge Cases: Privacy).
- [X] T029 Run the full suite.
  - `npm run test` and `npm run typecheck` are green, with 0 skipped beyond the existing documented
    skip rule.
  - `data/opspilot.db` has the same fingerprint as in T001.
  - `llmCalls` assertions in the existing tests are unchanged (SC-005).
- [ ] T030 Run the manual validation from `specs/012-context-token-metrics/quickstart.md`, with the
  real model and `OPSPILOT_DB` set to a scratch database.
  - A `/chat` turn that uses no tools: compare `promptTokens` with `contextBreakdown.total`
    (SC-007).
  - A tool turn: `promptTokens` is a number.
  - `bash scripts/conversa-longa.sh` produces 30 lines with `promptTokens` (SC-004).
  - Stop the API by PID (Windows), remove the scratch files, and record the verified results in
    `quickstart.md`.
  - **Status (2026-11-29): partial.**
    - Done: the `/chat` turns with the real model, recorded in `quickstart.md`.
    - Blocked: the 30-turn script needs `jq`, and OpenRouter returned
      `429 free-models-per-day` for the rest of the day.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (T001)**: has no dependencies.
- **Foundational (T002–T004)**: depends on T001 and blocks every story. T002 comes before T003,
  and T004 is independent of both.
- **US1 (T005–T013)**: depends on the Foundational phase.
- **US2 (T014–T024)**: depends on the Foundational phase.
  - T021–T023 build on the US1 edits in the same files (`react.ts`, `plan-and-execute.ts`,
    `chat.ts`, `server.ts`), so run them after US1.
  - US2 stays independently testable through its own assertions.
- **US3 (T025–T026)**: needs only the response fields. `ctx≈` prints `n/a` before US2, so the
  script can be done right after US1.
- **Polish (T027–T030)**: depends on all the stories.

### Within Each User Story

- Tests come first and must fail. Then the strategy changes, then the chat service, then the HTTP
  schema.
- Within US1, T009 and T010 come before T011, then T012, then T013.

### Parallel Opportunities

- T002 can run alongside T004.
- In US1, T005–T008 touch four different test files and can run in parallel.
- In US2:
  - T014–T018 can run in parallel;
  - T019 and T020 can run in parallel;
  - T021 and T022 can run in parallel with each other, because they touch different files.
- T027 can run alongside T028.

---

## Parallel Example: User Story 1

```bash
Task: "T005 Usage tests (scripted model) in src/agents/strategies.test.ts"
Task: "T006 Reflection pass-through tests in src/agents/reflection.test.ts"
Task: "T007 promptTokens tests in src/services/chat.test.ts"
Task: "T008 HTTP schema tests for promptTokens in src/http/server.test.ts"
```

## Parallel Example: User Story 2

```bash
Task: "T014 formatMemoriesBlock tests in src/agents/memory-context.test.ts"
Task: "T015 formatHistoryBlock tests in src/agents/conversation-history.test.ts"
Task: "T019 formatMemoriesBlock in src/agents/memory-context.ts"
Task: "T020 formatHistoryBlock in src/agents/conversation-history.ts"
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. T001 → T002–T004 (Foundational).
2. T005–T013, the real `promptTokens`.
3. **Stop and validate**: `/chat` shows `promptTokens`, and the existing script already prints it,
   because it reads `.metrics.promptTokens`.

### Incremental Delivery

1. Foundational, then US1 (MVP: the real count).
2. US2: the per-source breakdown makes the growth explainable.
3. US3: the script counts characters and prints `ctx≈`, for the 30-turn experiment.
4. Polish: docs, privacy, the full suite and the manual run.

---

## Notes

- **[P]**: the task touches a different file and has no dependency on unfinished tasks.
- **No content in metrics or logs**: metrics are numbers only (constitution IV).
- **Never adjust one metric to match the other** (FR-008).
- **Commits**: create them only when the user asks, and never push without an explicit request.
