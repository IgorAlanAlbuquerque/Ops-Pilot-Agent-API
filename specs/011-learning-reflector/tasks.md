# Tasks: Learning Reflector

**Input**: Design documents from `/specs/011-learning-reflector/`

**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md),
[data-model.md](./data-model.md), [contracts/learning-reflector.md](./contracts/learning-reflector.md),
[quickstart.md](./quickstart.md)

**Tests**: Required by spec FR-011, SC-001–SC-006 and constitution Principle III.

- The reflector model is always `FakeListChatModel`.
- Embeddings come from `createFakeEmbedder()`, or `createTableEmbedder()` for the exact-threshold
  cases.
- Stores use `:memory:`.
- **No test may call a real chat model, use the network, or touch `data/opspilot.db`.**
- The existing real-model `embeddings.test.ts` stays unchanged.

**Organization**: Tasks are grouped by user story so each story can be implemented and verified on
its own.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: US1, US2 or US3 from spec.md
- Every task names its exact file path

---

## Phase 1: Setup

- [X] T001 Record the baseline before any change:
  - run `node --import tsx --test "src/**/*.test.ts"` and `npm run typecheck`; expect 143 tests to
    pass with the real-model tests running, and the typecheck to be clean;
  - record `md5sum data/opspilot.db`, to prove later that the tests never touched it.

---

## Phase 2: Foundational (Blocking Prerequisites)

**⚠️ CRITICAL**: No user story work starts until this phase is complete.

- [X] T002 In `src/agents/structured-output.ts`, add `"Learning reflector"` to the
  `StructuredOutputStage` union. This is the only change to the file.

**Checkpoint**: The typecheck passes.

---

## Phase 3: User Story 1 - OpsPilot learns durable facts without being asked (Priority: P1) 🎯 MVP

**Goal**: After a successful turn with `userId`, a background reflection distills one durable,
non-secret fact from the **user message** and stores it through `memories.remember`. The response
never waits for it.

**Independent Test**:
- Call `reflect()` directly with a fake model returning `{ hasLearning: true, fact }` and check that
  the memory is stored.
- Through the chat service with a deferred fake reflector, check that `run()` resolves while the
  reflection is still pending.

### Tests for User Story 1 ⚠️ (write first, confirm they fail)

- [X] T003 [P] [US1] Create `src/memory/secret-guard.test.ts`.
  - `looksLikeSecret` returns `true` for each of these:
    - `"minha senha é Hunter2!"`, `"o password do grafana é x"`, `"meu token do pagerduty é abc"`;
    - `"api key: 123"`, `"API_KEY=zzz"`, `"chave de api do datadog"`, `"segredo do vault"`,
      `"credencial do banco"`, `"Bearer abc.def"`;
    - `"-----BEGIN OPENSSH PRIVATE KEY-----"`, `"AKIAIOSFODNN7EXAMPLE"`,
      `"ghp_" + "a".repeat(36)`, `"sk-" + "A1".repeat(12)`, `"xoxb-123456789012-abc"`;
    - a JWT `"eyJhbGciOi.eyJzdWIiOi.SflKxwRJ"`;
    - a 40-character mixed letter and digit token;
    - a secret embedded in a valid fact: `"O usuário cuida do checkout e o token dele é ghp_" + "b".repeat(36)`.
  - It returns `false` for `"O usuário se chama Igor"`, `"O usuário prefere respostas curtas"`,
    `"O usuário é responsável pelo serviço de pagamentos"` and
    `"O usuário trabalha no time de SRE desde 2021"`.
- [X] T004 [P] [US1] Create `src/memory/learning-reflector.test.ts`. Use
  `createLearningReflector({ memories: new SqliteMemoryStore(":memory:", createFakeEmbedder()), modelFactory: () => model })`
  with a `FakeListChatModel` subclass that captures the prompts (as in `strategies.test.ts`).
  - **Stored**: with the model returning `{"hasLearning":true,"fact":"O usuário se chama Igor"}`,
    `reflect("igor", "me chame de Igor")` resolves to `"stored"`, and
    `memories.recall("igor", "O usuário se chama Igor")` returns that fact.
  - **Only the user message reaches the model**: the captured prompt contains the user message and
    the system instruction, and no assistant answer or trace text. Pass a distinct marker string as
    the message and assert that it appears exactly once in the prompt.
  - **None**: `{"hasLearning":false,"fact":""}` resolves to `"none"`, with 0 memories.
  - **Duplicate**: the same fact twice; the second call resolves to `"duplicate"`, with 1 memory.
  - **Secret**: `{"hasLearning":true,"fact":"A senha do usuário é Hunter2"}` resolves to `"secret"`,
    with 0 memories (SC-002).
- [X] T005 [P] [US1] Extend `src/services/chat.test.ts` with a deferred fake reflector
  `{ schedule(userId, message) { scheduled.push({ userId, message }); /* starts a promise resolved later */ }, reflect, drain }`.
  - **Scheduling**: with `userId: "igor"` and `memories` configured, after
    `run({ message: "me chame de Igor", userId: "igor", ... })` resolves, `scheduled` equals
    `[{ userId: "igor", message: "me chame de Igor" }]`. The message is the **raw** message, not the
    composed prompt.
  - **Asynchrony (SC-003)**: give the reflector a never-resolved promise until the test releases it.
    `run()` resolves anyway and its result equals the result without a reflector. Release the
    promise in `finally`.

### Implementation for User Story 1

- [X] T006 [US1] Create `src/memory/secret-guard.ts`. Export `looksLikeSecret(text: string): boolean`
  using these patterns (research R4):
  - **keywords** (case-insensitive, word-bounded): `senha`, `password`, `passwd`, `token`,
    `api[_ -]?key`, `chave de api`, `secret`, `segredo`, `credencial`, `credential`, `bearer`,
    `private key`, `chave privada`;
  - **credential shapes**:
    - `-----BEGIN [A-Z ]*PRIVATE KEY-----`;
    - `AKIA[0-9A-Z]{16}`;
    - `gh[pousr]_[A-Za-z0-9]{30,}`;
    - `sk-[A-Za-z0-9_-]{20,}`;
    - `xox[abpr]-[A-Za-z0-9-]{10,}`;
    - `eyJ[\w-]+\.[\w-]+\.[\w-]+`;
    - any `[A-Za-z0-9+/=_-]{32,}` token that contains at least one digit and one letter.

  The function must be pure, with no I/O.
- [X] T007 [US1] Create `src/memory/learning-reflector.ts`.
  - **Exports**: `learningSchema = z.object({ hasLearning: z.boolean(), fact: z.string() })`,
    `type LearningOutcome = "stored" | "duplicate" | "none" | "secret" | "invalid"`, and
    `interface LearningReflector { reflect, schedule, drain }`.
  - **Constructor**: `createLearningReflector({ memories, modelFactory = createModel })`.
  - **`reflect(userId, message)`**: calls
    `invokeStructuredOutput(model, learningSchema, [system, { role: "user", content: message }], "Learning reflector")`.
    The model is created lazily on the first reflect, once per reflector.
    1. Re-validate the output with `learningSchema.parse`; on failure return `"invalid"`.
    2. If `!hasLearning`, return `"none"`.
    3. Validate the fact with `factSchema.safeParse(fact)`; on failure return `"invalid"`.
    4. If `looksLikeSecret(fact)`, return `"secret"`.
    5. Call `memories.remember(userId, fact)` and return `created ? "stored" : "duplicate"`.
  - **System prompt**: Portuguese, following research R3.
    - Learn only one durable fact or preference **about the user** (identity, responsibility or team,
      stable answer preferences).
    - Never learn one-off requests, questions, commands or operational data.
    - Never learn requests to forget.
    - Never learn secrets.
    - Write `fact` in the third person ("O usuário …"); with several facts, keep the most durable.
    - Include 4 short examples.
  - **`schedule(userId, message)`**: starts `reflect` inside `Promise.resolve().then(...)` so even a
    synchronous throw is caught. It adds the promise to a `Set`, removes it in `finally`, and
    `.catch`es with `console.error("Learning reflection failed.", error)`. It returns `void` and
    never throws. Never log the fact text.
  - **`drain(timeoutMs = 2000)`**: `await Promise.race([Promise.allSettled([...pending]), delay(timeoutMs)])`.
- [X] T008 [US1] Update `src/services/chat.ts`:
  - add `reflector?: LearningReflector` to `ChatServiceDependencies`;
  - **after** `conversations.append(...)` succeeds, and only when `request.userId !== undefined && memories && reflector`,
    call `reflector.schedule(request.userId, request.message)`;
  - do not await it, and change nothing about the returned result.
- [X] T009 [US1] Update `src/index.ts`:
  - create `const reflector = createLearningReflector({ memories })`, which uses the default
    `createModel`, and pass it to `createChatService`;
  - in the shutdown path, call `await reflector.drain(2000)` **before** `closeStores()`, keeping the
    existing error handling.

**Checkpoint**: T003–T005 pass. A durable fact is learned in the background, and the response is not
delayed.

---

## Phase 4: User Story 2 - Learning never hurts the conversation (Priority: P2)

**Goal**: Reflection failures are logged and swallowed. There is no reflection without `userId`, or
after a failed or aborted turn.

**Independent Test**: Use a throwing or invalid reflection model and a failing strategy or aborted
signal, and verify that the response is unchanged and nothing is scheduled where it shouldn't be.

### Tests for User Story 2 ⚠️ (write first, confirm they fail)

- [X] T010 [US2] Extend `src/memory/learning-reflector.test.ts`.
  - **Invalid output**: with model output `"not json"` (both structured attempts fail),
    `reflect` **rejects**, and through `schedule` the rejection is swallowed with `console.error`
    called once.
  - **Empty fact**: `{"hasLearning":true,"fact":"   "}` resolves to `"invalid"`.
  - **Throwing embedder**: with an embedder that throws on `remember`, `schedule` does not throw, and
    `await reflector.drain()` resolves with one error logged. Stub `console.error` and restore it in
    `finally`.
  - **Drain**: `drain()` waits for a pending reflection, and with a never-resolving model call
    `drain(50)` returns after about 50 ms.
- [X] T011 [US2] Extend `src/services/chat.test.ts`.
  - **No scheduling**, with a recording fake reflector:
    - no `userId`;
    - `userId` without `memories`;
    - the strategy throws (`run` rejects);
    - the turn is aborted (the signal is aborted before the strategy resolves; `run` rejects with
      `AbortError`).
  - **A reflector whose `schedule` throws synchronously**: the result of `run` is identical to the
    no-reflector result (SC-004).

### Implementation for User Story 2

- [X] T012 [US2] In `src/services/chat.ts`, wrap the `reflector.schedule(...)` call in
  `try { … } catch (error) { console.error("Learning reflection could not be scheduled.", error); }`,
  as defense in depth against a misbehaving reflector. Confirm that the call sits after
  `options.signal?.throwIfAborted()` and after the successful `append`, so failed or aborted turns
  never schedule (FR-008).
- [X] T013 [US2] In `src/memory/learning-reflector.ts`, make sure `schedule` catches both
  synchronous throws (wrapped in `Promise.resolve().then`) and asynchronous rejections, and that
  `drain` never rejects (it uses `allSettled`).

**Checkpoint**: T010–T011 pass. Failures never surface to the chat turn (SC-004).

---

## Phase 5: User Story 3 - Forgetting a preference by asking (Priority: P3)

**Goal**: `forget_preference` is the only memory tool. It removes the bound user's single most
similar memory when the score is at least 0.6. `remember_fact` and `forget_fact` are removed, and the
memory block lists facts without ids and points to `forget_preference`.

**Independent Test**: With `createTableEmbedder`, at exact similarities, check that 0.65 removes the
memory and 0.55 doesn't. Then confirm the tool list and the memory block text.

### Tests for User Story 3 ⚠️ (write first, confirm they fail)

- [X] T014 [P] [US3] Extend `src/memory/memory-store.test.ts` with tests for `forgetMostSimilar`,
  using the per-fact orthogonal-axis `tableFor` helper already in that file.
  - **Removes**: a memory at **0.65** to the description is removed, and the method returns it.
  - **Keeps**: at **0.55**, it returns `null` and nothing is removed.
  - **Top-1**: two memories at 0.70 and 0.62 remove **only** the 0.70 one.
  - **Isolation**: user B's 0.95 memory is never removed by user A's call.
  - **Constant**: `FORGET_MIN_SCORE === 0.6`.
- [X] T015 [P] [US3] Rewrite `src/memory/memory-tools.test.ts` for the new tool set.
  - **Tool list**: `createMemoryTools(store, "a")` returns exactly one tool, named
    `forget_preference`.
  - **Schema**: the JSON Schema properties are `["preference"]`, with no `userId`.
  - **Removal**: with a fake embedder and an exact text match it returns
    `{"removed":true,"fact":…,"memoryId":…}`, and only for user "a"; user "b"'s memory with the same
    text stays.
  - **Nothing similar**: an unrelated description returns `{"removed":false}`.
  - **Embedder failure**: when the embedder throws, the tool **resolves** to JSON with `error`.
  - **Description**: contains `esquecer`, `Memórias do usuário`, `texto` and `efeito colateral`.
- [X] T016 [P] [US3] Update `src/agents/memory-context.test.ts`. The expected block becomes
  `"Memórias do usuário (fatos duradouros; para esquecer use forget_preference com o texto do fato):\n- F1\n- F2\n\nX"`,
  with lines **without** ids.
- [X] T017 [P] [US3] Update `src/services/chat.test.ts`.
  - The extra tools for a request with `userId` deep-equal `["forget_preference"]`.
  - Neither `remember_fact` nor `forget_fact` is present.
  - Rewrite the 010 test that invoked `remember_fact` so it uses `forget_preference` on a
    pre-remembered fact instead.

### Implementation for User Story 3

- [X] T018 [US3] In `src/memory/memory-store.ts`:
  - export `FORGET_MIN_SCORE = 0.6`, documented as inclusive;
  - add `forgetMostSimilar(userId: string, description: string): Promise<MemoryRecord | null>` to
    `MemoryStore` and `SqliteMemoryStore`. It parses `userId` and the `factSchema` description,
    embeds the description, scores the user's rows, takes the single best, and if
    `score >= FORGET_MIN_SCORE` runs `deleteOwned.run(id, userId)` and returns the record; otherwise
    it returns `null`.
- [X] T019 [US3] Rewrite `src/memory/memory-tools.ts`. `createMemoryTools(store, userId)` returns
  `[forgetPreference]` only, and the `remember_fact` and `forget_fact` tools and their schemas are
  removed.

  `forget_preference`:
  - **schema**: `z.object({ preference: factSchema.describe("Texto do fato a esquecer, copiado como aparece no bloco 'Memórias do usuário'.") })`;
  - **result**: `JSON.stringify({ removed: true, fact, memoryId })` or `JSON.stringify({ removed: false })`;
  - **errors**: `{ error }`.

  The Portuguese description covers:
  - purpose: esquecer um fato ou preferência do usuário;
  - use only when the user asks to forget or correct;
  - pass the fact text copied from "Memórias do usuário";
  - it removes at most the single closest memory, and only when it is clearly the same fact;
  - efeito colateral: remove memória.
- [X] T020 [US3] Update `src/agents/memory-context.ts`:
  - set `MEMORY_HEADER` to
    `"Memórias do usuário (fatos duradouros; para esquecer use forget_preference com o texto do fato):"`;
  - render each line as `` `- ${memory.fact}` ``, without the id.
- [X] T021 [US3] Search `src/` for `remember_fact`, `forget_fact` and `forgetFactInputSchema` and
  remove every remaining reference, so the only matches left are this feature's spec documents.

**Checkpoint**: T014–T017 pass. `forget_preference` is the only memory tool, and it removes only at a
score of at least 0.6, top-1, for the bound user.

---

## Phase 6: Polish & Cross-Cutting Concerns

- [X] T022 Run `node --import tsx --test "src/**/*.test.ts"` and `npm run typecheck`.
  - Expect the T001 baseline, adjusted for the removed and rewritten 010 tool tests, plus all new
    tests to pass, with the real-model test still running and the typecheck clean.
  - `md5sum data/opspilot.db` must be unchanged.
  - The diffs for `src/mcp`, `src/arena.ts`, `src/bench.ts` and the three strategies must be empty.
- [X] T023 [P] Update `.github/copilot-instructions.md`, in its memory bullet:
  - facts are learned automatically by a background reflector after each turn with `userId`, and
    secrets are never stored;
  - `forget_preference` (by fact text, at a score of at least 0.6) is the only memory tool.
- [X] T024 Optional manual check from quickstart §2, using the real chat model and a scratch
  `OPSPILOT_DB`:
  1. a preference stated alongside a request is learned in the background, with no remember tool in
     the trace;
  2. a new conversation recalls it;
  3. a secret is not learned;
  4. `forget_preference` removes it.

  Record the results in `specs/011-learning-reflector/quickstart.md`.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (T001)**, then **Foundational (T002)**: T002 is needed by T007.
- **US1 (T003–T009)**: the MVP.
  - T006 must exist before T007 (the reflector uses the guard).
  - T007 must exist before T008 and T009.
- **US2 (T010–T013)**: depends on T007 and T008, because it hardens the same files.
- **US3 (T014–T021)**: independent of US1 and US2, except for the shared files (`chat.test.ts`).
  - T018 must exist before T019.
  - T020 and T021 can follow T019.
- **Polish**: T022 runs last; T023 can run in parallel with T024.

### Within Each User Story

- Tests are written first and must fail before implementation.
- These tasks share a file and run in order:
  - `chat.test.ts`: T005 → T011 → T017;
  - `chat.ts`: T008 → T012;
  - `learning-reflector.test.ts`: T004 → T010;
  - `learning-reflector.ts`: T007 → T013;
  - `memory-store.ts`: T018;
  - `memory-tools.ts`: T019.

### Parallel Opportunities

- T003, T004 and T005, which are three different test files.
- T014, T015 and T016, which are three different test files. T017 shares `chat.test.ts` with the US1
  and US2 tasks.
- US3's store and tools work (T018–T021) can run alongside US1 and US2's reflector work, because the
  files differ, except for `chat.test.ts`.

---

## Parallel Example: User Story 1

```text
Task: "Secret guard positive/negative cases in src/memory/secret-guard.test.ts"       (T003)
Task: "Reflector outcomes + prompt capture in src/memory/learning-reflector.test.ts"  (T004)
Task: "Chat schedules after success and does not wait in src/services/chat.test.ts"   (T005)
```

## Parallel Example: User Story 3

```text
Task: "forgetMostSimilar threshold/top-1/isolation in src/memory/memory-store.test.ts" (T014)
Task: "forget_preference tool tests in src/memory/memory-tools.test.ts"                (T015)
Task: "Memory block header/lines in src/agents/memory-context.test.ts"                 (T016)
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. T001, then T002.
2. Phase 3 (T003–T009): durable facts are learned in the background after each turn with `userId`,
   secrets are blocked, and the response is not delayed.
3. **Stop and validate**.

### Incremental Delivery

1. US1: background learning (MVP).
2. US2: failure isolation and the no-reflection cases.
3. US3: `forget_preference` replaces 010's tools, and the memory block changes.
4. Polish: full validation, documentation and the manual run.

## Notes

- Never log a learned fact's text. Log only errors.
- Never await `schedule` in the chat path. The response must not depend on the reflection.
- Use the named constants (`FORGET_MIN_SCORE`, `DEDUP_THRESHOLD`); never repeat the literals.
- Only the **user message** goes to the reflector: no assistant answer, no trace, no history.
- Commit after each phase checkpoint.
