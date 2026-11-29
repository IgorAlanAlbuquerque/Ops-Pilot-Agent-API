# Data Model: Learning Reflector

**Feature**: [spec.md](./spec.md) | **Research**: [research.md](./research.md)

No new tables. Learned facts are rows in feature 010's `memories` table, written through
`MemoryStore.remember`, with dedup above 0.92 and isolation per `userId`.

## Learning Reflection result (structured output)

| Field | Type | Rules |
|---|---|---|
| `hasLearning` | boolean | `true` only for one durable fact or preference about the user |
| `fact` | string | When `hasLearning` is true it must pass `factSchema` (trimmed, 1–500 characters), as a third-person sentence ("O usuário …"). It is ignored when `hasLearning` is false |

## Learning outcome (internal, for tests and diagnostics)

| Outcome | Meaning | Stored? |
|---|---|---|
| `stored` | A new memory was created | Yes |
| `duplicate` | Dedup kept the existing memory (similarity > 0.92) | No new row |
| `none` | `hasLearning: false` | No |
| `secret` | Rejected by `looksLikeSecret` | No |
| `invalid` | Output failed schema or fact validation | No |

Thrown errors (model, network, embedder, store) are caught in `schedule` and logged.

## Lifecycle of one turn

```text
/chat (userId) ─▶ strategy answers ─▶ conversation append ok ─▶ response returned to client
                                                   │
                                                   └─▶ reflector.schedule(userId, userMessage)   (background)
                                                          ├─▶ model → { hasLearning, fact }
                                                          ├─▶ validate schema + factSchema
                                                          ├─▶ looksLikeSecret(fact)? → drop
                                                          └─▶ memories.remember(userId, fact)   (dedup > 0.92)
```

There is no reflection when the turn fails or is aborted, when the request has no `userId`, or when
no memory store is configured.

## MemoryStore additions

| Member | Behavior |
|---|---|
| `FORGET_MIN_SCORE = 0.6` | Inclusive threshold for forgetting by description |
| `forgetMostSimilar(userId, description)` | Embeds the description, takes the user's **single** best memory, and deletes it **only if** its score is at least 0.6. Returns the removed `MemoryRecord`, or `null` |

## Memory tool (replaces 010's `remember_fact` and `forget_fact`)

| Tool | Input | Result | Side effect |
|---|---|---|---|
| `forget_preference` | `{ preference: string }` (trimmed, 1–500 characters; no `userId`) | `{"removed": true, "fact", "memoryId"}`, `{"removed": false}` or `{"error"}` | Deletes at most one memory of the bound user |

## Memory block in the prompt (supersedes the 010 format)

```text
Memórias do usuário (fatos duradouros; para esquecer use forget_preference com o texto do fato):
- <fact>
- <fact>

<history block (009), if any>
<new message>
```

The lines no longer carry memory ids.
