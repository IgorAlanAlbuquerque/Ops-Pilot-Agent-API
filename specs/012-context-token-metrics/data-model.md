# Data Model: Context Token Metrics

**Feature**: [spec.md](./spec.md) | **Research**: [research.md](./research.md)

Nothing is persisted. No tables, migrations or stored fields change. Every entity below lives only
in memory, for the duration of a single turn.

## Token estimate

| Field | Type | Rule |
| --- | --- | --- |
| (value) | integer ≥ 0 | `floor(codePoints(text) / 4)`. Empty text is 0 (FR-001, R1) |

Every estimate in the feature uses this single function: server, strategies and breakdown alike.

## Prompt usage (one model call)

| Field | Type | Source |
| --- | --- | --- |
| prompt tokens | integer ≥ 0, or missing | `message.usage_metadata.input_tokens` first, then `llmOutput.tokenUsage.promptTokens` (R3) |

A value that is not a non-negative safe integer is treated as missing.

## First-call usage recorder (one per strategy run)

| State | Meaning |
| --- | --- |
| `unset` | No model call has completed yet |
| `number` | The first completed call reported this many prompt tokens |
| `null` | The first completed call reported no valid usage |

The only transitions are `unset → number` and `unset → null`, on the **first** `handleLLMEnd`.
Every later call is ignored. When the run ends, `unset` is reported as `null`.

## ReasoningMetrics (extended; both new fields optional)

| Field | Type | Set by |
| --- | --- | --- |
| `llmCalls` | integer | unchanged |
| `latencyMs` | number | unchanged |
| `promptTokens?` | integer ≥ 0, or `null` | ReAct and Plan-and-Execute, from the recorder |
| `firstCallEstimate?` | `{ instructions: int ≥ 0, tools: int ≥ 0 }` | ReAct and Plan-and-Execute (R4) |

`withReflection` passes both fields through from the base result. The critic's calls change
`llmCalls` only.

## Context breakdown (in the `/chat` metrics)

| Field | Type | Value |
| --- | --- | --- |
| `method` | literal `"chars/4"` | labels the object as an estimate (FR-008) |
| `instructions` | int ≥ 0 | `firstCallEstimate.instructions`, or 0 |
| `tools` | int ≥ 0 | `firstCallEstimate.tools`, or 0 |
| `memories` | int ≥ 0 | `estimate(formatMemoriesBlock(recalled))`, which is 0 when nothing is recalled |
| `history` | int ≥ 0 | `estimate(formatHistoryBlock(history))`, which is 0 for an empty history |
| `message` | int ≥ 0 | `estimate(request.message)` |
| `total` | int ≥ 0 | the sum of the five entries above, always |

Invariants:

- Every entry is always present (FR-007).
- `total` always equals the sum of the entries (SC-003).
- The same inputs always give the same breakdown.

## ChatResult metrics (the `/chat` response)

The existing fields are `llmCalls`, `latencyMs`, `historyMessages` and `recalledMemories`. Two
fields are new:

- `promptTokens`: `int ≥ 0 | null`, from the strategy, or `null` when the strategy did not report
  it;
- `contextBreakdown`: as defined above.
