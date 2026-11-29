# Contract: Semantic Memory (`/chat`, tools, modules)

**Feature**: [../spec.md](../spec.md) | **Data model**: [../data-model.md](../data-model.md) |
**Extends**: [009 chat-conversation](../../009-persistent-conversation/contracts/chat-conversation.md)

## 1. `POST /chat` request

```text
{
  message: string,
  strategy?: string,
  reflect?: boolean,
  conversationId?: string,   // 009
  userId?: string            // NEW: trimmed, 1–128 chars; enables memory for this request
}
```

## 2. Response (200)

All fields from 009 are kept. The only change is a new metric inside `metrics`:

```text
metrics: {
  llmCalls, latencyMs, historyMessages,
  recalledMemories: number   // NEW: 0–3; always 0 without userId
}
```

Errors are unchanged. An invalid `userId` (empty, whitespace or longer than 128 characters) returns
400 `issues`. An embedding failure does **not** produce an error response (FR-011).

## 3. Behavior with `userId`

1. `recall(userId, message)` returns up to 3 memories with a score of at least 0.3. On failure, the
   error is logged to stderr and the turn continues with no memories.
2. The prompt is composed as memory block → history (009) → new message. See the
   [data model](../data-model.md).
3. `remember_fact` and `forget_fact` are offered to the strategy, bound to `userId`.
4. Without `userId`, steps 1–3 are skipped entirely.

## 4. Tools

| Name | Description must cover | Input | Output |
|---|---|---|---|
| `remember_fact` | Purpose; use only for durable facts about the user (name/identity, owned services, preferences); never transient questions or operational data; deduplicates near-identical facts; side effect: writes memory | `fact` | `{"created", "memory": {"id","fact"}}` |
| `forget_fact` | Purpose; use only when the user asks to forget; take the id from the "Memórias do usuário" block; side effect: deletes memory | `memoryId` (uuid) | `{"removed", "memoryId"}` |

Both descriptions are in Portuguese and follow the six-rule format of the other tools.

## 5. Strategy extension point (generic)

```text
interface ReasoningRunContext { extraTools?: readonly StructuredToolInterface[] }
interface ReasoningStrategy  { name; run(input: ReasoningInput, context?: ReasoningRunContext) }
```

- **ReAct** appends `extraTools` to its operational tools.
- **Plan-and-Execute** adds the extra tool names to the executor enum, the planner list and the
  executor `availableTools`, and dispatches extras through `tool.invoke(args)`.
- **`withReflection`, `withConversationHistory` and `withRecalledMemories`** forward `context`
  unchanged.

## 6. Module interfaces

```text
src/memory/embeddings.ts
  interface Embedder { embed(text): Promise<Float32Array> }   // 384, L2-normalized
  EMBEDDING_MODEL = "Xenova/all-MiniLM-L6-v2"; EMBEDDING_DIMENSIONS = 384
  getEmbedder(): Embedder                                     // lazy singleton, dynamic import, ipv4first, cache data/models

src/memory/fake-embedder.ts
  createFakeEmbedder(): Embedder                              // deterministic, for tests

src/memory/memory-store.ts
  DEDUP_THRESHOLD = 0.92; RECALL_MIN_SCORE = 0.3; RECALL_LIMIT = 3
  interface MemoryRecord { id, userId, fact, createdAt }
  interface MemoryStore { remember(userId, fact), recall(userId, query), forget(userId, id), close() }
  class SqliteMemoryStore implements MemoryStore              // constructor(path = OPSPILOT_DB | data/opspilot.db, embedder = getEmbedder())

src/memory/memory-tools.ts
  createMemoryTools(store, userId): [rememberFact, forgetFact]

src/agents/memory-context.ts
  composeInputWithMemories(input, recalled): string           // pure
  withRecalledMemories(strategy, recalled): ReasoningStrategy
```
