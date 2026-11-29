# Tasks: Semantic Memory

**Input**: Design documents from `/specs/010-semantic-memory/`

**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md),
[data-model.md](./data-model.md), [contracts/chat-memory.md](./contracts/chat-memory.md),
[quickstart.md](./quickstart.md)

**Tests**: These are required by the request ("recall acha fato sem palavra em comum"), by spec FR-012
and SC-001–SC-007, and by constitution Principle III.

- Every test except one uses a deterministic embedder from `src/memory/fake-embedder.ts`, with no
  network and no model.
  - `createTableEmbedder(map)` gives exact, hand-chosen similarities for the threshold tests.
  - `createFakeEmbedder()` is a bag-of-words hash for general use.
- Only `src/memory/embeddings.test.ts` uses the real model.
- Stores use `:memory:`. **No test may touch `data/opspilot.db` or call a chat model.**

**Organization**: Tasks are grouped by user story so each story can be implemented and verified on
its own.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: US1, US2 or US3 from spec.md
- Every task names its exact file path

---

## Phase 1: Setup

- [X] T001 Record the baseline before any change:
  - run `node --import tsx --test "src/**/*.test.ts"` and `npm run typecheck`; expect 114 tests to
    pass and the typecheck to be clean;
  - record `md5sum data/opspilot.db` so you can prove later that the tests never touched it.
- [X] T002 Run `npm install @huggingface/transformers@^4.3.2`. Then confirm:
  - `package.json` lists `"@huggingface/transformers": "^4.3.2"` under `dependencies`, and no other
    dependency changed;
  - `npm ls zod` still shows a single Zod 4.
- [X] T003 Seed the model cache so it is not downloaded again: copy the cache already downloaded
  during `/speckit-plan`
  (`<scratchpad>/hf-probe/models-cache/Xenova/all-MiniLM-L6-v2/`) to
  `data/models/Xenova/all-MiniLM-L6-v2/`. Then confirm that `git check-ignore data/models` succeeds,
  so the 90 MB model is ignored. If the scratch cache no longer exists, skip this step: the first
  real-model test run downloads the model instead.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: The embedder abstraction and the memory schema that every story depends on.

**⚠️ CRITICAL**: No user story work starts until this phase is complete.

- [X] T004 [P] Create `src/memory/embeddings.ts`.

  Exports:
  - `EMBEDDING_MODEL = "Xenova/all-MiniLM-L6-v2"` and `EMBEDDING_DIMENSIONS = 384`;
  - `interface Embedder { embed(text: string): Promise<Float32Array> }`;
  - `getEmbedder(): Embedder`, a lazy singleton.

  On the first `embed()`:
  1. call `dns.setDefaultResultOrder("ipv4first")` (research R3);
  2. load the library with `const { pipeline, env } = await import("@huggingface/transformers")`,
     a **dynamic import**, so nothing is loaded at module import;
  3. set `env.cacheDir = resolve(process.env.OPSPILOT_MODEL_CACHE ?? "data/models")`;
  4. create `pipeline("feature-extraction", EMBEDDING_MODEL, { dtype: "fp32" })` and cache the
     pipeline **promise**.

  If loading fails, clear the cached promise so that a later call can retry, then rethrow.

  `embed(text)` returns `new Float32Array(output.data)` from
  `extractor(text, { pooling: "mean", normalize: true })`. It throws if the length is not 384.

  The file must not use `console.log` and must have no top-level side effects.
- [X] T005 [P] Create `src/memory/fake-embedder.ts`. It is a test helper and production code never
  imports it. Export:
  - **`createFakeEmbedder(): Embedder`**: deterministic. It splits the text into lowercase tokens
    (`/[\p{L}\p{N}]+/gu`), maps each token to a bucket with FNV-1a 32-bit modulo 384, adds 1 per
    token, then L2-normalizes. An empty token list gives a zero vector.
  - **`createTableEmbedder(table: Record<string, number[]>): Embedder`**: returns the listed vector
    for a known text, padded with zeros to 384 and L2-normalized, and throws on an unknown text.
  - **`angleVector(radians: number): number[]`**, which returns `[Math.cos(r), Math.sin(r)]`. The dot
    product of two such vectors is `cos(Δ)`, so tests can choose exact similarities.
- [X] T006 Create `src/memory/memory-store.ts` with constants, types and schema. The methods come in
  later tasks.
  - **Constants**: `DEDUP_THRESHOLD = 0.92`, `RECALL_MIN_SCORE = 0.3`, `RECALL_LIMIT = 3`.
  - **Schemas**: `userIdSchema = z.string().trim().min(1).max(128)` and
    `factSchema = z.string().trim().min(1).max(500)`.
  - **Types**: `interface MemoryRecord { id: string; userId: string; fact: string; createdAt: Date }`
    and `interface RecalledMemory { memory: MemoryRecord; score: number }`.
  - **`interface MemoryStore`**:
    - `remember(userId, fact): Promise<{ memory: MemoryRecord; created: boolean }>`;
    - `recall(userId, query): Promise<RecalledMemory[]>`;
    - `forget(userId, id): Promise<boolean>`;
    - `close(): void`.
  - **`class SqliteMemoryStore implements MemoryStore`**, with
    `constructor(path = process.env.OPSPILOT_DB ?? "data/opspilot.db", embedder: Embedder = getEmbedder())`.
    - Path handling is the same as `SqliteConversationStore`: `:memory:` is used as is; any other
      path is resolved with `resolve()` and gets `mkdirSync` on its directory.
    - Run `PRAGMA foreign_keys = ON`.
    - DDL:
      - `CREATE TABLE IF NOT EXISTS memories (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, fact TEXT NOT NULL CHECK (length(fact) > 0), embedding BLOB NOT NULL CHECK (length(embedding) = 1536), created_at TEXT NOT NULL)`;
      - `CREATE INDEX IF NOT EXISTS memories_user_id_idx ON memories(user_id)`.
    - Prepare `insertMemory`, `selectByUser` (`SELECT id, user_id, fact, embedding, created_at FROM memories WHERE user_id = ? ORDER BY created_at, id`)
      and `deleteOwned` (`DELETE FROM memories WHERE id = ? AND user_id = ?`).
    - Add private helpers `toBlob(Float32Array) → Buffer.from(v.buffer, v.byteOffset, v.byteLength)`
      and `fromBlob(Uint8Array) → new Float32Array(new Uint8Array(blob).buffer)`, which copies the
      bytes and so avoids alignment problems.

**Checkpoint**: The constructor creates the schema, importing `memory-store.ts` does not load the
transformers library, and the typecheck passes.

---

## Phase 3: User Story 1 - The assistant remembers durable facts across conversations (Priority: P1) 🎯 MVP

**Goal**:
- `recall` returns at most 3 memories of the user with a score of at least 0.3, best first.
- `/chat` with `userId` composes them into the prompt, before the history, and reports
  `recalledMemories`.
- Recall works with no shared words when the real model is used.

**Independent Test**: Store facts programmatically with `remember` (no chat tools needed), then send
a `/chat` turn with `userId` and verify the composed strategy input and `recalledMemories`.

### Tests for User Story 1 ⚠️ (write first, confirm they fail)

- [X] T007 [P] [US1] Create `src/memory/memory-store.test.ts`, with `:memory:` and
  `createTableEmbedder` using `angleVector`.
  - **`remember`** returns `created: true`, a UUID `id`, the trimmed `fact` and a `createdAt` `Date`.
  - **`recall` ordering and limit**: with 5 facts at angles giving similarities
    0.95 / 0.80 / 0.60 / 0.40 / 0.31 to the query, `recall` returns exactly the top 3, ordered
    0.95 > 0.80 > 0.60, and each `score` is within ±1e-6 of the expected value.
  - **`recall` floor**: facts at 0.31 and 0.29 return only the 0.31 one.
  - **No relevant facts**: when every fact scores below 0.3, `recall` returns `[]`.
  - **Isolation**: user B's facts are never returned for user A, even with a similarity of 1.0
    (SC-003).
  - **Validation**: `remember("", "x")`, `remember("u", "   ")` and a 129-character `userId` reject,
    and nothing is stored.
  - **BLOB**: `SELECT length(embedding)` equals 1536 for a stored row.
  - **Reopen**: using a temporary file directory, `remember`, `close()`, reopen, and `recall` still
    finds the fact.
- [X] T008 [P] [US1] Create `src/memory/embeddings.test.ts`, the real-model test for FR-012 and
  SC-001, with `{ timeout: 180_000 }`.
  - **Skip conditions**: skip with `t.skip("OPSPILOT_SKIP_MODEL_TESTS=1")` when that variable is set.
    Otherwise, if `getEmbedder().embed("ok")` throws, skip with `t.skip(\`model unavailable: ${error.message}\`)`.
    Never fail for a missing model.
  - **Assertions**:
    - the vector length is 384, and the norm is within 1 ± 1e-3;
    - with `new SqliteMemoryStore(":memory:", getEmbedder())`, remember
      "I own the payments service" for user "u1", then `recall("u1", "Who is responsible for billing?")`
      returns it with `score >= 0.3`;
    - remember "me chame de Igor", then `recall("u1", "qual o meu nome?")` includes it;
    - in a fresh store, remember "Meu nome é Igor", then
      `recall("u1", "Quantos alertas estão disparando?")` does **not** include it;
    - the test itself asserts that each query and fact pair shares zero lowercase word tokens.
- [X] T009 [P] [US1] Create `src/agents/memory-context.test.ts`.
  - `composeInputWithMemories("oi", [])` returns exactly `"oi"`.
  - With two recalled memories (ids `m1`, `m2`; facts `F1`, `F2`) and the input `"X"`, it returns
    exactly
    `"Memórias do usuário (fatos duradouros; para esquecer use forget_fact com o id):\n- [m1] F1\n- [m2] F2\n\nX"`.
  - `withRecalledMemories(fake, recalled).run(input, ctx)` calls `fake.run` with the composed input,
    passes **the same `ctx` object**, and keeps `name`.
- [X] T010 [P] [US1] Extend `src/services/chat.test.ts`, using
  `new SqliteMemoryStore(":memory:", createTableEmbedder(...))` passed as `memories`.
  - **Recall used**: with the fact "F" pre-remembered for user "igor" at similarity 0.8 to the message,
    `run({ message, userId: "igor", ... })` sends the strategy an input that **starts** with the
    memory block containing `[<id>] F`. With a `conversationId` that has history, the input has the
    memory block, then the history block, then the message, in that order.
    `metrics.recalledMemories === 1`.
  - **No `userId`**: recall is not called (spy on `memories.recall`), `recalledMemories === 0`, and
    the strategy input equals the 009 behavior.
  - **`userId` without `memories` configured**: `recalledMemories === 0`.
  - **Recall throws**: the turn still succeeds with `recalledMemories === 0`, and `console.error` is
    called once, stubbed and restored in `finally`.
- [X] T011 [P] [US1] Extend `src/http/server.test.ts`.
  - Every fake chat-service result also returns `metrics.recalledMemories: 0`.
  - The existing default-shape test expects `metrics.recalledMemories === 0`.
  - These requests return 400 with `issues`: `userId: ""`, `userId: "   "`, `userId: "x".repeat(129)`.
  - With `createChatService({ ..., memories })` and a pre-remembered fact, POST
    `{ message, userId: "igor" }` returns `metrics.recalledMemories === 1`.

### Implementation for User Story 1

- [X] T012 [US1] Implement in `src/memory/memory-store.ts`:
  - **`remember`** (no dedup yet): `userIdSchema.parse`, `factSchema.parse`, `embed(fact)`, insert
    with `crypto.randomUUID()` and the ISO `created_at`, and return `{ memory, created: true }`.
  - **`recall`**: parse `userId`, `embed(query)`, load `selectByUser`, compute the dot product with
    each stored vector, keep `score >= RECALL_MIN_SCORE`, sort descending, slice to `RECALL_LIMIT`,
    and map to `{ memory, score }`.
  - **`close()`**.
- [X] T013 [US1] Create `src/agents/memory-context.ts`:
  - `composeInputWithMemories(input: string, recalled: readonly RecalledMemory[]): string`, a pure
    function that returns `input` when nothing was recalled and otherwise the exact format of T009;
  - `withRecalledMemories(strategy, recalled): ReasoningStrategy`, which keeps `name` and whose
    `run(input, context)` calls
    `strategy.run({ ...input, input: composeInputWithMemories(input.input, recalled) }, context)`.
- [X] T014 [US1] Update `src/services/chat.ts`:
  - add an **optional** `memories?: MemoryStore` to `ChatServiceDependencies`;
  - add `userId?: string` to `ChatRequest`;
  - add `recalledMemories: number` to `ChatResult["metrics"]`.

  In `run`, after the conversation checks:
  1. `recalled = request.userId && memories ? await safeRecall(request.userId, request.message) : []`,
     where `safeRecall` catches the error, calls `console.error("Memory recall failed.", error)` and
     returns `[]`.
  2. Compose
     `withConversationHistory(withRecalledMemories(reflect ? withReflection(base, …) : base, recalled), history)`.
  3. Return `metrics.recalledMemories = recalled.length`.

  Persistence of conversation turns is unchanged.
- [X] T015 [US1] Update `src/http/server.ts`:
  - add `userId: z.string().trim().min(1).max(128).optional()` to `chatRequestSchema`;
  - add `recalledMemories: z.number().int().min(0).max(RECALL_LIMIT)` to `chatResultSchema.metrics`,
    importing `RECALL_LIMIT` from `../memory/memory-store.ts`.
- [X] T016 [US1] Update `src/index.ts`:
  - create `const memories = new SqliteMemoryStore()`, which uses the default `getEmbedder()` and the
    same `OPSPILOT_DB`;
  - pass it as `memories` to `createChatService`;
  - add `memories.close()` to `closeStores()`.

**Checkpoint**: T007–T011 pass, and T008 either passes with the real model or is skipped with a reason.

---

## Phase 4: User Story 2 - No duplicates, and the user can make it forget (Priority: P2)

**Goal**: Near-identical facts (similarity above 0.92) are stored once **per user**. `forget` removes
only the owner's memory.

**Independent Test**: Use `createTableEmbedder` with chosen similarities around the thresholds, then
call `remember`, `forget` and `recall` directly.

### Tests for User Story 2 ⚠️ (write first, confirm they fail)

- [X] T017 [US2] Extend `src/memory/memory-store.test.ts`, using the table embedder.
  - **Duplicate**: a second fact at similarity **0.95** to an existing one of the same user returns
    `created: false` and **the existing `id`**, and the row count stays 1.
  - **Not a duplicate**: a fact at **0.90** returns `created: true`, and the row count is 2.
  - **Per-user dedup**: the same fact remembered for "a" and for "b" gives `created: true` both times.
  - **Forget**:
    - `forget("a", id)` returns `true`, then `recall("a", <same text>)` excludes it (SC-004);
    - `forget("b", <a's id>)` returns `false` and a's memory still exists;
    - `forget("a", randomUUID())` returns `false`.

### Implementation for User Story 2

- [X] T018 [US2] In `remember` in `src/memory/memory-store.ts`, before inserting, scan
  `selectByUser(userId)`. If any stored vector has a dot product **strictly greater than**
  `DEDUP_THRESHOLD` with the new embedding, return `{ memory: <that record>, created: false }`
  without inserting.
- [X] T019 [US2] Implement `forget(userId, id)` in `src/memory/memory-store.ts`: parse `userId`, run
  `deleteOwned.run(id, userId)`, and return `result.changes > 0`.

**Checkpoint**: T017 passes (SC-002, SC-004).

---

## Phase 5: User Story 3 - Memories written and forgotten from the chat (Priority: P3)

**Goal**: With `userId`, both strategies are offered `remember_fact` and `forget_fact`, bound to that
user through a **generic** per-run `extraTools` context.

**Independent Test**:
1. Call the memory tools directly for user A and check that they only affect A.
2. Send a chat turn with `userId` and check that the strategy receives both tools.
3. Check that ReAct and Plan-and-Execute can use any extra tool.

### Tests for User Story 3 ⚠️ (write first, confirm they fail)

- [X] T020 [P] [US3] Create `src/memory/memory-tools.test.ts`, with
  `createMemoryTools(new SqliteMemoryStore(":memory:", createFakeEmbedder()), "a")`.
  - **`remember_fact`**: `remember_fact.invoke({ fact: "Meu nome é Igor" })` returns JSON with
    `created: true` and a `memory.id`, and the memory exists for "a" but not for "b".
  - **Duplicate fact**: invoking it again with the same fact returns `created: false`.
  - **Forget, own memory**: `forget_fact.invoke({ memoryId: <a's id> })` returns `removed: true`.
  - **Forget, another user's memory**: an id owned by "b" (from a second `createMemoryTools(store, "b")`)
    returns `removed: false`, and b's memory still exists (SC-007).
  - **Schemas**: the input JSON Schema properties are exactly `["fact"]` and `["memoryId"]`, with no
    `userId` (FR-013), and a non-UUID `memoryId` is rejected.
  - **Embedder failure**: when the embedder throws, `remember_fact` **resolves** to JSON with an
    `error` key and does not throw.
  - **Descriptions**:
    - `remember_fact` contains `duradouro`, `somente`/`apenas`, `não use` and `efeito colateral`;
    - `forget_fact` contains `esquecer`, `id` and `Memórias do usuário`.
- [X] T021 [P] [US3] Extend `src/agents/strategies.test.ts`.
  - **ReAct**: given `{ extraTools: [echoTool] }`, where `echoTool` is a `tool()` named `echo_extra`,
    the tool names bound by the capturing model include `echo_extra` plus the 6 operational tools.
  - **Plan-and-Execute**: with a fake model returning the plan `["Use echo."]` and the executor
    output `{"tool":"echo_extra","args":{"value":"x"}}`, `run(input, { extraTools: [echoTool] })`
    records an `action` for `echo_extra` and an `observation` equal to the tool's output.
  - **Plan-and-Execute without extras**: an executor output naming `echo_extra` is rejected as an
    invalid tool, so the enum stays closed.
- [X] T022 [P] [US3] Extend `src/agents/reflection.test.ts` and
  `src/agents/conversation-history.test.ts` so that `withReflection(inner)` and
  `withConversationHistory(inner, history)` pass the **same** context object to `inner.run`.
- [X] T023 [P] [US3] Extend `src/services/chat.test.ts`.
  - With `userId` and `memories`, the strategy's second argument has `extraTools` named
    `["remember_fact", "forget_fact"]`.
  - Invoking `remember_fact` from that context stores a memory for **that `userId`**.
  - Without `userId`, the second argument has no `extraTools`.

### Implementation for User Story 3

- [X] T024 [US3] In `src/agents/types.ts`:
  - export `interface ReasoningRunContext { extraTools?: readonly StructuredToolInterface[] }`, with
    the type imported from `@langchain/core/tools`;
  - change `ReasoningStrategy.run` to `run(input: ReasoningInput, context?: ReasoningRunContext): Promise<ReasoningResult>`.
- [X] T025 [US3] In `src/agents/react.ts`, accept `context` in `run`. Pass
  `tools: [...Object.values(createOpsTools(...)), ...(context?.extraTools ?? [])]` to
  `createReactAgent`.
- [X] T026 [US3] In `src/agents/plan-and-execute.ts`, accept `context` in `run`.
  - **Executor schema**: build `executorSchema` per run as `z.object({ tool: z.enum([...BASE_TOOL_NAMES, ...extraNames]), args })`,
    where `BASE_TOOL_NAMES` are the 6 existing names.
  - **Planner prompt**: append the extra names to the allowed-tool list.
  - **Executor hints**: append `{ name, description }` to the executor's `availableTools` for each
    extra tool.
  - **Dispatch**: if `output.tool` matches an extra tool, call `String(await extra.invoke(args))`;
    otherwise call `invokeOpsTool`.

  Keep every existing behavior when there are no extra tools.
- [X] T027 [US3] Forward `context` unchanged to the inner strategy in `withReflection` in
  `src/agents/reflection.ts`, which today calls `strategy.run(request)`, and in
  `withConversationHistory` in `src/agents/conversation-history.ts`.
  `src/agents/memory-context.ts` already forwards it, from T013.
- [X] T028 [US3] Create `src/memory/memory-tools.ts`.

  `createMemoryTools(store: MemoryStore, userId: string)` returns
  `[rememberFact, forgetFact]`, built with `tool()` from `@langchain/core/tools`:
  - **`remember_fact`**:
    - schema `z.object({ fact: z.string().trim().min(1).max(500).describe(<pt>) })`;
    - it calls `store.remember(userId, fact)` and returns
      `JSON.stringify({ created, memory: { id, fact } })`.
  - **`forget_fact`**:
    - schema `z.object({ memoryId: z.uuid().describe(<pt>) })`;
    - it calls `store.forget(userId, memoryId)` and returns
      `JSON.stringify({ removed, memoryId })`.

  Both tools catch any error and return `JSON.stringify({ error: <message> })`. Neither schema has a
  `userId` field.

  Descriptions are in Portuguese and follow the six-rule format of the other tools:
  - **remember_fact**: purpose; use only for durable facts about the user (nome/identidade, serviços
    pelos quais é responsável, preferências); não use para perguntas passageiras nem dados
    operacionais; near-identical facts are deduplicated; efeito colateral: grava memória.
  - **forget_fact**: purpose; use only when the user asks to esquecer; take the id from the block
    "Memórias do usuário"; efeito colateral: remove memória.
- [X] T029 [US3] In `src/services/chat.ts`, when `request.userId && memories`, call
  `strategy.run(input, { extraTools: createMemoryTools(memories, request.userId) })`. Otherwise call
  `strategy.run(input)`.

**Checkpoint**: T020–T023 pass. The tools are bound to one user, and both strategies accept extra
tools.

---

## Phase 6: Polish & Cross-Cutting Concerns

- [X] T030 Run `node --import tsx --test "src/**/*.test.ts"` and `npm run typecheck`.
  - Expect the T001 baseline plus all new tests to pass, and the typecheck to be clean.
  - Confirm that `embeddings.test.ts` actually **ran** and was not skipped.
  - Confirm that `md5sum data/opspilot.db` is unchanged from T001.
  - Confirm with `git diff --stat` that `src/mcp/server.ts`, `src/arena.ts` and `src/bench.ts` are
    unchanged.
- [X] T031 [P] Run `/speckit-constitution` to record the new dependency `@huggingface/transformers`,
  the local model cache `data/models` (ignored by git) and the `src/memory/` layout in "Stack e
  comandos do projeto" in `.specify/memory/constitution.md`. This is a MINOR bump, 1.3.0 → 1.4.0
  (plan Complexity Tracking).
- [X] T032 [P] Add a line about the optional `userId` memory and the `OPSPILOT_MODEL_CACHE` variable
  (default `data/models`) to `.github/copilot-instructions.md`.
- [X] T033 Optional manual check from quickstart §2, which uses the real chat model. Use a scratch
  `OPSPILOT_DB` and run 4 turns:
  1. state the fact; `remember_fact` should appear in the trace;
  2. in a new conversation, recall it with `recalledMemories ≥ 1`;
  3. another `userId` gets `recalledMemories: 0`;
  4. forget it; `forget_fact` should appear in the trace.

  Record the results in `specs/010-semantic-memory/quickstart.md`.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup**: T001 → T002 → T003, in order (T003 needs the library installed only to make sense).
- **Foundational**: T004 and T005 can run in parallel (different files). T006 imports `Embedder`
  from T004. All three block every story.
- **US1 (T007–T016)**: depends on Foundational. This is the MVP.
- **US2 (T017–T019)**: depends on T012, since it extends the same `remember` and adds `forget`.
- **US3 (T020–T029)**:
  - T028 depends on T018/T019, because the tools rely on dedup and forget;
  - T025–T027 depend on T024;
  - T029 depends on T014 and T028.
- **Polish**: T030 runs last. T031 and T032 can run in parallel.

### Within Each User Story

- Tests are written first and must fail before implementation.
- These tasks share a file and run in order:
  - `memory-store.ts`: T006 → T012 → T018 → T019;
  - `memory-store.test.ts`: T007 → T017;
  - `chat.ts`: T014 → T029;
  - `chat.test.ts`: T010 → T023;
  - `plan-and-execute.ts`: T026;
  - `types.ts`: T024, before T025, T026 and T027.

### Parallel Opportunities

- T004 and T005.
- T007, T008, T009, T010 and T011, which are five different test files.
- T020, T021, T022 and T023, which are separate test files (T022 touches two files of its own).
- T031 and T032.

---

## Parallel Example: User Story 1

```text
Task: "Store recall/isolation/validation tests in src/memory/memory-store.test.ts"   (T007)
Task: "Real-model semantic test in src/memory/embeddings.test.ts"                    (T008)
Task: "Composition tests in src/agents/memory-context.test.ts"                       (T009)
Task: "Chat recall + order + fail-soft tests in src/services/chat.test.ts"           (T010)
Task: "HTTP userId validation + metric tests in src/http/server.test.ts"             (T011)
```

## Parallel Example: User Story 3

```text
Task: "Memory tools bound to one user in src/memory/memory-tools.test.ts"            (T020)
Task: "Extra tools reach ReAct and Plan-and-Execute in src/agents/strategies.test.ts" (T021)
Task: "Decorators forward context in reflection/conversation-history tests"           (T022)
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Phase 1, then Phase 2.
2. Phase 3 (T007–T016): `/chat` with `userId` recalls facts that were stored programmatically, and
   the semantic test proves recall without shared words.
3. **Stop and validate**.

### Incremental Delivery

1. US1: recall and injection (MVP).
2. US2: dedup and forget hygiene.
3. US3: chat-driven writes through generic per-run tools.
4. Polish: full validation, the constitution amendment and the manual run.

## Notes

- Do not import `@huggingface/transformers` statically anywhere. Only `embeddings.ts` imports it,
  dynamically.
- Do not add memory-specific code to `react.ts`, `plan-and-execute.ts` or `reflection.ts`. They only
  gain the generic `extraTools` and context forwarding (FR-007).
- Thresholds: dedup is **> 0.92**, recall is **≥ 0.3**, and recall returns the **top 3**. Use the
  named constants and never repeat the literals.
- The memory tools never accept `userId`; it is bound by `createMemoryTools(store, userId)`.
- Commit after each phase checkpoint.
