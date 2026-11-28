# Research: OpsPilot MCP Server

**Feature**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md) | **Date**: 2026-11-28

All findings below were checked against `@modelcontextprotocol/sdk@1.32.2`. To read its type
definitions and build output, the package was installed in an isolated scratch folder with
`--ignore-scripts`, outside the project.

## R1. SDK version and Zod compatibility

- **Decision**: Add `@modelcontextprotocol/sdk` pinned to `^1.32.2`. Use `McpServer` (`server/mcp.js`),
  `StdioServerTransport` (`server/stdio.js`), and, in tests only, `Client`, `StdioClientTransport` and
  `InMemoryTransport`.
- **Rationale**: Version 1.32.2 declares `zod: "^3.25 || ^4.0"` as a peer dependency and
  `node >= 18`, so it works with the project's Zod 4 and Node 22/24. The other dependencies use
  `latest`; a caret range was chosen here because the SDK API has moved across minor versions (for
  example `tool()` was deprecated in favour of `registerTool()`).
- **Alternatives considered**: Writing a stdio JSON-RPC loop by hand was rejected. It would
  re-implement the protocol handshake, capability negotiation and error shapes.

## R2. Single source of truth for schemas and descriptions

- **Decision**: Register each MCP tool with the **same Zod object** already exported from
  `src/agents/tools.ts` (`listAlertsInputSchema`, `openIncidentInputSchema`,
  `resolveIncidentInputSchema`). Each description is the `description` of the matching LangChain tool
  created by `createOpsTools`.
- **Rationale**: In 1.32, `registerTool(name, { description, inputSchema }, cb)` accepts a full Zod
  schema (`AnySchema`), not only a raw shape. `tools/list` generates the JSON Schema from it with
  `pipeStrategy: "input"`, so defaults (`status` → `firing`), enums and `.describe()` texts are kept.
  Changing a schema or description in `tools.ts` changes both the agent and MCP (FR-003).
- **Alternatives considered**: Duplicating `z.object({...}).shape` or copying description strings was
  rejected. Both create a second source that can drift.

## R3. Shared OpsStore and shared business rules (FR-005, FR-012, SC-007)

- **Decision**: Expose a factory, `createOpsMcpServer(store: OpsStore)`. It calls
  `createOpsTools(store)` once, and each MCP handler returns the string produced by the matching tool's
  `invoke(args)`: `listAlerts`, `openIncident` or `resolveIncident`. The entrypoint builds **one**
  `SqliteOpsStore` and passes it in.
- **Rationale**:
  - The three handlers close over one store instance (SC-007).
  - They go through the same `createIncidentOperations` path as the agent, so defaults, title
    trimming, unknown service or incident errors and idempotent resolution are not re-implemented
    (FR-004, FR-012).
  - Results are the same JSON text the agent sees.
  - The factory makes the server testable with an `InMemoryOpsStore`.
- **Alternatives considered**:
  - Calling `createIncidentOperations` directly would also reuse the rules, but would duplicate the
    JSON formatting the tool layer already does.
  - Building a new store per call breaks "one instance" and reopens the database on every request.

## R4. Error semantics

- **Decision**: Rely on the SDK's `CallToolRequest` handler. It turns all of these into a normal
  result `{ content: [{ type: "text", text: <message> }], isError: true }`:
  - unknown tool: `Tool <name> not found`;
  - input validation failure: `Input validation error: …`;
  - any exception thrown by our handler, such as `Unknown service: …` or `Unknown incident: …`.

  The server process keeps running.
- **Rationale**: Verified in `dist/esm/server/mcp.js`. Every path inside the tool-call handler is
  caught and returned through `createToolError`, and only `UrlElicitationRequired` is rethrown. This
  satisfies FR-006 without extra code.
- **Spec alignment**: the spec edge case said "protocol-level unknown tool error". With SDK 1.32 the
  client receives an `isError` result instead, so the spec edge case was updated to say so.

## R5. Keeping stdout clean (FR-007)

- **Decision**:
  1. The server code never calls `console.log`, `console.info` or `process.stdout.write`.
     Diagnostics go through a small `logToStderr()` helper that writes `[opspilot-mcp] …` to
     `process.stderr`.
  2. As a defense in depth, the entrypoint redirects `console.log`, `console.info` and
     `console.debug` to stderr before it connects the transport, so a stray log from a dependency
     cannot corrupt the channel.
  3. `src/mcp/server.ts` imports only `models/`, `store/`, `services/seed-data.ts` and
     `agents/tools.ts`. It must **not** import `src/index.ts`, `src/seed.ts`, `src/arena.ts` or
     `src/bench.ts`, which all write to stdout.
- **Rationale**: The stdio transport uses stdout as the JSON-RPC channel (one message per line), and
  any other byte breaks clients. On Node 24.15, `node:sqlite` prints no experimental warning, and
  Node writes such warnings to stderr anyway.
- **Alternatives considered**: An ESLint `no-console` rule was considered. The project has no linter
  configured, so a test that checks stdout is the enforcement (R8).

## R6. npm script and environment loading (FR-009)

- **Decision**: Add
  `"mcp": "node --env-file-if-exists=.env --import tsx src/mcp/server.ts"`. MCP clients are
  configured with `npm run --silent mcp` or with the `node …` command directly, never with plain
  `npm run mcp`.
- **Rationale**:
  - The request allowed changing the script to load environment variables first. Using the same form
    as `dev`, `arena` and `bench` makes `OPSPILOT_DB` from an optional `.env` apply to both the API
    and the MCP server, which is needed for shared state (FR-005).
  - The server never reads `.env` itself; Node loads it, as for the other entrypoints.
  - Verified locally (npm 11.12.1): `npm run <script>` prints the `> ops-pilot@1.0.0 <script>` banner
    on **stdout**, which would corrupt the protocol. `npm run --silent` prints nothing.
- **Alternatives considered**: `"mcp": "tsx src/mcp/server.ts"`, exactly as written in the request,
  works but ignores `.env`, so the server could point at a different database than the API.

## R7. Startup, seed and shutdown (FR-008)

- **Decision**:
  - **Startup**: `new SqliteOpsStore()` (it reads `OPSPILOT_DB`, defaults to `data/opspilot.db`, and
    accepts `:memory:`), then `await store.seed(primarySeed)`, then
    `server.connect(new StdioServerTransport())`, then the stderr notice
    `[opspilot-mcp] ready (3 tools)`.
  - **Shutdown**: on stdin `end`/`close`, `SIGINT` or `SIGTERM`, run `server.close()` and
    `store.close()` once, then exit 0.
  - **Startup failure**: write the reason to stderr and set `process.exitCode = 1`.
- **Rationale**: This mirrors `src/index.ts` so both entry points see the same seeded state. The seed
  is an idempotent upsert, and incidents are not reseeded, so opened incidents survive restarts.
- **Note**: Running the chat API and the MCP server against the same SQLite file at the same time
  relies on SQLite's file locking. This fits the local, low-volume use (spec Assumptions).

## R8. Test strategy (FR-010, SC-002, SC-003, SC-005, SC-007)

- **Decision**: A new file, `src/mcp/server.test.ts`, with three groups:
  1. **Subprocess over stdio (FR-010)**: `StdioClientTransport` with
     `command: process.execPath`, `args: ["--import", "tsx", "src/mcp/server.ts"]`, and
     `env: { ...getDefaultEnvironment(), OPSPILOT_DB: ":memory:" }`. The SDK only passes an
     allow-list of environment variables to the child, so `OPSPILOT_DB` is set explicitly, and the
     developer database is never touched. It asserts:
     - the server name is `opspilot`;
     - `listTools()` returns exactly the 3 names;
     - each `inputSchema` has the same properties, enums, defaults and descriptions as the Zod
       schema, and each `description` equals the agent tool's description;
     - stderr contains the ready notice.
  2. **Raw stdout check (SC-003)**: spawn the same command with `child_process`, write
     `initialize`, `notifications/initialized`, `tools/list`, a successful `tools/call` and a failing
     `tools/call` as JSON lines, then close stdin. Every stdout line must parse as JSON with
     `jsonrpc: "2.0"`. Also assert that the process exits with code 0 after stdin closes (FR-008).
  3. **In-process with `InMemoryTransport` (SC-005, SC-007)**: `createOpsMcpServer(store)` over an
     `InMemoryOpsStore(primarySeed)` and a linked `Client`. Run `open_incident` (medium), then
     `resolve_incident` with the returned id, and check that `store.listIncidents("resolved")` sees
     it, which proves one shared instance. Invalid severity, unknown service and unknown tool must
     each give `isError: true` with no state change, and the next call must still succeed.
- **Rationale**: Group 1 is the exact test the request asked for ("sobe o server e valida o list de
  tools"). Groups 2 and 3 cover the critical stdout rule and the single-store clarification. No test
  uses the network or `data/opspilot.db`.
