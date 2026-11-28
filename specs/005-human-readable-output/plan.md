# Implementation Plan: Human-Readable Ops Output

**Branch**: `005-human-readable-output` | **Date**: 2026-11-18 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/005-human-readable-output/spec.md`

## Summary

Improve human readability at the three requested presentation boundaries without changing operational behavior: render arena results as labeled answer/metrics/trace blocks, improve the benchmark's existing five-column table, and give API-only strategy calls an explicit answer style that leads with the conclusion and separates findings from recommendations when useful. Keep formatters pure, preserve trace and benchmark data, and retain the API's existing `answer`, `trace`, and `metrics` JSON fields.

## Technical Context

**Language/Version**: TypeScript ESM, Node.js 22 LTS, strict mode

**Primary Dependencies**: Existing Node.js, LangChain/LangGraph, Zod, and `node:test` dependencies; no new dependencies

**Storage**: N/A; this feature changes presentation only and does not persist data

**Testing**: `node:test` via `tsx`; deterministic formatter, strategy-prompt, and API integration tests; `npm run typecheck`

**Target Platform**: Node.js command-line tools and HTTP service

**Project Type**: Existing single-project Node.js service with CLI and HTTP entrypoints

**Performance Goals**: Format CLI output without additional model calls; keep the API answer-style instruction within existing strategy calls

**Constraints**: Preserve complete trace order and contents, benchmark scoring and five semantic columns, and the API JSON field shape. Arena and benchmark runs must retain the existing unformatted model-answer mode so formatting prompts cannot alter benchmark result semantics.

**Scale/Scope**: Output formatting for `src/arena.ts`, `src/bench.ts`, and API requests handled through `src/services/chat.ts`; no changes to scoring, tools, persistence, or request fields

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Gate | Status |
|-----------|------|--------|
| Explicit boundaries and Zod validation | Pure CLI formatting stays at the CLI boundary; API answer style is selected by the service and consumed by reasoning strategies | PASS |
| Explicit errors and edge effects | Formatters are pure; they do not call models, stores, or external services | PASS |
| Tests and types | Formatter, prompt-mode, and API response tests use `node:test`; strict type checking remains required | PASS |
| Security by default | No credentials are added or read; no external calls are needed for validation | PASS |
| Spec Kit and controlled changes | Scope is limited to output formatting, answer-style context, tests, and directly related docs | PASS |

No constitution violations or exceptions are required.

## Project Structure

### Documentation (this feature)

```text
specs/005-human-readable-output/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
└── contracts/
    └── presentation-output.md
```

### Source Code (repository root)

```text
src/
├── agents/
│   ├── answer-style.ts             # Shared optional API answer-format instruction
│   ├── types.ts                    # Internal response-style option for reasoning input
│   ├── react.ts                    # Conditional ReAct system prompt
│   ├── plan-and-execute.ts         # Conditional final-answer instruction
│   └── reflection.ts               # Preserve structured style during regeneration
├── arena.ts                        # Human-readable arena report formatter and CLI output
├── arena-output.test.ts            # Arena presentation tests
├── bench.ts                        # Human-readable benchmark table
├── bench.test.ts                   # Benchmark presentation regression tests
├── agents/strategies.test.ts       # Deterministic API answer-style prompt tests
└── http/server.test.ts             # API contract shape and answer-style integration test
```

**Structure Decision**: Keep CLI formatters next to their existing runners and test them through pure exported formatter functions. Put shared answer-style guidance with the agent layer; pass a structured response-style mode only from the chat service so CLI and benchmark strategy calls retain their current default behavior. Do not add a new UI, renderer dependency, or API response field.

## Phase 0: Outline & Research

Decisions and local evidence are recorded in [research.md](./research.md). Repository review confirmed:

- The arena currently prints each result as indented JSON.
- The benchmark already exports a pure table formatter and keeps benchmark scoring in separate functions.
- The API returns a `ReasoningResult` as `answer`, `trace`, and `metrics`; the chat service is the single point where API-only answer behavior can be selected.
- ReAct uses LangGraph's prebuilt agent; the installed declaration supports a `prompt` option that adds a system message.
- Plan-and-Execute generates its final answer through the replanner's structured `answer` field; Reflection has a separate regeneration prompt that must preserve answer formatting.
- Existing model fakes and pure formatter tests provide deterministic validation without OpenRouter or MySQL.

There are no unresolved technical clarifications or new technology choices.

## Phase 1: Design & Contracts

### Design decisions

- Add a pure arena report formatter that renders a titled result per strategy, then answer, metrics, and complete trace sections. Render each trace event with a localized type label; include action tool and arguments without truncation.
- Improve the existing benchmark formatter with a title, Portuguese column labels, readable success/failure states, and a visible latency unit. Keep exactly five semantic columns; failed runs show unavailable metrics distinctly and continue emitting their diagnostic to stderr.
- Add an internal `responseStyle` option to reasoning input with a default mode that preserves current strategy behavior. `ChatService` selects the structured mode for API calls only; arena and benchmark calls leave it at the default.
- For structured API answers, use system-level instructions to request the operator's language, a concise conclusion first, and labeled findings/recommendations only when applicable. Do not add an extra model call or post-process facts.
- Apply the same structure guidance to ReAct's system prompt, the Plan-and-Execute final-answer prompt, and Reflection regeneration. The planning and tool-execution prompts remain unchanged.
- Keep the HTTP response schema unchanged. The formatted answer remains a string in `answer`; `trace` and `metrics` remain separate machine-readable fields.
- Use deterministic formatter snapshots/assertions and fake models to validate language/section guidance and API field compatibility; do not make a live call during tests.

### Data and contract artifacts

- Presentation entities and internal response-style data: [data-model.md](./data-model.md)
- CLI and API examples: [contracts/presentation-output.md](./contracts/presentation-output.md)
- Local validation scenarios: [quickstart.md](./quickstart.md)

### Constitution Check (post-design)

| Principle | Design result | Status |
|-----------|---------------|--------|
| Explicit boundaries and validation | CLI output formatting remains at CLI edges; API-only style is selected by the chat service; the response data model is unchanged | PASS |
| Explicit errors and side effects | Formatters are pure, and answer formatting adds no external operation or hidden fallback | PASS |
| Tests and types | Deterministic formatter and fake-model/API tests cover introduced behavior; strict checks remain in place | PASS |
| Security by default | Validation requires neither credentials nor database access | PASS |
| Controlled changes | Strategy semantics, tool calls, scoring rules, and persistence are unchanged | PASS |

No design violations or exceptions are required.
