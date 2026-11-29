# Contract: Context Builder with Per-Section Budgets

**Feature**: [spec.md](../spec.md) | **Data model**: [data-model.md](../data-model.md)

## HTTP: `POST /chat` (additive change)

The request is unchanged. A successful response (`200`) changes in two ways:

1. `metrics` gains `contextTrim`.
2. `metrics.historyMessages`, `metrics.recalledMemories` and `metrics.contextBreakdown.{memories,
   summary, history}` now describe only what was actually sent after the limits were applied.

Example of a long turn whose oldest recent messages and weakest memory were cut:

```json
{
  "conversationId": "…",
  "answer": "…",
  "trace": [{ "type": "answer", "content": "…" }],
  "metrics": {
    "llmCalls": 2,
    "latencyMs": 3120,
    "historyMessages": 6,
    "recalledMemories": 2,
    "promptTokens": 2290,
    "contextBreakdown": {
      "method": "chars/4",
      "instructions": 72,
      "tools": 905,
      "memories": 41,
      "summary": 158,
      "history": 1187,
      "message": 12,
      "total": 2375
    },
    "contextTrim": {
      "historyMessagesDropped": 3,
      "memoriesDropped": 1,
      "summaryTruncated": false
    }
  }
}
```

| Field | Schema (Zod, `src/http/server.ts`) | Meaning |
| --- | --- | --- |
| `metrics.contextTrim.historyMessagesDropped` | `z.number().int().nonnegative()` | The word-for-word messages removed by the window limit |
| `metrics.contextTrim.memoriesDropped` | `z.number().int().min(0).max(RECALL_LIMIT)` | The recalled memories removed by the memory limit |
| `metrics.contextTrim.summaryTruncated` | `z.boolean()` | `true` when the summary was shortened or left out |

Rules:

- `contextBreakdown.summary` ≤ `CONTEXT_BUDGET_SUMMARY`, `contextBreakdown.history` ≤
  `CONTEXT_BUDGET_WINDOW` and `contextBreakdown.memories` ≤ `CONTEXT_BUDGET_MEMORIES` hold on
  every turn.
- `instructions`, `tools` and `message` are never reduced by this feature.
- With nothing cut, `contextTrim` is `{ 0, 0, false }` and every other field is the same as before
  this feature.
- The errors are unchanged: `400`, `404`, `500` and `504`. Cutting never causes an error.

## Configuration (environment, read once at startup by `src/index.ts`)

| Setting | Default | Accepted values |
| --- | --- | --- |
| `CONTEXT_BUDGET_SUMMARY` | 200 | Non-negative decimal integer, where `0` leaves the section out |
| `CONTEXT_BUDGET_WINDOW` | 1200 | Same |
| `CONTEXT_BUDGET_MEMORIES` | 300 | Same |

A setting that is absent or blank uses the default. An invalid value uses the default and writes
one warning to stderr, for example
`CONTEXT_BUDGET_WINDOW is not a non-negative integer; using the default 1200.`

## Module API: `src/context/context-builder.ts`

```ts
import type { ConversationMessage } from "../models/conversation-store.ts";
import type { RecalledMemory } from "../memory/memory-store.ts";

export interface ContextBudgets {
  summary: number;   // estimated tokens, int >= 0
  window: number;
  memories: number;
}

export const DEFAULT_CONTEXT_BUDGETS: Readonly<ContextBudgets>; // { summary: 200, window: 1200, memories: 300 }

export const CONTEXT_BUDGET_ENV: Readonly<Record<keyof ContextBudgets, string>>;
// { summary: "CONTEXT_BUDGET_SUMMARY", window: "CONTEXT_BUDGET_WINDOW", memories: "CONTEXT_BUDGET_MEMORIES" }

/** Zod-validated read; never throws. Invalid values fall back to the default and call `warn` once each. */
export function readContextBudgets(
  env: Readonly<Record<string, string | undefined>>,
  warn?: (message: string) => void,          // default: console.error
): ContextBudgets;

export interface ContextSections {
  message: string;
  summary: string | null;
  history: readonly ConversationMessage[];   // oldest first
  memories: readonly RecalledMemory[];       // recall order
}

export interface ContextTrim {
  historyMessagesDropped: number;
  memoriesDropped: number;
  summaryTruncated: boolean;
}

export interface BuiltContext {
  prompt: string;
  memories: RecalledMemory[];
  summary: string | null;
  history: ConversationMessage[];
  estimates: { memories: number; summary: number; history: number; message: number };
  trim: ContextTrim;
}

/** Pure and deterministic: applies each section's limit independently, then composes the prompt. */
export function buildContext(sections: ContextSections, budgets: ContextBudgets): BuiltContext;

/** Pure helpers, exported for focused tests. */
export function fitHistory(history: readonly ConversationMessage[], budget: number): ConversationMessage[];
export function fitMemories(memories: readonly RecalledMemory[], budget: number): RecalledMemory[];
export function fitSummary(summary: string | null, budget: number): string | null;
```

## Chat service: `createChatService` (`src/services/chat.ts`)

```ts
export interface ChatServiceDependencies {
  // …existing fields…
  /** Per-section limits; defaults to DEFAULT_CONTEXT_BUDGETS. */
  contextBudgets?: ContextBudgets;
}

export interface ChatResult {
  // …existing fields…
  metrics: ReasoningMetrics & {
    historyMessages: number;      // the kept messages
    recalledMemories: number;     // the kept memories
    promptTokens: number | null;
    contextBreakdown: ContextBreakdown;  // estimates the kept blocks
    contextTrim: ContextTrim;            // NEW
  };
}
```

## Removed

- `withConversationHistory` (`src/agents/conversation-history.ts`), `withConversationSummary`
  (`src/agents/conversation-summary.ts`) and `withRecalledMemories` (`src/agents/memory-context.ts`).
  Their only caller was `src/services/chat.ts`.
- The pure `format*Block` and `compose*` functions stay.
