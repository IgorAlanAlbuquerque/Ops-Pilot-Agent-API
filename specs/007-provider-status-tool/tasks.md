# Tasks: External Provider Status Tool

**Input**: Design documents from `/specs/007-provider-status-tool/`

**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md),
[data-model.md](./data-model.md), [contracts/provider-status-tool.md](./contracts/provider-status-tool.md),
[quickstart.md](./quickstart.md)

**Tests**: Required by the request (fake fetch covering success, timeout and invalid response), by spec
FR-011/FR-013, and by constitution Principle III. Every test uses a fake `fetch` built from `Response`
objects. **No test may perform a real network request.**

**Organization**: Tasks are grouped by user story so each story can be implemented and verified
independently.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: US1, US2 or US3 from spec.md
- Every task names its exact file path

---

## Phase 1: Setup

**Purpose**: Record a green baseline and create the new module files.

- [X] T001 Run `node --import tsx --test "src/**/*.test.ts"` and `npm run typecheck` from the repository
  root and record the baseline (expected: 68 passing tests, clean typecheck) before touching
  `src/agents/tools.ts`.
- [X] T002 Create the empty modules `src/services/provider-status.ts` and
  `src/services/provider-status.test.ts` (ESM, `.ts` import extensions, same style as
  `src/services/incident-operations.ts`).

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Shared types, the provider table, and formatting used by every story.

**⚠️ CRITICAL**: No user story work starts until this phase is complete.

- [X] T003 [P] In `src/services/provider-status.ts`, export:
  - `providerSchema = z.enum(["github", "cloudflare"])` and `type Provider`;
  - `PROVIDER_STATUS_URLS` mapping exactly
    `github → "https://www.githubstatus.com/api/v2/status.json"` and
    `cloudflare → "https://www.cloudflarestatus.com/api/v2/status.json"`;
  - `type FetchLike = (url: string, init: { signal: AbortSignal; headers: Record<string, string> }) => Promise<Response>`;
  - `DEFAULT_TIMEOUT_MS = 5000` and `MAX_RESULT_LENGTH = 200`.
- [X] T004 [P] Add `"check_provider_status"` to the `OperationalToolName` union in `src/agents/types.ts`.
- [X] T005 In `src/services/provider-status.ts`, add:
  - `statusPageResponseSchema = z.object({ status: z.object({ indicator: z.string().trim().min(1), description: z.string().trim().min(1) }) })`.
    The indicator is a free non-empty string, not an enum ("unknown indicator values are passed
    through"), and unknown keys are ignored.
  - `formatResultLine(text)`, which collapses every whitespace run (`/\s+/g`, line breaks included)
    into one space, trims, and truncates so the result is at most `MAX_RESULT_LENGTH` (200)
    characters, ending with `…` when cut.

**Checkpoint**: Provider table, schema, and formatter ready; the typecheck passes.

---

## Phase 3: User Story 1 - Check whether an external provider is degraded (Priority: P1) 🎯 MVP

**Goal**: The agent can call `check_provider_status` and get
`<provider>: <indicator> — <description>` for GitHub (default) or Cloudflare.

**Independent Test**: With a fake fetch returning healthy and degraded Statuspage payloads, invoking
the tool for each provider returns the expected single line and calls only that provider's URL.

### Tests for User Story 1 ⚠️ (write first, confirm they fail)

- [X] T006 [P] [US1] In `src/services/provider-status.test.ts`, add a `fakeFetch` helper that records
  each call (`url`, presence of `init.signal`) and answers from a queue of
  `new Response(JSON.stringify(body), { status })`. Add tests:
  - `github` with `{ status: { indicator: "none", description: "All Systems Operational" } }` returns
    exactly `github: none — All Systems Operational`, makes one call to the GitHub URL, and passes an
    `AbortSignal`.
  - `cloudflare` with `{ indicator: "minor", description: "Partially Degraded Service" }` returns
    `cloudflare: minor — Partially Degraded Service` and calls only the Cloudflare URL.
  - The unknown indicator `"maintenance"` is passed through unchanged.
  - A description with `\n` line breaks and 500 characters yields one line (`!result.includes("\n")`)
    of at most 200 characters ending with `…`.
- [X] T007 [P] [US1] In `src/agents/tools.test.ts`, add tests using
  `createOpsTools(new InMemoryOpsStore(primarySeed), { fetch: fakeFetch })`:
  - `checkProviderStatus.invoke({})` calls the GitHub URL (default provider) and returns the success
    line.
  - `invoke({ provider: "cloudflare" })` calls the Cloudflare URL.
  - `checkProviderStatusInputSchema.safeParse({ provider: "aws" }).success === false`, with zero fetch
    calls.
  - After the calls, the store still has 0 incidents and 6 alerts (read-only, FR-009).

### Implementation for User Story 1

- [X] T008 [US1] In `src/services/provider-status.ts`, implement
  `createProviderStatusChecker({ fetch = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {})`,
  returning `{ check(provider: Provider): Promise<string> }`. The success path is:
  1. one request to `PROVIDER_STATUS_URLS[provider]` with
     `{ signal: AbortSignal.timeout(timeoutMs), headers: { Accept: "application/json" } }`;
  2. `await response.json()`;
  3. `statusPageResponseSchema.safeParse`;
  4. return `formatResultLine(\`${provider}: ${indicator} — ${description}\`)`.
- [X] T009 [US1] In `src/agents/tools.ts`:
  - export `checkProviderStatusInputSchema = z.object({ provider: providerSchema.describe("<Portuguese text naming github and cloudflare and stating the default github>").default("github") })`;
  - add `fetch?: FetchLike` to `OpsToolOptions`;
  - in `createOpsTools`, build one checker with `createProviderStatusChecker({ fetch: options.fetch })`;
  - define the `check_provider_status` tool with the same `beforeToolCall` guard as the other tools
    (returning `{"error":"Iteration limit reached; operation not executed."}`), which returns
    `checker.check(provider)`;
  - add it to the returned object as `checkProviderStatus`, so ReAct receives it via `Object.values`.
- [X] T010 [US1] Add a `case "check_provider_status"` to `invokeOpsTool` in `src/agents/tools.ts` that
  calls `tools.checkProviderStatus.invoke(checkProviderStatusInputSchema.parse(args))`.

**Checkpoint**: T006/T007 pass; the tool returns a one-line status for both providers through a fake
fetch.

---

## Phase 4: User Story 2 - Keep investigating when the status page itself fails (Priority: P2)

**Goal**: Timeouts, network errors, 5xx, 4xx and invalid bodies become one readable error line, with
exactly one retry for transient failures and no exception ever leaving the tool.

**Independent Test**: With fake fetches simulating each failure, the checker resolves (never rejects)
to `<provider>: status unavailable — <reason> (<n> attempt|attempts)` with the right number of calls.

### Tests for User Story 2 ⚠️ (write first, confirm they fail)

- [X] T011 [P] [US2] Add a timeout test in `src/services/provider-status.test.ts`: a fake fetch that never
  answers and rejects with `init.signal.reason` when `init.signal` aborts, with checker
  `timeoutMs: 20`. Expect:
  - exactly 2 calls;
  - the result `github: status unavailable — timeout after 20ms (2 attempts)`;
  - the test finishing in under 1 second.

  Also unit-test the reason label: `timeoutMs` ≥ 1000 renders as seconds (`5000 → "timeout after 5s"`)
  and < 1000 as milliseconds.
- [X] T012 [P] [US2] Add transient-failure tests in `src/services/provider-status.test.ts`:
  - network rejection (`new TypeError("fetch failed")`) and then 200 → the success line, 2 calls;
  - network rejection twice → `github: status unavailable — network failure: fetch failed (2 attempts)`;
  - 503 twice → `github: status unavailable — HTTP 503 (2 attempts)`;
  - 503 and then 200 → the success line, 2 calls.
- [X] T013 [P] [US2] Add permanent-failure tests in `src/services/provider-status.test.ts`, each making
  exactly 1 call:
  - 404 → `github: status unavailable — HTTP 404 (1 attempt)`;
  - 200 with body `<html>` → `github: status unavailable — invalid response (1 attempt)`;
  - 200 with `{}` → `invalid response (1 attempt)`;
  - 200 with `{ status: { indicator: "", description: "x" } }` → `invalid response (1 attempt)`.

  Also, a fetch that throws synchronously must make `check()` resolve to a `status unavailable` line
  (`assert.doesNotReject`).
- [X] T014 [P] [US2] In `src/agents/tools.test.ts`, check that with an always-rejecting fake fetch both
  `tools.checkProviderStatus.invoke({})` and
  `invokeOpsTool(tools, "check_provider_status", {})` resolve to a string containing
  `status unavailable` and do not reject.

### Implementation for User Story 2

- [X] T015 [US2] In `src/services/provider-status.ts`, refactor the request into an `attempt()`
  function returning the outcome union
  `{ kind: "ok"; line } | { kind: "timeout" } | { kind: "network"; message } | { kind: "http"; code } | { kind: "invalid" }`.
  - A rejection whose `error.name` is `"TimeoutError"` or `"AbortError"` is `timeout`; any other
    rejection is `network`, using `error.message`.
  - A non-2xx status is `http`; call `await response.body?.cancel()` before returning it.
  - A JSON parse failure or `safeParse` failure is `invalid`.

  Transient outcomes are `timeout`, `network` and `http` with code ≥ 500 (data-model "Attempt
  Outcome").
- [X] T016 [US2] In `src/services/provider-status.ts`, make `check()`:
  - run at most 2 attempts, retrying immediately and only after a transient outcome;
  - build the final failure line
    `formatResultLine(\`${provider}: status unavailable — ${reason} (${n} ${n === 1 ? "attempt" : "attempts"})\`)`,
    where the reasons are `timeout after <5s|20ms>`, `network failure: <message>`, `HTTP <code>` and
    `invalid response`;
  - wrap the whole body in `try/catch` so `check()` never rejects (FR-008).

**Checkpoint**: T011–T014 pass, together with all US1 tests.

---

## Phase 5: User Story 3 - Choose the tool at the right moment (Priority: P3)

**Goal**: Both strategies offer the tool with a description that says when to use it.

**Independent Test**: The tool description and field description contain the required triggers,
values and default. ReAct binds the tool, and Plan-and-Execute can execute it through a fake model.

### Tests for User Story 3 ⚠️ (write first, confirm they fail)

- [X] T017 [P] [US3] In `src/agents/tools.test.ts`:
  - assert that `tools.checkProviderStatus.description` contains the triggers (`problema externo`,
    `nosso ou do provedor`, `fora do ar`), `github`, `cloudflare`, `padrão` and `somente leitura`;
  - assert that the field description, read via
    `z.toJSONSchema(checkProviderStatusInputSchema).properties.provider.description`, contains
    `github`, `cloudflare` and `padrão`.
- [X] T018 [P] [US3] In `src/agents/strategies.test.ts`:
  - **ReAct**: capture the tool names passed to the fake model's `bindTools` override and assert they
    include `check_provider_status` alongside the five existing tools.
  - **Plan-and-Execute**: with a fake model returning a plan step and the executor output
    `{"tool":"check_provider_status","args":{"provider":"cloudflare"}}`, plus a fake fetch passed
    through the strategy dependencies, assert the trace has that `action` and an `observation` equal
    to `cloudflare: minor — Partially Degraded Service`.

### Implementation for User Story 3

- [X] T019 [US3] Write the `check_provider_status` description in `src/agents/tools.ts`, in Portuguese
  and in the six-rule format of the peer tools:
  - **Propósito**: consultar a status page pública de um provedor externo;
  - **Quando usar**: suspeita de problema externo, "é o nosso ou do provedor?", dependência fora do
    ar;
  - **Campo**: `provider` (`github` ou `cloudflare`);
  - **Padrão**: `github`;
  - **Resultado**: uma linha com indicador e descrição, ou uma linha de erro legível;
  - **Efeitos**: operação somente leitura.
- [X] T020 [US3] Register the tool in `src/agents/plan-and-execute.ts`:
  - add `"check_provider_status"` to the `executorSchema` `tool` enum and to the `ExecutorOutput.tool`
    union;
  - add it to the planner system prompt's list of allowed tools;
  - add `{ name: "check_provider_status", arguments: { provider: "github|cloudflare" } }` to the
    executor's tool and argument hints.
- [X] T021 [US3] Thread the fetch dependency through the strategies:
  - add `fetch?: FetchLike` to `ReactStrategyDependencies` in `src/agents/react.ts` and to
    `PlanAndExecuteDependencies` in `src/agents/plan-and-execute.ts`;
  - pass it to `createOpsTools(dependencies.store, { …, fetch: dependencies.fetch })`.

  Production composition in `src/agents/index.ts` stays unchanged and uses `globalThis.fetch`.

**Checkpoint**: T017/T018 pass; both strategies expose and execute the tool.

---

## Phase 6: Polish & Cross-Cutting Concerns

**Purpose**: Keep the benchmark offline (FR-013), then validate everything.

- [X] T022 In `src/bench.ts`, export
  `offlineFetch: FetchLike = async () => { throw new Error("network disabled in benchmark"); }` and pass
  `fetch: offlineFetch` to both strategies in `defaultStrategyFactory`.
- [X] T023 [P] In `src/bench.test.ts`, assert that
  `createProviderStatusChecker({ fetch: offlineFetch }).check("github")` resolves to
  `github: status unavailable — network failure: network disabled in benchmark (2 attempts)`.
- [X] T024 Run `node --import tsx --test "src/**/*.test.ts"` and `npm run typecheck`. Expect the
  baseline from T001 plus the new tests to pass and the typecheck to be clean. Then run
  `grep -rn "githubstatus\|cloudflarestatus" src --include=*.test.ts` and confirm the URLs appear only
  as expected-value assertions and never reach a real fetch.
- [X] T025 [P] Update `specs/007-provider-status-tool/quickstart.md` with the verified commands and the
  observed test counts.
- [X] T026 Optional live smoke check (quickstart §3): outside the test suite, call
  `createProviderStatusChecker().check("github")` and `.check("cloudflare")` once each against the real
  status pages. Confirm each returns one line of at most 200 characters.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: none.
- **Foundational (Phase 2)**: needs Setup; blocks every user story.
- **US1 (Phase 3)**: needs Foundational; this is the MVP.
- **US2 (Phase 4)**: needs US1 T008, because it refactors the same checker in
  `src/services/provider-status.ts`.
- **US3 (Phase 5)**: needs US1 T009/T010, because it describes and registers the tool created there.
  It is independent of US2.
- **Polish (Phase 6)**: T022 needs T021. T024 runs last.

### Within Each User Story

- Tests are written first and must fail before implementation.
- Service before tool, and tool before strategy registration.
- Tasks that touch the same file run in order: T008 → T015 → T016 in `provider-status.ts`;
  T009 → T010 → T019 in `tools.ts`; T020 → T021 in `plan-and-execute.ts`.

### Parallel Opportunities

- T003 and T004 (different files).
- T006 and T007; T011, T012 and T013 are all in `provider-status.test.ts`, so author them together or
  run them in order. T014 is in a different file and can run in parallel.
- T017 and T018 (different test files).
- After US1, US2 (service) and US3 (tool and strategies) touch different files except `tools.ts`
  (T019 only), so they can largely proceed in parallel.
- T023 and T025 after T022.

---

## Parallel Example: User Story 1

```text
Task: "Service success tests with fakeFetch in src/services/provider-status.test.ts"   (T006)
Task: "Tool default/provider/read-only tests in src/agents/tools.test.ts"               (T007)
```

## Parallel Example: User Story 2

```text
Task: "Timeout, transient and permanent failure tests in src/services/provider-status.test.ts" (T011–T013)
Task: "Tool never-rejects tests in src/agents/tools.test.ts"                                    (T014)
```

## Parallel Example: User Story 3

```text
Task: "Description and field-description tests in src/agents/tools.test.ts"     (T017)
Task: "ReAct bindTools and Plan-and-Execute execution tests in src/agents/strategies.test.ts" (T018)
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Phase 1 → Phase 2.
2. Phase 3 (T006–T010): the agent can already query GitHub and Cloudflare status through ReAct.
3. **Stop and validate**: run the tests, and optionally call the checker live once.

### Incremental Delivery

1. US1: status line for both providers (MVP).
2. US2: timeout, retry and errors-as-observation hardening.
3. US3: description quality and Plan-and-Execute registration.
4. Polish: offline benchmark and full validation.

## Notes

- `[P]` means a different file and no dependency on an incomplete task.
- Keep every result line at most 200 characters and free of line breaks.
- Never let `check()` or the tool reject on provider failure.
- No new dependencies; no `.env` reads; no real network in tests or benchmarks.
- Commit after each phase checkpoint.
