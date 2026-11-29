# Implementation Plan: Context Token Metrics

**Branch**: `012-context-token-metrics` | **Date**: 2026-11-29 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/012-context-token-metrics/spec.md`

**Note**: This template is filled in by the `/speckit-plan` command; its definition describes the execution workflow.

## Summary

Every successful `/chat` turn reports two new metrics.

- **`promptTokens`** is the **real** prompt-token count that the provider reported for the turn's
  **first** model call (clarification Q1 → B), or `null`.
  - A per-run LangChain callback, `FirstCallUsageRecorder`, records it from the first
    `handleLLMEnd`, using `usage_metadata.input_tokens` or the legacy `llmOutput.tokenUsage`.
  - ReAct (`agent.stream`) and Plan-and-Execute (`graph.invoke`) each wire one into their run config.
    Both paths were verified with probes (research R2).
- **`contextBreakdown`** is an **estimate** with `method: "chars/4"`, broken down by source:
  - `instructions` and `tools`, reported by the strategy for its first call;
  - `memories`, `history` and `message`, reported by the chat service from the exact blocks it
    composes;
  - `total`, the sum of the entries above.

A single pure `estimateTokens` function, `floor(codePoints / 4)`, lives in `src/context/tokens.ts`
together with the usage reader, the recorder and the breakdown builder.

`scripts/conversa-longa.sh` is versioned. It counts characters as code points, with `jq`'s
`length`, and prints `promptTokens` and `ctx≈` for every turn.

## Technical Context

**Language/Version**: TypeScript ESM, `strict: true`, Node.js 22 LTS (verified on 24.15)

**Primary Dependencies**:

- existing `@langchain/core` 1.4: `BaseCallbackHandler`, `LLMResult`, `convertToOpenAITool`;
- `@langchain/langgraph` 1.7;
- Zod.

**No new packages.**

**Storage**: None. Nothing is persisted.

**Testing**: `node:test` via `tsx`, with no network.

- Scripted fake chat models that return `AIMessage`s with a known `usage_metadata`. A
  `BaseChatModel` subclass with a queue was proven in the R2 probe.
- `FakeListChatModel` wherever usage is not under test.

**Target Platform**: The existing Node.js HTTP service, plus a bash script (Git Bash on Windows)

**Project Type**: The existing single Node.js project

**Performance Goals**:

- No extra model calls; `llmCalls` is unchanged (SC-005).
- The estimate costs O(characters) per turn, which is negligible next to model latency.

**Constraints**:

- `promptTokens` comes from the first call only: no estimate in its place, and no later call's
  usage.
- Measurement never fails a turn.
- Metrics carry numbers only, never prompt text.
- The new `ReasoningMetrics` fields are optional, so the bench, the arena, the MCP server and the
  test fakes compile unchanged.

**Scale/Scope**:

- **New**: `src/context/tokens.ts` and `tokens.test.ts`.
- **Changed**:
  - `types.ts`, `react.ts`, `plan-and-execute.ts`, `reflection.ts`, `memory-context.ts`,
    `conversation-history.ts`, `chat.ts` and `server.ts`, with their tests;
  - `scripts/conversa-longa.sh`;
  - `.github/copilot-instructions.md`.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Gate | Result |
| --- | --- | --- |
| I. Explicit layers and boundary validation | The new metrics are validated by Zod in the HTTP response schema. The estimation is pure. The strategies report their own metrics, and the chat service composes them | ✅ PASS |
| II. Explicit errors, side effects at the edges | `estimateTokens`, `readPromptTokens` and `buildContextBreakdown` are pure. The recorder only observes callbacks the run already emits. Failures become `null` or 0 and are logged without content | ✅ PASS |
| III. Tests and types are part of delivery | Deterministic tests for the rule, the reader, the recorder, both strategies, reflection pass-through, composition, the breakdown, the chat service and HTTP. `npm run test` and `npm run typecheck` stay green | ✅ PASS (planned) |
| IV. Security by default | Metrics are numbers only, with no prompt, memory or message text in the responses or logs. `.env` is not read, and the script uses no credentials | ✅ PASS |
| V. Specs and controlled changes | specify → clarify (Q1 → B) → plan → tasks → implement in `specs/012-context-token-metrics/`. Small, additive changes | ✅ PASS |
| Stack | LangChain is already the agent stack. No new dependency. Nothing in `data/` and no SQL. The MCP server is untouched and keeps its stdout rule | ✅ PASS |

**Post-design re-check (after Phase 1)**: ✅ PASS. Complexity Tracking is empty.

- **New `src/context/` directory**: it was requested by the user. It holds pure helpers and one
  callback observer, with no I/O, in the same way `src/agents/` holds strategy helpers. It does not
  add a Model/Service/Controller layer and does not bypass one, so no constitution exception is
  needed.

## Project Structure

### Documentation (this feature)

```text
specs/012-context-token-metrics/
├── plan.md                # This file
├── research.md            # Phase 0: R1–R7 (code points, callback probes, attribution, script locale)
├── data-model.md          # Phase 1: estimate, usage, recorder states, metrics and breakdown invariants
├── quickstart.md          # Phase 1: validation guide
├── contracts/
│   └── chat-metrics.md    # Phase 1: /chat metrics, tokens.ts API, module changes, script
├── checklists/
│   └── requirements.md    # Spec quality checklist (16/16)
└── tasks.md               # Phase 2 (/speckit-tasks; not created here)
```

### Source Code (repository root)

```text
src/
├── context/
│   ├── tokens.ts                     # NEW: estimateTokens, readPromptTokens, FirstCallUsageRecorder,
│   │                                 #      estimateToolDefinitions, buildContextBreakdown
│   └── tokens.test.ts                # NEW
├── agents/
│   ├── types.ts                      # CHANGED: ReasoningMetrics.promptTokens?, firstCallEstimate?
│   ├── react.ts                      # CHANGED: recorder in the stream config; instructions + tools estimate
│   ├── plan-and-execute.ts           # CHANGED: recorder in the graph config; planner instructions + schema estimate
│   ├── reflection.ts                 # CHANGED: pass promptTokens and firstCallEstimate through
│   ├── memory-context.ts             # CHANGED: formatMemoriesBlock (compose output identical)
│   ├── conversation-history.ts       # CHANGED: formatHistoryBlock (compose output identical)
│   └── *.test.ts                     # CHANGED: strategies, reflection, memory-context, conversation-history
├── services/
│   ├── chat.ts                       # CHANGED: promptTokens + contextBreakdown in ChatResult.metrics
│   └── chat.test.ts                  # CHANGED
└── http/
    ├── server.ts                     # CHANGED: chatResultSchema.metrics
    └── server.test.ts                # CHANGED
scripts/
└── conversa-longa.sh                 # VERSIONED + CHANGED: UTF-8 locale, jq code-point count, ctx≈ column
```

**Structure Decision**: The token helpers go in a new `src/context/`, as the user asked
(`src/context/tokens.ts`). Strategy wiring stays in `src/agents/`, metric composition in the chat
service, and validation at the HTTP edge.

## Complexity Tracking

No constitution violations; nothing to justify.
