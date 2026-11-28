# Tasks: OpsPilot MCP Server

**Input**: Design documents from `/specs/008-mcp-server/`

**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md),
[data-model.md](./data-model.md), [contracts/mcp-server.md](./contracts/mcp-server.md),
[quickstart.md](./quickstart.md)

**Tests**: These are required by the request ("sobe o server e valida o list de tools"), by spec FR-010
and SC-002/003/005/007, and by constitution Principle III. Every test uses `OPSPILOT_DB=:memory:` or an
`InMemoryOpsStore`. **No test may touch `data/opspilot.db` or the network.**

**Organization**: Tasks are grouped by user story so each story can be implemented and verified on its
own.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: US1, US2 or US3 from spec.md
- Every task names its exact file path

---

## Phase 1: Setup

**Purpose**: Record the baseline, then add the dependency and the npm script.

- [X] T001 Record the baseline before any change: from the repository root, run
  `node --import tsx --test "src/**/*.test.ts"` and `npm run typecheck`. Expected: 89 tests pass and
  typecheck is clean.
- [X] T002 Install the SDK with `npm install @modelcontextprotocol/sdk@^1.32.2`. Then confirm:
  - `package.json` lists `"@modelcontextprotocol/sdk": "^1.32.2"` under `dependencies`;
  - `package-lock.json` resolves a 1.x version ≥ 1.32.2;
  - `npm ls zod` shows a single Zod 4 (the SDK peer range is `zod ^3.25 || ^4.0`);
  - no other entry in `dependencies` changed.
- [X] T003 In `package.json` `scripts`, add
  `"mcp": "node --env-file-if-exists=.env --import tsx src/mcp/server.ts"`, using the same form as
  `dev`, `arena` and `bench` (research R6). Leave every other script unchanged.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Create the module surface that every story builds on.

**⚠️ CRITICAL**: No user story work starts until this phase is complete.

- [X] T004 Create `src/mcp/server.ts` with:
  - `export const MCP_SERVER_NAME = "opspilot"`;
  - `export const MCP_TOOL_NAMES = ["list_alerts", "open_incident", "resolve_incident"] as const`;
  - a `logToStderr(message: string)` helper that writes `[opspilot-mcp] ${message}\n` with
    `process.stderr.write`;
  - an exported `createOpsMcpServer(store: OpsStore): McpServer` stub.

  Allowed imports:
  - `@modelcontextprotocol/sdk/server/mcp.js`;
  - `@modelcontextprotocol/sdk/server/stdio.js`;
  - `../models/ops-store.ts` (type);
  - `../store/sqlite-ops-store.ts`;
  - `../services/seed-data.ts`;
  - `../agents/tools.ts`.

  It **must not** import `src/index.ts`, `src/seed.ts`, `src/arena.ts` or `src/bench.ts`, and it must
  not contain `console.log`, `console.info` or `process.stdout.write` (research R5).
- [X] T005 Create `src/mcp/server.test.ts` with shared helpers:
  - `serverCommand()`, which returns `{ command: process.execPath, args: ["--import", "tsx", "src/mcp/server.ts"], cwd: <repo root>, env: { ...getDefaultEnvironment(), OPSPILOT_DB: ":memory:" } }`, using `getDefaultEnvironment` from `@modelcontextprotocol/sdk/client/stdio.js`;
  - `agentTools()`, which returns `createOpsTools(new InMemoryOpsStore(primarySeed))`, the reference
    for descriptions;
  - a `textOf(result)` helper that returns `result.content[0].text`.

**Checkpoint**: The module and test scaffolding exist, and typecheck passes.

---

## Phase 3: User Story 1 - Discover OpsPilot operations from an MCP client (Priority: P1) 🎯 MVP

**Goal**: An MCP client starts the server over stdio, sees `opspilot`, and lists exactly the 3 tools,
with schemas and descriptions identical to the agent's.

**Independent Test**: Spawn the server as a subprocess with `StdioClientTransport`, connect a `Client`,
and call `listTools()`.

### Tests for User Story 1 ⚠️ (write first, confirm they fail)

- [X] T006 [US1] In `src/mcp/server.test.ts`, add the subprocess test. It uses `new Client(...)` with
  `new StdioClientTransport({ ...serverCommand(), stderr: "pipe" })` and asserts:
  - `client.getServerVersion()?.name === "opspilot"`;
  - the `listTools()` names deep-equal `["list_alerts", "open_incident", "resolve_incident"]`;
  - each tool's `description` equals `agentTools().listAlerts.description` /
    `.openIncident.description` / `.resolveIncident.description`;
  - for each tool, `inputSchema.properties` keys, `required`, every property's `enum`, `default` and
    `description` equal those in `z.toJSONSchema(<schema>, { io: "input" })` for
    `listAlertsInputSchema` / `openIncidentInputSchema` / `resolveIncidentInputSchema` (for
    `list_alerts`: `status` enum `["firing", "resolved", "all"]`, default `"firing"`; for
    `open_incident`: required `title`, `service`, `severity`, with severity enum
    `["low", "medium", "high", "critical"]`; for `resolve_incident`: required `id`, optional
    `summary`);
  - the captured stderr contains `[opspilot-mcp] ready (3 tools)`.

  Close the client in `finally`, and use a test timeout of 20 s.

### Implementation for User Story 1

- [X] T007 [US1] Implement `createOpsMcpServer(store)` in `src/mcp/server.ts`:
  - build `new McpServer({ name: MCP_SERVER_NAME, version: "1.0.0" })`;
  - call `const tools = createOpsTools(store)` **once**;
  - call `server.registerTool(name, { description: tools.<x>.description, inputSchema: <exported schema> }, handler)`
    for each of the 3 tools, with the mapping `list_alerts → listAlertsInputSchema / tools.listAlerts`,
    `open_incident → openIncidentInputSchema / tools.openIncident` and
    `resolve_incident → resolveIncidentInputSchema / tools.resolveIncident`;
  - make each handler return
    `{ content: [{ type: "text", text: String(await tools.<x>.invoke(args)) }] }`.

  Do not redefine any schema or description, and do not access the store directly (FR-003, FR-005,
  FR-012).
- [X] T008 [US1] Implement the entrypoint in `src/mcp/server.ts`. A `main()` function:
  1. creates **one** `new SqliteOpsStore()` (which honors `OPSPILOT_DB`);
  2. runs `await store.seed(primarySeed)`;
  3. runs `await createOpsMcpServer(store).connect(new StdioServerTransport())`;
  4. calls `logToStderr("ready (3 tools)")`.

  On a startup error it calls `logToStderr("startup failed: <message>")`, closes the store if it was
  opened, and sets `process.exitCode = 1`. Run `main()` only when the file is the entry module, using
  the same `isMainModule()` pattern as `src/bench.ts`, so tests can import `createOpsMcpServer` without
  starting stdio.

**Checkpoint**: T006 passes, and `listTools()` from a real subprocess returns the 3 shared definitions.

---

## Phase 4: User Story 2 - Operate alerts and incidents through MCP (Priority: P2)

**Goal**: Tool calls behave exactly like the agent tools, over one shared store instance. Failures
return `isError` and never stop the server.

**Independent Test**: Run in-process `createOpsMcpServer(store)` over `InMemoryOpsStore(primarySeed)`,
linked to a `Client` through `InMemoryTransport.createLinkedPair()`.

### Tests for User Story 2 ⚠️ (write first, confirm they fail)

- [X] T009 [US2] In `src/mcp/server.test.ts`, add the in-process happy-path test (SC-007):
  - `callTool("list_alerts", {})` returns 3 alerts, all `firing` (default `firing`), and
    `{ status: "all" }` returns 6;
  - `open_incident { title: "Falha no pagamento", service: "payments", severity: "medium" }` returns
    JSON with `status: "open"` and `severity: "medium"`;
  - `resolve_incident { id: <that id>, summary: "Provedor normalizado" }` returns `status: "resolved"`,
    a non-null `resolvedAt` and the summary;
  - `store.listIncidents("resolved")` on the **same** `InMemoryOpsStore` instance contains that id,
    which proves one shared store;
  - calling `resolve_incident` again returns the same resolved incident (idempotent).
- [X] T010 [US2] In `src/mcp/server.test.ts`, add the failure tests (SC-005). Each case must return
  `isError: true` with a readable `textOf(result)`, leave `store.listIncidents("all")` unchanged, and
  be followed by a `list_alerts {}` call that still succeeds:
  - `severity: "sev2"`: text matches `/Input validation error/`;
  - `title: "   "`: input validation error;
  - `service: "unknown"`: text matches `/Unknown service/`;
  - `resolve_incident { id: "missing" }`: text matches `/Unknown incident/`;
  - `callTool("list_incidents", {})`: text matches `/not found/`.

### Implementation for User Story 2

- [X] T011 [US2] Review the handlers in `src/mcp/server.ts`:
  - they must not catch errors from `tools.<x>.invoke`, so the SDK's `CallToolRequest` handler turns
    them into `isError` results (research R4);
  - they must pass the SDK-validated `args` (with Zod defaults applied, for example `status: "firing"`)
    unchanged to `invoke`.

  Fix any deviation until T009 and T010 pass.

**Checkpoint**: T009 and T010 pass. State changes made through MCP are visible on the shared store, and
invalid calls change nothing.

---

## Phase 5: User Story 3 - Keep the protocol channel clean (Priority: P3)

**Goal**: stdout carries only JSON-RPC, diagnostics go to stderr, and the process shuts down cleanly.

**Independent Test**: Spawn the raw process, drive a session over stdin, and check every stdout line,
the stderr notices and the exit code.

### Tests for User Story 3 ⚠️ (write first, confirm they fail)

- [X] T012 [US3] In `src/mcp/server.test.ts`, add the raw stdout test (SC-003, FR-008). Use
  `child_process.spawn(process.execPath, ["--import", "tsx", "src/mcp/server.ts"], { env: { ...process.env, OPSPILOT_DB: ":memory:" } })`.
  1. Write these newline-delimited messages:
     - `initialize` (`protocolVersion` from the SDK's `LATEST_PROTOCOL_VERSION`, empty capabilities,
       clientInfo `test`);
     - `notifications/initialized`;
     - `tools/list`;
     - `tools/call list_alerts {}`;
     - `tools/call open_incident` with `severity: "sev2"`.
  2. Wait for the responses to ids 1–4, then end stdin.
  3. Assert:
     - every non-empty stdout line passes `JSON.parse` and has `jsonrpc === "2.0"`;
     - there are 4 responses;
     - the failing call has `result.isError === true`;
     - stderr contains `ready (3 tools)`;
     - the process exits with code `0`.
- [X] T013 [US3] In `src/mcp/server.test.ts`, add the startup-failure test. Spawn the server with
  `OPSPILOT_DB` set to the path of an existing **directory** (for example the repository's `src`
  folder), so SQLite cannot open it. Assert that the process exits with a non-zero code, that stderr
  contains `startup failed`, and that stdout is empty.
- [X] T014 [US3] In `src/mcp/server.test.ts`, add the static guard test:
  - read the source of `src/mcp/server.ts` as text;
  - assert it contains no `console.log(`, `console.info(` or `process.stdout.write`;
  - assert it has no import of `../index.ts`, `../seed.ts`, `../arena.ts` or `../bench.ts`.

### Implementation for User Story 3

- [X] T015 [US3] In `main()` in `src/mcp/server.ts`, before `connect`, redirect
  `console.log`, `console.info` and `console.debug` to write to stderr (through `logToStderr` or
  `console.error`) as defense in depth (research R5).
- [X] T016 [US3] Add clean shutdown to `src/mcp/server.ts`: a one-time `shutdown()` runs
  `await server.close()`, then `store.close()`, then `logToStderr("closed")`. Trigger it on
  `process.stdin` `end`/`close` and on `SIGINT`/`SIGTERM`. Exit with code 0 after a normal shutdown
  (FR-008).

**Checkpoint**: T012–T014 pass. A full session leaves stdout 100% JSON-RPC.

---

## Phase 6: Polish & Cross-Cutting Concerns

- [X] T017 Run `node --import tsx --test "src/**/*.test.ts"` and `npm run typecheck`. Expected: the
  baseline from T001 plus the new MCP tests pass, the typecheck is clean, and
  `git status --short data/` shows no change to `data/opspilot.db`.
- [X] T018 Manual stdio smoke check (quickstart §2 and §4), with `OPSPILOT_DB=:memory:`:
  - pipe an `initialize` and `tools/list` into `npm run --silent mcp` and confirm stdout is JSON-RPC
    only;
  - confirm plain `npm run mcp` prints the npm banner on stdout (the documented reason to use
    `--silent`).

  Record the observed results in `specs/008-mcp-server/quickstart.md`.
- [X] T019 [P] Add the `npm run mcp` command, with the `--silent` note for MCP clients, to the
  `## Comandos` list in `.github/copilot-instructions.md`.
- [X] T020 [P] Follow-up recorded in plan.md Complexity Tracking: run `/speckit-constitution` to add
  `@modelcontextprotocol/sdk` to the stack and `npm run mcp` to the command list in
  `.specify/memory/constitution.md` (MINOR bump, 1.2.0 → 1.3.0).

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: T001 → T002 → T003 in order (T002 and T003 both edit `package.json`).
- **Foundational (Phase 2)**: depends on Setup; T004 and T005 are different files but T005 imports
  T004's exports, so T004 comes first.
- **US1 (Phase 3)**: depends on Foundational. This is the MVP.
- **US2 (Phase 4)**: depends on T007 (the handlers). It is independent of T008 (the stdio entrypoint),
  because it runs in-process.
- **US3 (Phase 5)**: T012 and T013 depend on T008 (the entrypoint). T014 can run as soon as T004
  exists.
- **Polish (Phase 6)**: after all stories. T019 and T020 are independent of each other.

### Within Each User Story

- Tests are written first and must fail before implementation.
- `src/mcp/server.ts` tasks are sequential: T004 → T007 → T008 → T011 → T015 → T016.
- `src/mcp/server.test.ts` tasks are sequential when they edit the same file: T005 → T006 → T009 →
  T010 → T012/T013/T014. They are marked [P] only relative to tasks in other files.

### Parallel Opportunities

- T012, T013 and T014 are independent test cases in the same file. Author them together in one
  edit.
- US2 tests (T009, T010) can be written while T008 (the entrypoint) is in progress, since they do not
  need stdio.
- T019 and T020 touch different files from each other and from `src/`.

---

## Parallel Example: User Story 1

```text
Task: "Subprocess tools/list test in src/mcp/server.test.ts"            (T006)
Task: "createOpsMcpServer registration in src/mcp/server.ts"            (T007, after T006 is written)
```

## Parallel Example: User Story 2

```text
Task: "In-process happy path over one shared store in src/mcp/server.test.ts"   (T009)
Task: "Entrypoint main() with SqliteOpsStore + stdio in src/mcp/server.ts"      (T008, other file)
```

## Parallel Example: User Story 3

```text
Task: "Raw stdout JSON-RPC check"     (T012)
Task: "Startup failure to stderr"     (T013)
Task: "Static no-console/import guard" (T014)
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Phase 1, then Phase 2.
2. Phase 3 (T006–T008): the server starts over stdio and lists the 3 shared tools, which is the
   requested test.
3. **Stop and validate**: run the subprocess test, and optionally connect the MCP Inspector.

### Incremental Delivery

1. US1: discovery over stdio (MVP).
2. US2: verified operations and error semantics over one shared store.
3. US3: stdout purity, startup failure and shutdown guarantees.
4. Polish: full validation, documentation and the constitution follow-up.

## Notes

- Never add `console.log` or `process.stdout.write` to `src/mcp/server.ts`. Use `logToStderr`.
- Do not duplicate schemas, descriptions or store access. Import them from `src/agents/tools.ts`.
- MCP clients must launch with `npm run --silent mcp` or the `node …` command, never plain
  `npm run mcp`.
- Commit after each phase checkpoint.
