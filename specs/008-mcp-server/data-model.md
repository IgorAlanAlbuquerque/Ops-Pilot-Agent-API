# Data Model: OpsPilot MCP Server

**Feature**: [spec.md](./spec.md) | **Research**: [research.md](./research.md)

This feature adds no persisted entities. It exposes existing state through a new entry point. The
records (services, alerts, incidents) and their rules are defined in
[006 data-model](../006-sqlite-real-persistence/data-model.md) and are not changed.

## MCP Server

| Field | Value | Rule |
|---|---|---|
| `name` | `opspilot` | Fixed (FR-001); returned in the `initialize` result |
| `version` | `package.json` version (`1.0.0`) | Informational |
| transport | stdio | stdout is protocol only; diagnostics go to stderr (FR-007) |
| capabilities | `tools` | No prompts or resources |

## Operational Store instance (shared)

| Aspect | Rule |
|---|---|
| Contract | `OpsStore` (`src/models/ops-store.ts`), unchanged |
| Implementation (runtime) | `SqliteOpsStore` (`src/store/sqlite-ops-store.ts`); location from `OPSPILOT_DB`, defaulting to `data/opspilot.db`; `:memory:` supported |
| Implementation (tests) | `InMemoryOpsStore(primarySeed)`, or `SqliteOpsStore(":memory:")` in the subprocess |
| Cardinality | **One instance per server process**, created at startup and shared by the 3 tools (FR-005, SC-007) |
| Startup | Idempotent `seed(primarySeed)`, as in `src/index.ts` |
| Lifecycle | `created → seeded → serving → closed` (on stdin close, `SIGINT` or `SIGTERM`) |

## Exposed Tool (shared definition)

Each MCP tool is a thin adapter over the agent tool that has the same name, created by
`createOpsTools(store)`.

| MCP tool | Input schema (single source) | Description source | Handler delegates to | Mutates state |
|---|---|---|---|---|
| `list_alerts` | `listAlertsInputSchema`: `status` ∈ `firing`, `resolved`, `all`; default `firing` | `tools.listAlerts.description` | `tools.listAlerts.invoke(args)` | No |
| `open_incident` | `openIncidentInputSchema`: `title` (trimmed, non-empty), `service` (trimmed, non-empty, existing id or name), `severity` ∈ `low`, `medium`, `high`, `critical` | `tools.openIncident.description` | `tools.openIncident.invoke(args)` | Yes: creates an `open` incident |
| `resolve_incident` | `resolveIncidentInputSchema`: `id` (trimmed, non-empty), optional `summary` (trimmed, non-empty) | `tools.resolveIncident.description` | `tools.resolveIncident.invoke(args)` | Yes: `open → resolved`, idempotent |

## Tool Call Result

| Outcome | Shape |
|---|---|
| Success | `{ content: [{ type: "text", text: <JSON produced by the agent tool> }] }` |
| Input validation failure | `{ content: [{ type: "text", text: "Input validation error: …" }], isError: true }` |
| Domain failure (unknown service or incident) | `{ content: [{ type: "text", text: "Unknown service: …" \| "Unknown incident: …" }], isError: true }` |
| Unknown tool | `{ content: [{ type: "text", text: "Tool <name> not found" }], isError: true }` |

No failure changes state, and none stops the server (FR-006, SC-005).
