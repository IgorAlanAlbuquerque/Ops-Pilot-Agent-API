# Implementation Plan: OpsPilot MCP Server

**Branch**: `008-mcp-server` | **Date**: 2026-11-28 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/008-mcp-server/spec.md`

**Note**: This template is filled in by the `/speckit-plan` command; its definition describes the execution workflow.

## Summary

Add an MCP server named `opspilot` in `src/mcp/server.ts`, built on `@modelcontextprotocol/sdk`
(`^1.32.2`) over stdio. It exposes `list_alerts`, `open_incident` and `resolve_incident`.

A factory, `createOpsMcpServer(store)`, builds the agent tools once with `createOpsTools(store)` and
registers each MCP tool with:

- the same Zod schema object exported from `src/agents/tools.ts`;
- the same description;
- a handler that delegates to that tool's `invoke`.

The result is one `OpsStore` instance shared by the three tools, and one source of truth for schemas,
descriptions and business rules.

The entrypoint opens one `SqliteOpsStore` (same configuration and seed as the chat API) and writes
diagnostics only to stderr. It redirects `console.*` to stderr as a safeguard. A new `mcp` npm script
loads the optional `.env` first. Tests start the server as a subprocess and validate the tool list,
check that stdout carries only protocol messages, and verify the shared store in-process.

## Technical Context

**Language/Version**: TypeScript ESM, `strict: true`, Node.js 22 LTS (verified on 24.15)

**Primary Dependencies**:

- **New**: `@modelcontextprotocol/sdk@^1.32.2` (peer `zod ^3.25 || ^4.0`, compatible with the
  project's Zod 4).
- **Existing**: Zod, `@langchain/core/tools` (the tool definitions being reused), `node:sqlite`.

**Storage**: The existing `SqliteOpsStore` (`OPSPILOT_DB`, defaulting to `data/opspilot.db`), shared
with the chat API. Tests use `:memory:` or `InMemoryOpsStore`.

**Testing**: `node:test` via `tsx`. The SDK's `StdioClientTransport` drives a subprocess, raw
`child_process` checks stdout, and `InMemoryTransport` runs in-process tests.

**Target Platform**: Local developer machines (Windows and Linux), launched by MCP clients over stdio

**Project Type**: The existing single Node.js project, gaining a third entrypoint (HTTP API, CLIs, and
now MCP)

**Performance Goals**: The handshake and tool list complete within 5 s of process start (SC-001). Tool
calls are local store operations.

**Constraints**:

- stdout carries only JSON-RPC; diagnostics go to stderr.
- No imports from stdout-writing entrypoints.
- Exactly 3 tools.
- No separate data-access code.
- No secrets; `.env` is loaded by Node, not read by the code.
- Tests never touch `data/opspilot.db`.

**Scale/Scope**: 1 new module, 1 new test file, 1 new dependency and 1 npm script. Existing modules are
reused unchanged.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Gate | Result |
|---|---|---|
| I. Explicit layers and boundary validation | MCP is a new edge. Input is validated by the shared Zod schemas, which the SDK applies before the handler. Handlers delegate to tool, service and store layers; no domain logic lives in the server | ✅ PASS |
| II. Explicit errors, side effects at the edges | Domain errors (`Unknown service`, `Unknown incident`) are translated into MCP `isError` results at the edge. Process I/O (stdio, signals) stays in the entrypoint | ✅ PASS |
| III. Tests and types are part of delivery | New `src/mcp/server.test.ts` (subprocess, stdout check, in-process); `npm run test` and `npm run typecheck` stay green | ✅ PASS (planned) |
| IV. Security by default | No credentials. `.env` is loaded only by Node's `--env-file-if-exists`, as in the other scripts. Tests isolate state with `:memory:` | ✅ PASS |
| V. Specs and controlled changes | spec → clarify → plan → tasks → implement in `specs/008-mcp-server/`. Small, additive change | ✅ PASS |
| Stack and commands | Adds a dependency (`@modelcontextprotocol/sdk`) and a command (`npm run mcp`) that are not listed in "Stack e comandos do projeto" | ⚠️ JUSTIFIED (see Complexity Tracking); constitution amendment is a follow-up |

**Post-design re-check (after Phase 1)**: ✅ PASS, with the stack addition justified.

- The server is a thin adapter: one store instance, no new SQL, schemas and descriptions imported.
- stdout safety is enforced by design (stderr logger, `console.*` redirect, import boundary) and by a
  test.
- No principle is violated. Only the descriptive stack list needs an update.

## Project Structure

### Documentation (this feature)

```text
specs/008-mcp-server/
├── plan.md                 # This file
├── research.md             # Phase 0: R1–R8
├── data-model.md           # Phase 1: server, shared store instance, tool mapping, results
├── quickstart.md           # Phase 1: validation guide
├── contracts/
│   └── mcp-server.md       # Phase 1: process, handshake, tools/list, tools/call, module interface
├── checklists/
│   └── requirements.md     # Spec quality checklist (16/16)
└── tasks.md                # Phase 2 (/speckit-tasks; not created here)
```

### Source Code (repository root)

```text
src/
├── mcp/
│   ├── server.ts          # NEW: MCP_SERVER_NAME, MCP_TOOL_NAMES, createOpsMcpServer(store),
│   │                      #      stderr logger, main(): one SqliteOpsStore → seed → stdio → shutdown
│   └── server.test.ts     # NEW: subprocess tools/list, raw stdout check, in-process shared-store tests
├── agents/tools.ts        # REUSED unchanged: input schemas + createOpsTools (descriptions, handlers)
├── store/sqlite-ops-store.ts   # REUSED unchanged
└── services/seed-data.ts       # REUSED unchanged (primarySeed)
package.json               # + dependency @modelcontextprotocol/sdk ^1.32.2
                           # + script "mcp": "node --env-file-if-exists=.env --import tsx src/mcp/server.ts"
```

**Structure Decision**: The server stays in the existing single project. `src/mcp/` is a new edge
directory alongside `src/http/`. Business code is not moved or duplicated.

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|---|---|---|
| New dependency `@modelcontextprotocol/sdk`, and new command `npm run mcp`, not listed in the constitution's "Stack e comandos" | The feature is an MCP server; the official SDK implements the handshake, capability negotiation, schema publication and error shapes | A hand-written JSON-RPC stdio loop would re-implement the protocol and risk incompatibility with MCP clients. **Follow-up**: amend the constitution (MINOR) with `/speckit-constitution` to list the SDK and the `mcp` command |
