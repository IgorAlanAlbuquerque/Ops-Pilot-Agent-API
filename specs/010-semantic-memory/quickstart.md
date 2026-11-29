# Quickstart: Semantic Memory

**Feature**: [spec.md](./spec.md) | **Contract**: [contracts/chat-memory.md](./contracts/chat-memory.md)

## Prerequisites

- Run `npm install`. It now includes `@huggingface/transformers` and adds about 480 MB to
  `node_modules`, mostly native ONNX binaries.
- The first time the model is used, about **90 MB** is downloaded into `data/models`, which git
  ignores. After that, memory works offline. Set `OPSPILOT_MODEL_CACHE` to use another folder.

## 1. Automated tests

```powershell
npm run test
npm run typecheck
```

Expected:

- **Store, tools, composition, chat and HTTP tests** use the fake embedder with no network:
  - dedup above 0.92;
  - top-3 results with a score of at least 0.3;
  - isolation between users;
  - forget scoped to the owner;
  - `recalledMemories`;
  - tools bound to one user;
  - recall failure does not fail the turn.
- **`src/memory/embeddings.test.ts`** uses the real model and checks:
  - "I own the payments service" is recalled for "Who is responsible for billing?" (about 0.56, no
    shared words);
  - "me chame de Igor" is recalled for "qual o meu nome?" (about 0.47);
  - an unrelated fact is not recalled.

  On the first run, this test downloads the model. Offline before the first download, or with
  `OPSPILOT_SKIP_MODEL_TESTS=1`, it is **skipped with an explicit reason**.

## 2. Manual check through `/chat` (uses the model)

```bash
npm run dev
# Turn 1: state a durable fact
curl -sS localhost:3000/chat -H "Content-Type: application/json" \
  -d '{"message":"Me chame de Igor. Eu sou o responsável pelo serviço de pagamentos.","userId":"igor"}'
# → trace contains remember_fact; recalledMemories: 0

# Turn 2: a NEW conversation (no conversationId), same user
curl -sS localhost:3000/chat -H "Content-Type: application/json" \
  -d '{"message":"qual o meu nome?","userId":"igor"}'
# → recalledMemories ≥ 1 and the answer uses "Igor"

# Turn 3: a different user does not see it
curl -sS localhost:3000/chat -H "Content-Type: application/json" \
  -d '{"message":"qual o meu nome?","userId":"outra-pessoa"}'
# → recalledMemories: 0

# Turn 4: forget
curl -sS localhost:3000/chat -H "Content-Type: application/json" \
  -d '{"message":"esqueça meu nome","userId":"igor"}'
# → trace contains forget_fact with the recalled id
```

Without `userId`, `/chat` behaves exactly as in feature 009.

## Verified results (2026-11-28)

- **Automated**: 143/143 pass (114 existing + 29 new), and the typecheck is clean.
  - The real-model tests **ran**, with none skipped: the vectors have 384 dimensions and norm about
    1, and both semantic recalls succeed with zero shared words.
  - The `data/opspilot.db` fingerprint was the same before and after.
  - `src/mcp`, `src/arena.ts` and `src/bench.ts` are unchanged.
  - The strategies contain no memory-specific code.
- **Manual, real chat model**, against a scratch `OPSPILOT_DB`:
  1. "Me chame de Igor. Eu sou o responsável pelo serviço de pagamentos." (userId `igor`): the agent
     called `remember_fact` with "O usuário se chama Igor e é responsável pelo serviço de pagamentos."
     and got `created: true`.
  2. In a **new** conversation, "qual o meu nome?" (`igor`): `recalledMemories: 1`, `historyMessages: 0`,
     answer "Seu nome é Igor."
  3. Same question as `outra-pessoa`: `recalledMemories: 0`, and the answer was that it has no name
     stored.
  4. "esqueça o meu nome, por favor" (`igor`): `recalledMemories: 1`; the agent called `forget_fact`
     with the recalled id and got `removed: true`.
  5. "qual o meu nome?" (`igor`): `recalledMemories: 0`, so the memory is gone.
- **Observation**: in step 1 the agent stored both facts (the name and the payments ownership) as
  **one** memory, so forgetting the name also removed the ownership. Memory granularity depends on
  the model; the `remember_fact` description could ask for one fact per call.
- **Bug found and fixed during implementation**: Plan-and-Execute trusted the executor's tool name.
  `withStructuredOutput` with `FakeListChatModel` does not enforce the schema, so an unknown tool
  reached `invokeOpsTool` and produced the observation `"undefined"`. The executor output is now
  re-validated with `executorSchema.parse`, so the tool set stays closed.
