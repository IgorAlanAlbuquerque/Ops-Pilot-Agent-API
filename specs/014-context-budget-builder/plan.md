# Implementation Plan: Context Builder with Per-Section Budgets

**Branch**: `014-context-budget-builder` | **Date**: 2026-11-29 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/014-context-budget-builder/spec.md`

**Note**: This template is filled in by the `/speckit-plan` command; its definition describes the execution workflow.

## Summary

A new pure module, `src/context/context-builder.ts`, puts together the context of every chat turn.
It applies an independent limit, in estimated tokens, to each section that can grow:

| Section | Default limit | What gets cut |
| --- | --- | --- |
| Summary | 200 | The text is shortened with `truncateToTokens`, or left out when even the header doesn't fit |
| Recent messages | 1200 | Whole messages, oldest first, keeping the newest unbroken run |
| Memories | 300 | Whole memories, lowest score first, the rest kept verbatim and in recall order |

- **Never cut**: the fixed instructions, the tool definitions and the new user message. The builder
  never receives the first two, which stay inside the strategies (research R2). It always appends
  the message last, verbatim.
- **Configuration**: the limits come from `CONTEXT_BUDGET_SUMMARY`, `CONTEXT_BUDGET_WINDOW` and
  `CONTEXT_BUDGET_MEMORIES`. `src/index.ts` reads them once, and `readContextBudgets` validates
  them with Zod. A missing or blank value uses the default; an invalid one uses the default plus a
  warning.
- **Chat flow** (`src/services/chat.ts`): the builder replaces the decorator chain. After
  `buildHistory` and `safeRecall`, the service calls `buildContext` and runs the selected strategy
  (`react`, `plan-and-execute`, or either one with reflection) on `built.prompt`. The
  `withRecalledMemories`, `withConversationSummary` and `withConversationHistory` decorators are
  deleted, and their `format*Block` and `compose*` helpers are reused.
- **Same prompt when nothing is cut**: the builder nests the `compose*` calls in the same order, so
  a turn that fits its limits gets the exact pre-feature prompt (R5).
- **Metrics**: `historyMessages`, `recalledMemories` and `contextBreakdown` count only what was
  kept. A new `contextTrim` field reports `historyMessagesDropped`, `memoriesDropped` and
  `summaryTruncated`, and `src/http/server.ts` validates it.
- **Summarization (feature 013)** is unaffected: it runs before the builder, on stored messages
  (R8).

## Technical Context

**Language/Version**: TypeScript ESM, `strict: true`, Node.js 22 LTS

**Primary Dependencies**: the existing Zod and `@langchain/core` (`FakeListChatModel` in tests
only). **No new packages.**

**Storage**: N/A. Nothing new is persisted. Stored messages, summaries and memories are only read.

**Testing**: `node:test` via `tsx`, with no network.

- **Pure tests** for `buildContext`, `fitHistory`, `fitMemories`, `fitSummary` and
  `readContextBudgets`, with literal low limits and an injected `warn` sink.
- **Chat tests** with recording fake strategies registered as `react` and `plan-and-execute`,
  reflection through `FakeListChatModel`, `SqliteConversationStore(":memory:")`, and the fake
  summarizer and embedder.

**Target Platform**: The existing Node.js HTTP service

**Project Type**: The existing single Node.js project

**Performance Goals**:

- Building the context adds no model call and no I/O.
- The window walk recomputes at most `kept + 1` block estimates, so its cost is bounded by the
  window limit, not by the conversation's length (R4).

**Constraints**:

- Each budgeted block is at or under its limit on every turn (SC-001).
- The fixed instructions, the tools and the message are never altered (SC-002).
- The prompt is unchanged character for character when nothing is cut (SC-004).
- The `/chat` request is unchanged.
- The arena, the benchmark and the MCP server are untouched.
- Warnings carry no conversation content.

**Scale/Scope**:

- **New**: `src/context/context-builder.ts` and `src/context/context-builder.test.ts`.
- **Changed**:
  - `src/services/chat.ts` and `chat.test.ts`;
  - `src/http/server.ts` and `server.test.ts`;
  - `src/index.ts`;
  - `src/agents/conversation-history.ts`, `conversation-summary.ts` and `memory-context.ts`, with
    their tests (the decorators and their tests are removed);
  - `scripts/conversa-longa.sh` (also prints `contextTrim`);
  - `.github/copilot-instructions.md`.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Gate | Result |
| --- | --- | --- |
| I. Explicit layers and boundary validation | The builder is domain logic in `src/context/`. The chat service orchestrates. The environment settings are validated with Zod in `readContextBudgets`. The HTTP response schema validates `contextTrim` with Zod | ✅ PASS |
| II. Explicit errors, side effects at the edges | `buildContext` and the `fit*` helpers are pure and deterministic. `readContextBudgets` takes the env object and the warning sink as arguments. Only `src/index.ts` touches `process.env`. Bad settings become a logged fallback, never a thrown error | ✅ PASS |
| III. Tests and types are part of delivery | Pure tests for every cut rule and for the settings, chat tests for every strategy setup, the metrics and the unchanged summarization schedule, and an HTTP schema test. `npm run test` and `npm run typecheck` stay green | ✅ PASS (planned) |
| IV. Security by default | No secrets are involved, and `.env` is not read by the code: `npm run dev` already loads it through `--env-file-if-exists`. Warnings name only the setting and its default. Tests use no real model or production data | ✅ PASS |
| V. Specs and controlled changes | specify → plan → tasks → implement in `specs/014-context-budget-builder/`. The change is focused: one new module, one call site, and decorators removed | ✅ PASS |
| Stack | Node 22, TypeScript strict, Zod, `node:test` via `tsx`. No SQL changes. The MCP server's stdout rule is unaffected, because the builder isn't used there | ✅ PASS |

**Post-design re-check (after Phase 1)**: ✅ PASS. Complexity Tracking is empty.

- **Agent guidance**: `.github/copilot-instructions.md` currently says the prompt is built "sempre
  por composição (decorators)" and that "nada é descartado". Both stop being true, so the file is
  updated in this feature, as the constitution's Governance section requires. The constitution
  itself needs no amendment.

## Project Structure

### Documentation (this feature)

```text
specs/014-context-budget-builder/
├── plan.md                  # This file
├── research.md              # Phase 0: R1–R8
├── data-model.md            # Phase 1: budgets, sections, built context, trim report, invariants
├── quickstart.md            # Phase 1: validation guide
├── contracts/
│   └── context-builder.md   # Phase 1: /chat metrics change, env settings, module and service API
├── checklists/
│   └── requirements.md      # Spec quality checklist
└── tasks.md                 # Phase 2 (/speckit-tasks; not created here)
```

### Source Code (repository root)

```text
src/
├── context/
│   ├── tokens.ts                      # unchanged (estimateTokens, truncateToTokens, buildContextBreakdown)
│   ├── context-builder.ts             # NEW: budgets, readContextBudgets, fitHistory/fitMemories/fitSummary, buildContext
│   └── context-builder.test.ts        # NEW: cut order with low limits, invariants, settings
├── agents/
│   ├── conversation-history.ts        # CHANGED: withConversationHistory removed (format/compose kept)
│   ├── conversation-history.test.ts   # CHANGED: decorator tests removed
│   ├── conversation-summary.ts        # CHANGED: withConversationSummary removed
│   ├── conversation-summary.test.ts   # CHANGED
│   ├── memory-context.ts              # CHANGED: withRecalledMemories removed
│   └── memory-context.test.ts         # CHANGED
├── services/
│   ├── chat.ts                        # CHANGED: contextBudgets dependency, buildContext call, kept-only metrics, contextTrim
│   └── chat.test.ts                   # CHANGED: every strategy setup, low limits, metrics, 30-turn schedule
├── http/
│   ├── server.ts                      # CHANGED: contextTrim in the response schema
│   └── server.test.ts                 # CHANGED
└── index.ts                           # CHANGED: readContextBudgets(process.env) → createChatService
scripts/conversa-longa.sh              # CHANGED: prints contextTrim per turn
.github/copilot-instructions.md        # CHANGED: builder, limits, cut order, settings
```

**Structure Decision**: The builder goes in `src/context/`, as the request asks, next to the token
estimation it depends on. It is domain logic that the chat service calls. Environment access stays
at the edge (`src/index.ts`), and response validation stays at the HTTP edge. The block formatting
helpers stay in `src/agents/`, which keeps the diff small. Nothing in `src/agents/` imports the
builder, so there is no import cycle.

## Complexity Tracking

No constitution violations; nothing to justify.
