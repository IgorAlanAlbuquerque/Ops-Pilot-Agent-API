# Research: Semantic Memory

**Feature**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md) | **Date**: 2026-11-28

Every finding below was measured on this machine (Windows 11, Node 24.15). I installed
`@huggingface/transformers@4.3.2` into an isolated scratch folder and loaded the real model there,
outside the project.

## R1. Library, model, precision

- **Decision**:
  - **Dependency**: add `@huggingface/transformers@^4.3.2`.
  - **Pipeline**: `pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2", { dtype: "fp32" })`.
  - **Embedding call**: `extractor(text, { pooling: "mean", normalize: true })`, which returns a
    `Float32Array` of length 384 from `output.data`.
- **Rationale**:
  - `Xenova/all-MiniLM-L6-v2` is the ONNX export of `sentence-transformers/all-MiniLM-L6-v2` that
    transformers.js loads.
  - Measured: 384 dimensions, vector norm `1.0000`, which confirms normalization, so similarity is
    the dot product. One embedding takes about 7–9 ms.
  - **fp32 rather than the q8 quantized model**:
    - q8 is smaller: 23 MB against 90 MB for fp32.
    - q8 shifts the scores. The dedup pair "I own the payments service" / "I am the owner of the
      payments service" scores **0.931 with fp32** and **0.919 with q8**, so q8 lands on the other
      side of the 0.92 dedup threshold.
    - The thresholds in the request (0.92 / 0.3) only behave as specified with the reference
      precision.
- **Alternatives considered**:
  - q8, rejected as above.
  - A remote embeddings API, rejected because spec FR-003 requires local computation with no
    credentials.
- **Cost (measured)**:
  - `node_modules` grows by about **480 MB**, 288 MB of which is `onnxruntime-node` native binaries
    and about 29 MB is `sharp`/`@img`.
  - The model cache is about **90 MB**.

## R2. Real similarities for the thresholds and the semantic test

These are fp32 dot products. `shared` lists the words the two sentences have in common.

| Score | Shared | Pair |
|---|---|---|
| **0.560** | none | "I own the payments service" ~ "Who is responsible for billing?" |
| 0.514 | none | "My favorite fruit is mango" ~ "Which tropical food do I enjoy eating?" |
| **0.473** | none | "me chame de Igor" ~ "qual o meu nome?" |
| 0.382 | none | "Sou responsável pelo serviço de pagamentos" ~ "Quem cuida da cobrança?" |
| 0.302 | none | "Meu nome é Igor" ~ "Como devo te chamar?" (borderline) |
| 0.239 | none | "Meu nome é Igor" ~ "Quantos alertas estão disparando?" (correctly below 0.3) |
| −0.026 | none | "My favorite fruit is mango" ~ "The checkout service has elevated 5xx errors" |
| 0.931 | many | "I own the payments service" ~ "I am the owner of the payments service" (dedup) |
| 0.991 | all | "Meu nome é Igor" ~ "meu nome é Igor." (dedup) |

- **Decision**:
  - The semantic test (FR-012, SC-001) uses "I own the payments service" → "Who is responsible for
    billing?" (0.560), and "me chame de Igor" → "qual o meu nome?" (0.473). Both share zero words and
    clear 0.3 with a wide margin.
  - Negative check: "Meu nome é Igor" vs "Quantos alertas estão disparando?" (0.239) is **not**
    recalled.
- **Finding (spec limitation)**: the model was trained mostly on English. Portuguese
  paraphrases with no shared words score around 0.30–0.47, against 0.51–0.56 for English, so some
  Portuguese recalls will sit near the 0.3 floor. The request fixed the thresholds; this is recorded,
  and a multilingual model is a possible follow-up.

## R3. Model download and cache

- **Decision**:
  - **Cache**: `env.cacheDir = process.env.OPSPILOT_MODEL_CACHE ?? "data/models"`. `data/` is already
    ignored, so the 90 MB model is never committed, and the cache survives `npm ci`.
  - **IPv4 first**: before the first model fetch, call `dns.setDefaultResultOrder("ipv4first")`.
- **Rationale**: The first download on this machine **failed** with
  `ConnectTimeoutError … attempted addresses: 2600:9000:…:443` (IPv6), because this network does not
  route IPv6. With `--dns-result-order=ipv4first`, the same download succeeded (the first load,
  including the download, took about 6.2 s; later loads take 0.3–3 s). Doing this inside the
  embeddings module makes first use work on IPv6-broken networks without asking users for Node flags.
- **Alternatives considered**: Documenting a `NODE_OPTIONS` flag was rejected because it is easy to
  miss, and an MCP client or npm script would not inherit it.

## R4. Lazy singleton and isolation from the rest of the app

- **Decision**: `src/memory/embeddings.ts` exports:
  - `interface Embedder { embed(text: string): Promise<Float32Array> }`;
  - `getEmbedder(): Embedder`, a lazy singleton.

  The library is loaded with a **dynamic** `await import("@huggingface/transformers")` on the first
  `embed()` call, and the pipeline promise is cached. If loading fails, the cached promise is cleared
  so that a later call can retry, and the error propagates to the caller. Every vector is checked to
  have length 384.
- **Rationale**:
  - The 288 MB ONNX runtime is not loaded at API startup, nor in any test or entrypoint that does not
    embed (MCP server, arena, bench, the unrelated tests).
  - The `Embedder` interface lets the store take a deterministic fake in tests (FR-012).

## R5. Store design (`src/memory/memory-store.ts`)

- **Decision**: put the `MemoryStore` interface and `SqliteMemoryStore` in this file, at the path the
  request asked for, instead of the `models/` + `store/` split used elsewhere.
  - **Table**:
    `CREATE TABLE IF NOT EXISTS memories (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, fact TEXT NOT NULL CHECK (length(fact) > 0), embedding BLOB NOT NULL CHECK (length(embedding) = 1536), created_at TEXT NOT NULL)`.
    1536 bytes = 384 × 4.
  - **Index**: `memories_user_id_idx (user_id)`.
  - **Embedding storage**: written as `Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength)`
    and read back as a copied `Float32Array`, which avoids alignment problems.
  - **`remember(userId, fact)`**:
    1. validate `userId` and `fact`;
    2. embed the fact;
    3. load the user's memories with one prepared `SELECT … WHERE user_id = ?`;
    4. if any has a dot product **> 0.92**, return `{ memory: existing, created: false }`;
    5. otherwise insert it with a `crypto.randomUUID()` id and return `{ created: true }`.
  - **`recall(userId, query)`**: embed the query, score every memory of the user, keep `score >= 0.3`,
    sort by score descending, and return the top **3** as `{ memory, score }[]`.
  - **`forget(userId, id)`**: `DELETE FROM memories WHERE id = ? AND user_id = ?` and return
    `changes > 0`.
  - The constants `DEDUP_THRESHOLD = 0.92`, `RECALL_MIN_SCORE = 0.3` and `RECALL_LIMIT = 3` are
    exported.
- **Rationale**:
  - Dot products are computed in JavaScript over one user's rows, which is fine at OpsPilot's scale
    of tens or hundreds of facts per user.
  - The same `OPSPILOT_DB`, DDL style and prepared statements are used as in `SqliteOpsStore` and
    `SqliteConversationStore`.
- **Alternatives considered**: A SQLite vector extension (`sqlite-vec`) was rejected. It would add a
  native extension, and it isn't needed for this volume.

## R6. Generic per-request extra tools (FR-007, FR-010)

- **Decision**:
  - Add an optional context parameter, `ReasoningStrategy.run(input, context?: ReasoningRunContext)`,
    where `ReasoningRunContext = { extraTools?: readonly StructuredToolInterface[] }`.
  - **ReAct** uses `[...opsTools, ...extraTools]`.
  - **Plan-and-Execute**, per run:
    - builds the executor `tool` enum from the base names plus the extra tool names;
    - adds the extra tools to the planner's tool list and to the executor's `availableTools`, with
      their name and description;
    - dispatches an extra tool through `tool.invoke(args)`, and everything else through
      `invokeOpsTool`.
  - **`withReflection` and `withConversationHistory`** only forward `context` to the inner strategy.
- **Rationale**: The mechanism is fully generic and knows nothing about memory. Strategies stay free
  of memory-specific code (FR-007). `reasoningInputSchema` parsing strips unknown keys, so tools
  cannot travel inside `input`; a separate parameter is required.
- **Alternatives considered**: Rebuilding the strategy registry on every request with extra
  dependencies was rejected. It means a larger change in the chat service and `index.ts`, and it
  duplicates construction.

## R7. Memory tools (`src/memory/memory-tools.ts`)

- **Decision**: `createMemoryTools(store: MemoryStore, userId: string)` returns two LangChain tools,
  **bound to `userId`** (FR-013).
  - **`remember_fact`**:
    - input `{ fact: z.string().trim().min(1).max(500) }`;
    - result JSON `{ created, memory: { id, fact } }`.
  - **`forget_fact`**:
    - input `{ memoryId: z.uuid() }`;
    - result JSON `{ removed, memoryId }`, with `removed: false` for an unknown id or one owned by
      another user.
  - **Description (Portuguese)**: purpose; when to use; only durable facts (identity, ownership,
    preferences), never transient questions; forget only when the user asks; to forget, use the id
    shown in the memory block; side effect: writes memory.
  - **Failures** such as the model being unavailable return a readable JSON error and never throw,
    following the same "errors are observations" rule as feature 007.

## R8. Prompt composition, order and the metric

- **Decision**:
  - `src/agents/memory-context.ts` provides:
    - `composeInputWithMemories(input, recalled)`, a pure function that returns `input` unchanged
      when nothing was recalled;
    - `withRecalledMemories(strategy, recalled)`, a decorator.
  - **Memory block**:

    ```text
    Memórias do usuário (fatos duradouros; para esquecer use forget_fact com o id):
    - [<id>] <fact>
    ```

    followed by a blank line.
  - **Order**: the chat service composes
    `withConversationHistory(withRecalledMemories(core, recalled), history)`. History is prepended to
    the message first, then the memory block goes in front of that, giving the final order memory →
    history → new message, as in the spec edge case.
  - **Recall query**: the raw `request.message`, not the composed text.
  - **Metric**: `metrics.recalledMemories = recalled.length`, between 0 and 3.
- **Rationale**: This mirrors the history decorator from 009, and ids are visible for `forget_fact`
  (FR-014).

## R9. Chat service and HTTP changes

- **Decision**:
  - **Chat service**: add an optional `memories?: MemoryStore` to `ChatServiceDependencies`, and
    `userId?: string` to `ChatRequest`. When both are present:
    - recall in a `try/catch`. On failure, call `console.error("Memory recall failed", error)` and
      continue with `[]` (FR-011);
    - pass `createMemoryTools(memories, userId)` as `extraTools`.

    Without a `userId`, or without `memories`, nothing changes (FR-009).
  - **HTTP**:
    - request: `userId: z.string().trim().min(1).max(128).optional()`;
    - response: `metrics.recalledMemories: z.number().int().min(0).max(3)`.
  - **`index.ts`**: creates `new SqliteMemoryStore()` (same `OPSPILOT_DB`; the default embedder is
    `getEmbedder()`), passes it as `memories`, and closes it on every path where the other stores are
    closed.
- **Rationale**:
  - Memory stays optional at the service level, so existing tests and composition keep working.
  - Recall failures never fail the turn.

## R10. Tests

- **Decision**:
  - **Fake embedder** (`src/memory/fake-embedder.ts`, exported for tests): a deterministic
    bag-of-words hash into 384 dimensions, L2-normalized. Identical wording gives 1.0, and no shared
    tokens gives 0.0. It is used by the store, tools and chat tests, with no network and no model.
  - **`src/memory/memory-store.test.ts`** (fake embedder, `:memory:`):
    - dedup above 0.92;
    - a separate memory at 0.92 or below;
    - per-user dedup and isolation;
    - top-3 ordering and the 0.3 floor;
    - forget scoped to the owner;
    - empty fact or `userId` rejected;
    - BLOB round-trip at 1536 bytes;
    - reopening a file keeps memories.
  - **`src/memory/embeddings.test.ts`** (real model, FR-012):
    - **assertions**: 384 dimensions with norm ≈ 1; "I own the payments service" is recalled for "Who
      is responsible for billing?"; "me chame de Igor" is recalled for "qual o meu nome?"; "Meu nome
      é Igor" is **not** recalled for "Quantos alertas estão disparando?";
    - **skips** with an explicit reason when the model cannot be loaded (offline before the first
      download) or when `OPSPILOT_SKIP_MODEL_TESTS=1`;
    - timeout of 120 s for the first download.
  - **Other test files**: `memory-tools.test.ts`, `memory-context.test.ts`, plus extensions to
    `chat.test.ts`, `strategies.test.ts`, `reflection.test.ts` and `server.test.ts`. These cover the
    tools bound to one user (SC-007), the composition order, `recalledMemories`, recall failure, and
    extra tools reaching both strategies through reflection.
- **Note**: The first run of `npm run test` on a fresh machine downloads about 90 MB, once, into
  `data/models`. After that, the suite runs offline.
