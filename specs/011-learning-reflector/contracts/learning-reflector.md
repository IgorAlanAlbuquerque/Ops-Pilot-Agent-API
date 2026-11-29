# Contract: Learning Reflector and `forget_preference`

**Feature**: [../spec.md](../spec.md) | **Data model**: [../data-model.md](../data-model.md) |
**Changes**: [010 chat-memory](../../010-semantic-memory/contracts/chat-memory.md)

## 1. `/chat` (HTTP)

There is **no change** to the request or response shape. `metrics.recalledMemories` keeps its
meaning. Learning is a side effect after the response, and the reflection's model call is **not**
included in `metrics.llmCalls`.

## 2. Tools offered with `userId` (replaces 010 §4)

| Name | Description must cover | Input | Output |
|---|---|---|---|
| `forget_preference` | Purpose: forget a fact or preference about the user. Use only when the user asks to forget or correct one. Pass the fact **as written** in the "Memórias do usuário" block. Removes at most the single closest memory, and only when it is clearly the same fact. Side effect: deletes a memory | `preference` | `{"removed":true,"fact":"…","memoryId":"…"}`, `{"removed":false}` or `{"error":"…"}` |

`remember_fact` and `forget_fact` are **removed**. Facts are written only by the reflector.

## 3. Module interfaces

```text
src/memory/secret-guard.ts
  looksLikeSecret(text: string): boolean

src/memory/learning-reflector.ts
  learningSchema = z.object({ hasLearning: z.boolean(), fact: z.string() })
  type LearningOutcome = "stored" | "duplicate" | "none" | "secret" | "invalid"
  interface LearningReflector {
    reflect(userId, message): Promise<LearningOutcome>   // awaitable core (tests)
    schedule(userId, message): void                      // fire-and-forget; never throws; logs failures
    drain(timeoutMs?: number): Promise<void>             // await pending reflections (shutdown, tests)
  }
  createLearningReflector({ memories: MemoryStore, modelFactory?: () => BaseChatModel }): LearningReflector

src/memory/memory-store.ts   (additions)
  FORGET_MIN_SCORE = 0.6
  MemoryStore.forgetMostSimilar(userId, description): Promise<MemoryRecord | null>

src/memory/memory-tools.ts   (changed)
  createMemoryTools(store, userId): [forgetPreference]

src/agents/memory-context.ts (changed)
  header "… para esquecer use forget_preference com o texto do fato:", lines "- <fact>"

src/agents/structured-output.ts (changed)
  StructuredOutputStage += "Learning reflector"

src/services/chat.ts (changed)
  ChatServiceDependencies.reflector?: LearningReflector
  // after a successful, non-aborted append, and only with userId + memories:
  //   reflector.schedule(userId, message)
```
