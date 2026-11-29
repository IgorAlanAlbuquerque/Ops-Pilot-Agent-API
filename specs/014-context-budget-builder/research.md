# Research: Context Builder with Per-Section Budgets

**Feature**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md)

The Technical Context has no open `NEEDS CLARIFICATION`. The decisions below settle the design
questions that the spec leaves to planning.

## R1 — Where the builder sits, and what "every strategy" means

**Decision**: `src/context/context-builder.ts` exports a pure `buildContext(sections, budgets)`.
The chat service calls it once per turn and passes `built.prompt` as `input.input` to the chosen
strategy (`react`, `plan-and-execute`, or either one wrapped by `withReflection`). The three
decorators `withRecalledMemories`, `withConversationSummary` and `withConversationHistory` are
deleted. Their pure `format*Block` and `compose*` helpers stay where they are, and the builder uses
them.

**Rationale**:

- Every strategy already takes its user content from `input.input`. So one call upstream of
  strategy selection covers every strategy, reflection included, without touching them (FR-001).
- With one call, the limits can't be applied in one wrapper and missed in another, which the
  decorator chain allowed.
- Reusing the `compose*` helpers in the same nesting order as today's decorators makes the
  no-cut output identical by construction (FR-009, R5).

**Alternatives considered**:

- **One `withBuiltContext` decorator**: rejected. It adds a layer over a single function call and
  hides the kept sections from the service, which needs them for the metrics (FR-010).
- **Keeping the decorators and adding budget logic to each**: rejected. The limits would be spread
  over three files, and cut reports would have to leak out of decorators.
- **Moving the `format*Block` helpers into `src/context/`**: rejected as churn. The tests and the
  chat service already import them from `src/agents/`, and the import has no cycle: the builder
  imports from `src/agents/`, and nothing in `src/agents/` imports the builder.

## R2 — "System e mensagens intocáveis": how they are kept untouched

**Decision**: the builder never receives the fixed instructions or the tool definitions. They are
owned by each strategy (`STRUCTURED_ANSWER_STYLE`, `plannerInstructionsFor`, the critic prompts,
`createOpsTools` plus `extraTools`), and they keep being reported through
`metrics.firstCallEstimate`. The new user message is an input to the builder that is only ever
appended last, verbatim.

**Rationale**: the builder can't cut what it never sees, so FR-002 holds by design. A test for the
message alone is enough (a very long message under tiny limits arrives unchanged).

**Alternatives considered**: passing the system prompt and tools into the builder as "pinned"
sections. Rejected: the builder would gain responsibilities the strategies already own, and
nothing would get cut anyway.

## R3 — How each section is measured

**Decision**: each limit is checked against `estimateTokens` of the section's block exactly as
sent, header included:

- **Memories**: `formatMemoriesBlock(kept)`.
- **Summary**: `formatSummaryBlock(text)`.
- **Recent messages**: `formatHistoryBlock(kept)`, which includes the trailing "Nova mensagem do
  usuário:" header.

The separators between blocks (`\n\n`, `\n`) belong to no section and are never cut. These are the
same blocks that `contextBreakdown` already estimates.

**Rationale**: the breakdown entries and the limits line up one to one, so an operator can read
`contextBreakdown.history <= CONTEXT_BUDGET_WINDOW` straight off a response (SC-001).

**Alternatives considered**:

- **Measuring only the content, without headers**: rejected. The breakdown could then exceed the
  limit, which looks like a bug.
- **Summing per-item estimates**: rejected. `estimateTokens` floors, so per-item sums don't match
  the block estimate.

## R4 — Cut algorithms

**Decision**:

- **Recent messages (FR-005)**: walk back from the newest message, adding one message at a time,
  and stop at the first message whose addition would exceed the limit. The kept messages are that
  suffix, in their original order. A message that doesn't fit is never skipped to keep older ones,
  so the kept run has no gaps. If the newest message alone doesn't fit, the section is empty, and
  an empty history gives an empty block, so no header is sent either.
- **Memories (FR-006)**: order the recalled entries by `score` ascending, with ties broken by recall
  index descending (the later one first). Remove one at a time while
  `estimateTokens(formatMemoriesBlock(kept)) > budget`. The kept entries keep their original recall
  order. Removing all of them gives an empty block, with no header.
- **Summary (FR-007)**: if `formatSummaryBlock(summary)` fits, it is sent unchanged. Otherwise, let
  `H` be the code points of the header line plus its newline. The summary text is cut with
  `truncateToTokens(summary, budget - ceil(H / 4))`. If that allowance is `<= 0`, or the result is
  `""`, the summary is left out. The stored summary is never written to.

**Rationale**:

- **Summary allowance**: `truncateToTokens(t, m)` returns text of at most `4m + 3` code points.
  With `m = B - ceil(H / 4)`, the block has at most `H + 4m + 3 <= 4B + 3` code points, so
  `estimateTokens(block) <= B` always holds. The cost is losing at most three characters to
  rounding.
- **Greedy cuts**: both are exact for the cut order the user asked for (oldest first, lowest score
  first). They are not knapsack: a low-score memory goes before a high-score one even when only the
  high-score one is large. The spec asks for exactly that.
- **Cost**: the window walk recomputes at most `kept + 1` block estimates. Each kept block fits in
  the window limit (default 1200 tokens, about 4800 code points), so the cost is bounded by the
  limit, not by the conversation's length, even when a failing summarizer lets unsummarized
  messages pile up. Memories are at most `RECALL_LIMIT` (3) entries.

**Alternatives considered**:

- **Truncating the newest message instead of dropping it**: rejected. It makes partial messages
  possible, which the spec rules out (Edge Cases).
- **Proportional or redistributed budgets**: rejected by FR-008 (sections are independent).
- **Re-ranking memories by length**: rejected, because the spec fixes the order by score.

## R5 — Byte-identical output when nothing is cut

**Decision**: `prompt = composeInputWithMemories(composeInputWithSummary(composeInputWithHistory(message, history), summary), memories)`,
built from the kept sections. This is the same nesting the decorator chain applied, since the
outermost decorator (history) composed first.

**Rationale**: FR-009 and SC-004 are met by construction, and the existing chat tests that check
exact prompt strings keep passing unchanged. A builder test also compares a no-cut build with the
literal expected string.

## R6 — Configuration from the environment

**Decision**: `readContextBudgets(env, warn = console.error)` lives in `context-builder.ts`. It is
pure in its inputs: the caller passes the env object and the warning sink. `src/index.ts` calls it
once with `process.env` and passes the result to `createChatService` as `contextBudgets`.

Each of `CONTEXT_BUDGET_SUMMARY`, `CONTEXT_BUDGET_WINDOW` and `CONTEXT_BUDGET_MEMORIES` is parsed
with Zod: trimmed, `/^\d+$/`, converted to a number, and required to be a safe integer.

| Value | Result |
| --- | --- |
| Absent or blank | The default, with no warning |
| Matches the rule | Used, and `0` leaves the section out |
| Anything else (`-1`, `1.5`, `12abc`, `1e3`) | The default, plus one warning that names the setting and the default, never the conversation |

`createChatService` defaults `contextBudgets` to `DEFAULT_CONTEXT_BUDGETS` (200 / 1200 / 300), so
the tests and any other wiring that omits it get the spec defaults.

**Rationale**:

- Constitution I requires Zod at the boundaries, and the environment is a boundary.
- Constitution II keeps environment access at the edge (`src/index.ts`), so the builder and the
  service stay testable with literal budgets.
- Treating a blank value as missing follows how `--env-file` handles `KEY=`.

**Alternatives considered**:

- **Failing startup on an invalid value**: rejected. The spec asks for the default plus a warning,
  and a typo in a tuning knob shouldn't take the service down.
- **Reading `process.env` inside the builder**: rejected by Constitution II.

## R7 — Metrics and the HTTP contract

**Decision**: the `ChatResult` metrics gain
`contextTrim: { historyMessagesDropped, memoriesDropped, summaryTruncated }`.

- `summaryTruncated` is `true` whenever the summary that was sent differs from the stored one,
  whether it was shortened or left out.
- `historyMessages` and `recalledMemories` count only the kept items.
- `contextBreakdown` estimates the kept blocks. The builder returns their estimates, so the service
  doesn't format them a second time.
- `src/http/server.ts` validates `contextTrim` with Zod.
- `historyMessagesDropped` counts only the messages the window limit removed from the word-for-word
  history. It does not count messages already covered by the summary, nor the ones the no-summarizer
  path leaves out with `slice(-RECENT_WINDOW)`.

**Rationale**: FR-010 and US3. The field is additive, and existing fields keep their meaning
(FR-012).

**Alternatives considered**:

- **Echoing the applied limits in each response**: rejected. The limits are static per process, and
  a startup log line is enough.
- **A trace event for cuts**: rejected. Cuts happen on most long turns, and the trace is for
  reasoning steps.

## R8 — Interaction with summarization (feature 013)

**Decision**: the builder runs after `buildHistory`, on its result. `planHistory`, the summary
cursor, `saveSummary` and the 30-turn schedule (turns 9, 13, 17, 21, 25 and 29) are unchanged,
because they work on stored messages, not on what was sent (FR-011).

**Rationale**: the window limit is a per-turn view. Feature 013's guarantee that every stored
message is in the summary or the word-for-word history still holds for storage. Only that turn's
prompt may leave out unsummarized messages that were cut, which is the trade-off accepted in the
spec's Assumptions. A chat test drives 30 turns with a tiny window limit and checks the same 6
summarizer calls.
