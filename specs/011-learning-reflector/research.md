# Research: Learning Reflector

**Feature**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md) | **Date**: 2026-11-28

## R1. Forget threshold (0.6), measured with the real embedder

These are fp32 all-MiniLM-L6-v2 dot products, computed with the project's own
`src/memory/embeddings.ts`.

The stored memories:

- M1: "O usuário prefere respostas curtas"
- M2: "O usuário se chama Igor"
- M3: "O usuário é responsável pelo serviço de pagamentos"
- M4: "O usuário prefere receber as respostas em inglês"

| `preference` description | M1 | M2 | M3 | M4 | Best | Result at ≥ 0.6, top-1 |
|---|---|---|---|---|---|---|
| prefere respostas curtas | **0.899** | 0.412 | 0.378 | 0.726 | M1 | removes M1 ✅ |
| prefiro respostas curtas | **0.751** | 0.408 | 0.440 | 0.520 | M1 | removes M1 ✅ |
| esqueça que prefiro respostas curtas | **0.745** | 0.467 | 0.460 | 0.588 | M1 | removes M1 ✅ |
| meu nome é Igor | 0.336 | **0.713** | 0.250 | 0.437 | M2 | removes M2 ✅ |
| responsável por pagamentos | 0.479 | 0.379 | **0.782** | 0.427 | M3 | removes M3 ✅ |
| prefiro respostas em inglês | 0.611 | 0.387 | 0.443 | **0.662** | M4 | removes M4 ✅ (margin 0.05) |
| o meu nome | 0.342 | 0.397 | 0.225 | 0.385 | M2 | nothing (false negative) |
| nome do usuário | 0.582 | 0.575 | 0.480 | 0.545 | M1 (wrong) | nothing (safe) |
| idioma das respostas | 0.579 | 0.344 | 0.366 | 0.527 | M1 (wrong) | nothing (safe) |

- **Decision**: `FORGET_MIN_SCORE = 0.6`, inclusive, removing **only the top-1** memory.
- **Rationale**: In this sample there were **zero wrong removals**, and every specific description
  removed the right memory.
  - **Top-1 matters**: "prefere respostas curtas" scores 0.726 against the *English* preference, but
    loses to the right memory (0.899).
  - **Vague descriptions are the only failure mode**, and they fail **safely**: they fall below 0.6
    and nothing is removed.
- **Mitigation for false negatives**: the `forget_preference` description instructs the model to
  pass the fact **as written in the "Memórias do usuário" block**. A copied fact scores about 1.0.
  The memory block keeps listing the facts verbatim (R5).
- **Alternatives considered**:
  - 0.5 would turn "nome do usuário" into a **wrong** removal of M1 (0.582).
  - 0.7 would miss "prefiro respostas em inglês" (0.662).

## R2. Reflector model call and schema

- **Decision**: reuse `invokeStructuredOutput` from `src/agents/structured-output.ts`, which tries
  function-calling and falls back to JSON mode, with a new stage `"Learning reflector"`.
  - **Schema**: `learningSchema = z.object({ hasLearning: z.boolean(), fact: z.string() })`, which is
    exactly the requested shape.
  - **Model**: from `modelFactory`, which is injected and defaults to `createModel()`, the same
    OpenRouter configuration as the assistant (spec Assumptions).
  - **Re-validation**: after the call, the output is re-validated with `learningSchema.parse`. As
    feature 010 found for Plan-and-Execute, not every model wrapper enforces the schema.
  - **Fact validation**: when `hasLearning` is true, `fact` is validated with feature 010's
    `factSchema` (trimmed, 1–500 characters). An invalid fact means nothing is stored.
- **Rationale**: The project already has one well-tested structured-output path. Reusing it gives
  the same retry and fallback behavior and makes the step testable with `FakeListChatModel`.

## R3. Reflector prompt (classification, FR-002/FR-003)

- **Decision**: a Portuguese system prompt. The input is **only** the user message (FR-001) and the
  output is `{ hasLearning, fact }`. Rules:

  | Return `hasLearning: true` (one durable fact or preference **about the user**) | Return `hasLearning: false` |
  |---|---|
  | identity or how to address them ("se chama Igor") | one-off requests, questions, commands ("liste os alertas", "abra um incidente") |
  | ownership or team ("responsável por pagamentos") | operational data (alerts, incidents, statuses) |
  | stable answer preferences ("prefere respostas curtas") | requests to forget or correct memories |
  | | **any secret**: passwords, tokens, keys, credentials |

  - **Fact format**: `fact` is a third-person, self-contained sentence such as "O usuário …", in the
    user's language.
  - **Several facts**: when the message has several, keep the most durable one.
  - **Examples**: the prompt includes 4 short positive and negative examples.
- **Rationale**: This covers the spec's acceptance scenarios and edge cases (mixed messages, forget
  requests, secrets). A third-person wording reads well inside the "Memórias do usuário" block.

## R4. Deterministic secret guard (FR-004, SC-002)

- **Decision**: `src/memory/secret-guard.ts` exports `looksLikeSecret(text): boolean`. A candidate
  fact is rejected before `remember` when it matches either kind of pattern:
  - **Keywords** (case-insensitive, word-bounded): `senha`, `password`, `passwd`, `token`,
    `api[_ -]?key`, `chave de api`, `secret`, `segredo`, `credencial`, `credential`, `bearer`,
    `private key`, `chave privada`.
  - **Credential shapes**:
    - `-----BEGIN [A-Z ]*PRIVATE KEY-----`;
    - AWS `AKIA[0-9A-Z]{16}`;
    - GitHub `gh[pousr]_[A-Za-z0-9]{30,}`;
    - OpenAI or Anthropic style `sk-[A-Za-z0-9_-]{20,}`;
    - Slack `xox[abpr]-[A-Za-z0-9-]{10,}`;
    - JWT `eyJ[\w-]+\.[\w-]+\.[\w-]+`;
    - any token of 32 or more `[A-Za-z0-9+/=_-]` characters with at least one digit and one letter.
- **Rationale**: The model instruction alone cannot guarantee "zero secrets stored" (SC-002). A
  conservative guard makes it deterministic and testable.
- **Trade-off (accepted)**: it can reject harmless facts that merely mention a keyword ("cuido do
  serviço de tokens"). Losing one learning is far better than storing a credential.
- **Alternatives considered**: storing a redacted version was rejected. The spec allows "only the
  non-secret part may be kept", but redaction risks partial leaks, so the whole candidate is dropped.

## R5. Tool set change (Q1 → A) and memory block (FR-009, FR-012)

- **Decision**:
  - **Tools**: `createMemoryTools(store, userId)` now returns only `[forgetPreference]`.
    `remember_fact` and `forget_fact` are deleted along with their tests, and their
    `forgetFactInputSchema` and `rememberFactInputSchema` exports are removed.
  - **`forget_preference`**:
    - input `{ preference: factSchema.describe(...) }`, with no `userId`;
    - it calls `store.forgetMostSimilar(userId, preference)` and returns
      `JSON.stringify({ removed: true, fact, memoryId })` or `{ removed: false }`;
    - errors are returned as `{ error }`.
  - **Memory block header**: changes from "…para esquecer use forget_fact com o id" to
    `Memórias do usuário (fatos duradouros; para esquecer use forget_preference com o texto do fato):`.
    Each line becomes `- <fact>`, **without** the id, since no tool takes ids any more.
- **Rationale**:
  - This follows clarification Q1 and Q2, and the copy-the-text mitigation from R1.
  - Dropping the ids removes opaque UUIDs from the prompt.
  - It supersedes feature 010's FR-010 and FR-014. The 010 spec stays as history, and 011 records
    the change.

## R6. Store: forget by similarity

- **Decision**: add `FORGET_MIN_SCORE = 0.6` and `forgetMostSimilar(userId, description)` to
  `MemoryStore` / `SqliteMemoryStore`. It returns `Promise<MemoryRecord | null>`:
  1. validate the user id and the description;
  2. embed the description;
  3. score all of the user's rows and take the single best;
  4. if `score >= 0.6`, delete it with the existing `deleteOwned` and return the record; otherwise
     return `null`.

  The id-based `forget` stays as an internal store method, used by tests and by
  `forgetMostSimilar`.
- **Rationale**: The same per-user scan as `recall` and the same owner-scoped delete.

## R7. Asynchrony, failure isolation and shutdown (FR-006/FR-007, SC-003/SC-004)

- **Decision**: `src/memory/learning-reflector.ts` exports `createLearningReflector({ memories, modelFactory })`,
  which returns:
  - `schedule(userId, message): void`. It starts `reflect()` without awaiting it, tracks the promise
    in a `Set`, and catches every error with `console.error("Learning reflection failed.", error)`.
    It never throws.
  - `reflect(userId, message): Promise<LearningOutcome>`, the awaitable core, used by unit tests.
    `LearningOutcome` is `"stored"`, `"duplicate"`, `"none"`, `"secret"` or `"invalid"`.
  - `drain(timeoutMs = 2000): Promise<void>`, which awaits pending reflections, up to the timeout.

  **Chat service**: it gets an optional `reflector?: LearningReflector` dependency and calls
  `reflector.schedule(request.userId, request.message)` **after** the conversation append succeeds,
  so only completed, non-aborted turns are reflected (FR-008). It is only called when `userId` and
  `memories` are both present. The returned result is identical with or without a reflector.

  **`index.ts`**: on shutdown, `await reflector.drain(2000)` before closing the stores, so a pending
  reflection usually completes. If one is still running, its store error is caught and logged
  (spec: losing it is acceptable, crashing is not).
- **Rationale**: Fire-and-forget keeps the response time unaffected. `drain` makes the asynchrony
  testable and keeps shutdown clean. The reflection's model call is not counted in the turn's
  `llmCalls`, since it is not part of producing the answer.
- **Alternatives considered**:
  - A persistent job queue was rejected as overkill for one best-effort background call per turn.
  - Awaiting before the response was rejected, because it violates FR-006.

## R8. Logging and privacy

- **Decision**: on success the reflector logs nothing to stdout, and the fact text is never logged.
  Failures go through `console.error` with the error only. The API process already uses stderr for
  errors.
- **Rationale**: Learned facts are personal data, so they must not be echoed into logs.

## R9. Tests (FR-011)

- **Decision**:
  - **`src/memory/secret-guard.test.ts`**: positive cases (each keyword and each credential shape,
    including a secret embedded in a valid fact) and negative cases ("O usuário se chama Igor",
    "prefere respostas curtas", "responsável por pagamentos").
  - **`src/memory/learning-reflector.test.ts`**: uses `FakeListChatModel` and `:memory:` with
    `createFakeEmbedder`. It covers:
    - a durable fact is stored (`"stored"`);
    - `hasLearning: false` stores nothing;
    - a secret fact is rejected (`"secret"`) with 0 rows;
    - a duplicate returns `"duplicate"`;
    - invalid output (bad JSON or an empty fact with `hasLearning: true`) returns `"invalid"`;
    - only the user message is sent to the model (prompt capture);
    - `schedule` swallows a throwing model and logs once;
    - `drain` waits for pending reflections.
  - **`src/memory/memory-store.test.ts`** (extended), with the table embedder: `forgetMostSimilar`
    at 0.65 removes the best match; at 0.55 it removes nothing; with two above 0.6 it removes only
    the best one; and it never touches another user's memories.
  - **`src/memory/memory-tools.test.ts`** (rewritten):
    - only `forget_preference` exists;
    - its schema has just `["preference"]`;
    - it removes only the bound user's memory;
    - a description below the threshold gives `removed: false`;
    - errors are returned as `{ error }`;
    - the description says to copy the text from "Memórias do usuário".
  - **`src/agents/memory-context.test.ts`** (updated): the new header, and lines without ids.
  - **`src/services/chat.test.ts`** (extended):
    - the extra tools are `["forget_preference"]` only;
    - with a deferred fake reflector, `run()` **resolves while the reflection is still pending**
      (SC-003);
    - a throwing reflector does not change the result (SC-004);
    - no `schedule` call without `userId`, on a failed strategy, or on an aborted turn.
  - The existing real-model `embeddings.test.ts` is unchanged.
- **Rationale**: These are deterministic and use no network, as the constitution's memory rule
  requires.
