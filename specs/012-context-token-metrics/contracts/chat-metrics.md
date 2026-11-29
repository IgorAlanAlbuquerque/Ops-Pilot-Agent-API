# Contract: Context Token Metrics

**Feature**: [spec.md](../spec.md) | **Data model**: [data-model.md](../data-model.md)

## HTTP: `POST /chat` (additive change)

The request is unchanged. A successful response (`200`) gains two metrics:

```json
{
  "conversationId": "…",
  "answer": "…",
  "trace": [],
  "metrics": {
    "llmCalls": 3,
    "latencyMs": 2140,
    "historyMessages": 4,
    "recalledMemories": 1,
    "promptTokens": 1873,
    "contextBreakdown": {
      "method": "chars/4",
      "instructions": 72,
      "tools": 905,
      "memories": 31,
      "history": 214,
      "message": 12,
      "total": 1234
    }
  }
}
```

| Field | Schema (Zod, in `src/http/server.ts`) | Meaning |
| --- | --- | --- |
| `promptTokens` | `z.number().int().nonnegative().nullable()` | the **real** count from the provider for the turn's first model call, or `null` |
| `contextBreakdown.method` | `z.literal("chars/4")` | marks the object as an estimate |
| `contextBreakdown.<source>` | `z.number().int().nonnegative()`, for each of the six entries | the estimate per source, and its `total` |

Rules:

- `promptTokens` never includes the following calls (FR-003):
  - later calls in the loop;
  - reflection's critic or regeneration calls;
  - background learning.
- `promptTokens` is never replaced by an estimate (FR-004).
- `total` is always the sum of `instructions`, `tools`, `memories`, `history` and `message`.
- The errors are unchanged: `400`, `404`, `500` and `504` carry no metrics.
- No prompt text appears in the metrics.

## Module: `src/context/tokens.ts`

```ts
export const CHARS_PER_TOKEN = 4;
export function estimateTokens(text: string): number;              // floor(codePoints / 4)
export function readPromptTokens(output: LLMResult): number | null; // usage_metadata → llmOutput → null
export class FirstCallUsageRecorder extends BaseCallbackHandler {   // awaitHandlers = true
  get promptTokens(): number | null;                                // null until/unless set
}
export function estimateToolDefinitions(tools: readonly StructuredToolInterface[]): number;
export interface ContextBreakdown { method: "chars/4"; instructions: number; tools: number;
  memories: number; history: number; message: number; total: number; }
export function buildContextBreakdown(parts: Omit<ContextBreakdown, "method" | "total">): ContextBreakdown;
```

## Module changes

| Module | Change |
| --- | --- |
| `src/agents/types.ts` | `ReasoningMetrics` gains `promptTokens?: number \| null` and `firstCallEstimate?: { instructions; tools }` |
| `src/agents/react.ts` | a recorder in the `agent.stream` config; reports `promptTokens` and `firstCallEstimate` |
| `src/agents/plan-and-execute.ts` | a recorder in the `graph.invoke` config; the planner's instructions and its schema count as the estimate |
| `src/agents/reflection.ts` | `finalResult` keeps the base `promptTokens` and `firstCallEstimate` |
| `src/agents/memory-context.ts` | new `formatMemoriesBlock(recalled)`; `composeInputWithMemories` uses it, with identical output |
| `src/agents/conversation-history.ts` | new `formatHistoryBlock(history)`; `composeInputWithHistory` uses it, with identical output |
| `src/services/chat.ts` | `ChatResult.metrics` gains `promptTokens` and `contextBreakdown` |
| `src/http/server.ts` | `chatResultSchema.metrics` gains both fields |

## Script: `scripts/conversa-longa.sh`

- **Locale**: it exports `LC_ALL=C.UTF-8` unless the variable is already set.
- **Estimate**: it counts code points with `jq`'s string `length`, then applies the same
  floor(÷4) as `estimateTokens` (R1, R7). The script requires `jq`.
- **Turn line**: each turn prints `promptTokens=<n|n/a>` and `ctx≈<contextBreakdown.total|n/a>`,
  plus the existing `req≈`, `res≈`, `recalled` and `hist` columns.
- **Exit code**: it exits non-zero on the first failed turn, as before.
