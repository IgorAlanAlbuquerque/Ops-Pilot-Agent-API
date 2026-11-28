# Feature Specification: OpsPilot MCP Server

**Feature Branch**: `008-mcp-server`

**Created**: 2026-11-28

**Status**: Draft

**Input**: User description: "MCP server do OpsPilot: `src/mcp/server.ts` com `@modelcontextprotocol/sdk`, transport stdio, expondo `list_alerts`, `open_incident` e `resolve_incident`, reutilizando o mesmo OpsStore e os mesmos schemas zod das tools existentes (uma única fonte de verdade). Nome do server: `opspilot`. Script npm: `mcp = \"tsx src/mcp/server.ts\"` (se precisar de env, alterar o script e carregar elas antes). REGRA CRÍTICA: nenhum console.log no server — no stdio o stdout é o canal do protocolo; diagnóstico vai para o stderr. Teste: sobe o server e valida a lista de tools."

## Clarifications

### Session 2026-11-28

- Q: Must the three MCP tools reuse the existing operational store instead of having their own data
  access? → A: Yes. `list_alerts`, `open_incident` and `resolve_incident` reuse the same `OpsStore`:
  the existing contract and implementation, one instance per server process, shared by the three
  tools. There is no separate data-access code.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Discover OpsPilot operations from an MCP client (Priority: P1)

As an engineer using an MCP-capable assistant (for example a coding agent or desktop assistant), I want
to connect it to OpsPilot and see the operational tools it offers, so the assistant can work with our
alerts and incidents without going through the OpsPilot chat API.

**Why this priority**: Connecting and discovering the tools is the entry point. Without a working
handshake and an accurate tool list, nothing else in the feature is usable.

**Independent Test**: Start the server as a child process, connect an MCP client over standard
input/output, complete the handshake, and list the tools. Exactly `list_alerts`, `open_incident` and
`resolve_incident` are returned, each with an input schema and description identical to the existing
operational tools.

**Acceptance Scenarios**:

1. **Given** the server is started by an MCP client, **When** the handshake completes, **Then** the
   server identifies itself as `opspilot`.
2. **Given** a connected client, **When** it lists tools, **Then** exactly three tools are returned:
   `list_alerts`, `open_incident` and `resolve_incident`.
3. **Given** a connected client, **When** it reads a tool's input schema and description, **Then** they
   match the field names, accepted values, defaults and descriptions of the same tool in the OpsPilot
   agent.

---

### User Story 2 - Operate alerts and incidents through MCP (Priority: P2)

As an engineer using an MCP client, I want to list alerts, open an incident and resolve it through the
server, so I can act on operational state from my assistant with the same rules as the OpsPilot agent.

**Why this priority**: This is the operational value of the server, but it depends on discovery
(US1) working first.

**Independent Test**: Against a server started with an isolated, throwaway operational state:
- list firing alerts;
- open an incident with severity `medium`;
- resolve it with a summary;
- confirm each result reflects the state change;
- confirm invalid inputs are rejected without changing state.

**Acceptance Scenarios**:

1. **Given** seeded operational state, **When** `list_alerts` is called without a status, **Then** only
   firing alerts are returned (same default as the agent tool).
2. **Given** an existing service, **When** `open_incident` is called with a title, that service and
   severity `medium`, **Then** an open incident is created and returned.
3. **Given** an open incident, **When** `resolve_incident` is called with its identifier and a summary,
   **Then** the incident is returned as resolved, with a resolution time and the summary.
4. **Given** an invalid input (unknown severity, empty title, unknown service, or unknown incident),
   **When** the tool is called, **Then** the client receives an error result with a readable message,
   no state changes, and the server keeps serving further requests.
5. **Given** the server and the OpsPilot chat API use the same configured operational store, **When**
   an incident is opened through MCP, **Then** it is visible through the agent's incident listing, and
   vice versa.

---

### User Story 3 - Keep the protocol channel clean (Priority: P3)

As an engineer connecting OpsPilot to an MCP client, I want the server to never write anything other
than protocol messages to its output channel, so the client never fails on corrupted protocol data.

**Why this priority**: A single stray line on the output channel breaks the connection for every
client. This is a correctness guarantee for the whole feature, verified on its own.

**Independent Test**: Start the server, perform the handshake, list tools and call a tool. Capture
everything written to the output channel, and verify every line is a valid protocol message.
Diagnostics, such as the startup notice and errors, appear only on the error channel.

**Acceptance Scenarios**:

1. **Given** the server starts, **When** it becomes ready, **Then** any startup or diagnostic message
   is written only to the error channel.
2. **Given** a full session (handshake, tool listing, tool calls including a failing one), **When** the
   output channel is inspected, **Then** 100% of its lines are valid protocol messages.
3. **Given** a fatal startup failure (for example an unusable store location), **When** the server
   exits, **Then** the reason is written to the error channel and the process exits with a non-zero
   status.

### Edge Cases

- A client calls a tool that the server does not expose (for example `list_incidents` or
  `check_provider_status`): the server returns an error result saying the tool was not found, and keeps
  running.
- A client sends arguments of the wrong type, or omits a required field: the call is rejected by the
  shared input validation and no state changes.
- `resolve_incident` is called on an incident that is already resolved: the same idempotent behavior
  as the agent tool applies (it returns the resolved incident unchanged).
- The client disconnects or closes the input channel: the server closes the operational store and
  exits cleanly.
- The server is started twice against the same store, or together with the chat API: both read and
  write the same operational state.
- Tests start the server: they use isolated, throwaway operational state and never touch the
  developer's local database.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The system MUST provide an MCP server named `opspilot` that communicates over standard
  input/output.
- **FR-002**: The server MUST expose exactly three tools: `list_alerts`, `open_incident` and
  `resolve_incident`.
- **FR-003**: Each exposed tool MUST use the same input schema (fields, accepted values, defaults,
  field descriptions) and the same tool description as the corresponding OpsPilot agent tool, from a
  single shared definition, so a change in one place applies to both.
- **FR-004**: Each exposed tool MUST behave like the corresponding agent tool: same defaults, same
  validation, same idempotent resolution, and the same operational state transitions.
- **FR-005**: The three tools MUST reuse the existing `OpsStore` (the same contract and implementation
  used by the agent tools and the chat API), through a single store instance per server process that
  all three tools share, with the same configuration as the chat API. The server MUST NOT contain
  separate data-access code. As a result, state and behavior are shared across both entry points.
- **FR-006**: Tool failures (invalid input, unknown service, unknown incident) MUST be returned to the
  client as error results with a readable message. They MUST NOT terminate the server.
- **FR-007**: The server MUST write nothing to standard output except protocol messages. All
  diagnostics (startup notice, warnings, errors) MUST go to standard error.
- **FR-008**: The server MUST close the operational store and exit cleanly when the client disconnects
  or the process receives a termination signal.
- **FR-009**: The project MUST provide an `mcp` npm script that starts the server, loading the same
  optional environment configuration as the other entry points when present.
- **FR-010**: An automated test MUST start the server as a separate process, connect as an MCP client
  over standard input/output, and verify the tool list (names, schemas, descriptions). It MUST use
  isolated, throwaway operational state.
- **FR-011**: The existing agent tools, chat API, arena and benchmark MUST keep their current behavior.
- **FR-012**: The tool handlers MUST delegate to the same operational operations the agent tools use,
  so business rules (defaults, validation, idempotent resolution, unknown service or incident errors)
  live in one place. An automated check MUST confirm that the three tools run against the one shared
  `OpsStore` instance.

### Key Entities *(include if feature involves data)*

- **MCP Server (`opspilot`)**: The protocol endpoint that an MCP client starts and talks to over
  standard input/output.
- **Exposed Tool**: An operation offered to MCP clients. It is defined once and shared with the
  agent: a name, a description, an input schema, and a handler that delegates to the shared
  operational operations.
- **Operational Store (`OpsStore`)**: The existing store contract and implementation. One instance is
  created per server process and shared by the three tools.
- **Operational State**: The existing services, alerts and incidents held by that store, shared with
  the chat API.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: An MCP client connects and lists the tools within 5 seconds of starting the server on a
  developer machine.
- **SC-002**: The tool list contains exactly 3 tools. Their schemas and descriptions are identical to
  the agent's definitions in 100% of automated checks.
- **SC-003**: 100% of lines written to the output channel during an automated session are valid
  protocol messages.
- **SC-004**: An incident opened through MCP is visible through the agent's incident listing, against
  the same operational store, in 100% of checks.
- **SC-005**: Invalid tool calls return an error result and leave operational state unchanged in 100%
  of automated checks, and the server keeps answering afterwards.
- **SC-006**: The full automated test suite continues to pass. The new MCP test uses no network and
  does not modify the developer's local database.
- **SC-007**: In the automated check, all 3 tools operate on the same single store instance. A state
  change made by one tool, such as an incident opened by `open_incident`, is visible to the others,
  such as `resolve_incident`, within the same session.

## Assumptions

- The shared `OpsStore` instance (FR-005) is built the same way as in the chat API composition: the
  same configurable database location and the same idempotent canonical seed on startup.
- `list_incidents`, `consult_runbook` and `check_provider_status` are intentionally not exposed. Adding
  them later is a small, separate change.
- Tool results are returned to MCP clients as the same JSON text the agent tools produce, so both
  consumers see identical data.
- The server needs no model or network credentials. Loading the optional environment file only
  matters for store configuration (for example the database location).
- The local database location may be shared by the chat API and the MCP server at the same time.
  Concurrent use is limited to the store's normal local locking behavior.
- Implementation constraints supplied with the request are deferred to `/speckit-plan`: the official
  MCP SDK, the stdio transport, the location `src/mcp/server.ts`, the `tsx`-based npm script, and the
  rule that no `console.log` is used in the server.
