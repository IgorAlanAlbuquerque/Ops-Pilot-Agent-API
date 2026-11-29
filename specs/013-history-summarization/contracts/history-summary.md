# Contract: History Summarization

**Feature**: [spec.md](../spec.md) | **Data model**: [data-model.md](../data-model.md)

## HTTP: `POST /chat` (additive change)

The request is unchanged. A successful response (`200`) changes in three ways:

1. The trace may start with a `summarize` event. It is present only on turns that stored a new
   summary.
2. `metrics.contextBreakdown` gains `summary`.
3. `metrics.historyMessages` no longer has a cap of 12.

Example response on a turn that stored a new summary:

```json
{
  "conversationId": "…",
  "answer": "…",
  "trace": [
    {
      "type": "summarize",
      "coveredMessages": 16,
      "summarizedMessages": 8,
      "content": "Decisões: deploys congelados no checkout até 18h; …; Fatos: INC-42 aberto às 14h10; …; Pendências: confirmar status do provedor de pagamentos."
    },
    { "type": "action", "tool": "list_incidents", "args": {} }
  ],
  "metrics": {
    "llmCalls": 3,
    "latencyMs": 4210,
    "historyMessages": 8,
    "recalledMemories": 0,
    "promptTokens": 1650,
    "contextBreakdown": {
      "method": "chars/4",
      "instructions": 72,
      "tools": 905,
      "memories": 0,
      "summary": 158,
      "history": 230,
      "message": 12,
      "total": 1377
    }
  }
}
```

The `summary` entry (158) is larger than the 150-token budget because it estimates the whole
summary block, including the block header (`formatSummaryBlock`). The stored text itself is at most
150.

| Field | Schema (Zod, `src/http/server.ts`) | Meaning |
| --- | --- | --- |
| trace `summarize` | `z.object({ type: z.literal("summarize"), coveredMessages: z.number().int().positive(), summarizedMessages: z.number().int().positive(), content: z.string().min(1) })` | A new summary was stored on this turn |
| `metrics.historyMessages` | `z.number().int().nonnegative()` (was `.max(12)`) | The messages given word for word |
| `metrics.contextBreakdown.summary` | `z.number().int().nonnegative()` | The estimate of the summary block; 0 when there is no summary |

Rules:

- `total` = `instructions` + `tools` + `memories` + `summary` + `history` + `message`.
- `llmCalls` includes one call for each summarizer attempt, including failed ones.
- `promptTokens` still measures only the strategy's first call.
- There is at most one `summarize` event per turn, and it is always the first trace entry.
- The errors are unchanged: `400`, `404`, `500` and `504`. A summarizer failure never causes one.

## Store: `ConversationStore` (`src/models/conversation-store.ts`), additions

```ts
export interface ConversationSummary {
  conversationId: string;
  content: string;
  coveredCount: number;
  coveredUntilMessageId: number;
  updatedAt: Date;
}

export const conversationSummaryInputSchema: z.ZodType<{
  content: string;                 // trimmed, min 1, estimateTokens <= SUMMARY_TOKEN_BUDGET
  coveredCount: number;            // positive int
  coveredUntilMessageId: number;   // positive int
}>;

interface ConversationStore {
  // …existing: create, exists, append, lastMessages, close
  /** The current summary, or null (unknown conversation or no summary yet). */
  summary(id: string): Promise<ConversationSummary | null>;
  /** Messages with id > afterMessageId, oldest first; [] for an unknown conversation. */
  messagesAfter(id: string, afterMessageId: number): Promise<ConversationMessage[]>;
  /**
   * Validates, then upserts. Returns false (and changes nothing) when the stored summary already
   * covers as many messages or more (FR-011).
   */
  saveSummary(id: string, input: ConversationSummaryInput): Promise<boolean>;
}
```

## Summarizer: `src/agents/history-summarizer.ts`

```ts
export interface SummarizeInput {
  previous: string | null;                     // the stored summary text, if any
  messages: readonly ConversationMessage[];    // the batch, oldest first
}

export interface HistorySummarizer {
  /** One model call. May throw; the caller handles failure (FR-010). May exceed the budget. */
  summarize(input: SummarizeInput, options?: { signal?: AbortSignal }): Promise<string>;
}

export function createHistorySummarizer(options?: {
  modelFactory?: () => BaseChatModel;   // default: createModel (lazy, created once)
  timeoutMs?: number;                   // default: 30_000
}): HistorySummarizer;
```

## Fake: `src/agents/fake-summarizer.ts` (tests only)

```ts
export interface FakeSummarizer extends HistorySummarizer {
  readonly calls: SummarizeInput[];     // every call, in order
}

/**
 * Deterministic: returns `previous | role: content | …`, so a merged summary visibly keeps earlier
 * facts. `fail` makes it throw; `respond` overrides the output (e.g. blank or over-budget text).
 */
export function createFakeSummarizer(options?: {
  fail?: boolean | ((call: number) => boolean);
  respond?: (input: SummarizeInput) => string;
}): FakeSummarizer;
```

## Composition: `src/agents/conversation-summary.ts`

```ts
export const RECENT_WINDOW = 8;
export const SUMMARY_BATCH = 8;
export const SUMMARY_TOKEN_BUDGET = 150;

export function planHistory(
  unsummarized: readonly ConversationMessage[],
  options?: { window?: number; batch?: number },
): { batch: ConversationMessage[] | null; verbatim: ConversationMessage[] };

/** "" when there is no summary; otherwise the labelled block exactly as sent to the model. */
export function formatSummaryBlock(summary: string | null): string;
export function composeInputWithSummary(input: string, summary: string | null): string;
/** Decorator, like withConversationHistory. A null summary leaves the input unchanged. */
export function withConversationSummary(
  strategy: ReasoningStrategy,
  summary: string | null,
): ReasoningStrategy;
```

The composition order is
`withConversationHistory(withConversationSummary(withRecalledMemories(core, recalled), summary), verbatim)`,
which builds the prompt in this order: memories, then summary, then recent messages, then the new
message.

## Tokens: `src/context/tokens.ts`, additions

```ts
/** Trimmed text whose estimateTokens is <= maxTokens; cut at a word boundary + "…" when needed. */
export function truncateToTokens(text: string, maxTokens: number): string;

export interface ContextBreakdown {
  method: "chars/4";
  instructions: number; tools: number; memories: number;
  summary: number;                      // NEW
  history: number; message: number; total: number;
}
```

## Unchanged

The following are unchanged:

- the `/chat` request schema;
- the strategies, reflection, the learning reflector and `ReasoningTraceEvent`;
- the arena, the benchmark and the MCP server;
- `scripts/conversa-longa.sh`. It already prints `historyMessages` per turn, which shows the
  8 → 15 → 8 pattern.
