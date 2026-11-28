# Contract: `opspilot` MCP Server (stdio)

**Feature**: [../spec.md](../spec.md) | **Data model**: [../data-model.md](../data-model.md)

## 1. Process interface

| Item | Contract |
|---|---|
| Launch (recommended for MCP clients) | `node --env-file-if-exists=.env --import tsx src/mcp/server.ts` (cwd = repository root) |
| Launch via npm | `npm run --silent mcp`. **Never plain `npm run mcp` in a client config**: npm prints its banner on stdout |
| stdin | JSON-RPC 2.0 messages from the client, one per line |
| stdout | **Only** JSON-RPC 2.0 messages from the server, one per line. Nothing else, ever (FR-007) |
| stderr | Diagnostics: `[opspilot-mcp] ready (3 tools)` on startup, plus warnings and errors |
| Environment | `OPSPILOT_DB` (optional; default `data/opspilot.db`; `:memory:` for throwaway state). No model or network keys are needed |
| Exit | Code 0 when stdin closes or on `SIGINT`/`SIGTERM`, after closing the store. Non-zero on startup failure, with the reason on stderr |

Example client configuration (for instance `.mcp.json` in Claude Code, or any client that uses the
`command`/`args` form):

```json
{
  "mcpServers": {
    "opspilot": {
      "command": "node",
      "args": ["--env-file-if-exists=.env", "--import", "tsx", "src/mcp/server.ts"],
      "cwd": "<absolute path to the repository>"
    }
  }
}
```

## 2. Handshake

`initialize` returns `serverInfo.name = "opspilot"` and the `tools` capability.

## 3. `tools/list`

Returns exactly these three tools, in this order:

| `name` | `description` | `inputSchema` |
|---|---|---|
| `list_alerts` | identical to the agent tool `list_alerts` | JSON Schema of `listAlertsInputSchema` |
| `open_incident` | identical to the agent tool `open_incident` | JSON Schema of `openIncidentInputSchema` |
| `resolve_incident` | identical to the agent tool `resolve_incident` | JSON Schema of `resolveIncidentInputSchema` |

Every property's `type`, `enum`, `default`, `description`, and the `required` list come from the Zod
schemas in `src/agents/tools.ts`. Nothing is redefined in the server (FR-003).

## 4. `tools/call`

| Request | Result |
|---|---|
| `list_alerts {}` | `content[0].text` = JSON array of firing alerts |
| `list_alerts { "status": "all" }` | JSON array of all alerts |
| `open_incident { "title": "…", "service": "payments", "severity": "medium" }` | JSON of the new incident (`status: "open"`) |
| `resolve_incident { "id": "<id>", "summary": "…" }` | JSON of the incident (`status: "resolved"`, `resolvedAt`, `summary`); repeating the call returns the same resolved incident |
| `open_incident { …, "severity": "sev2" }` | `isError: true`, `Input validation error: …`; no state change |
| `open_incident { …, "service": "unknown" }` | `isError: true`, `Unknown service: unknown.`; no state change |
| `resolve_incident { "id": "missing" }` | `isError: true`, `Unknown incident: missing.` |
| `list_incidents {}` (not exposed) | `isError: true`, `Tool list_incidents not found` |

After any `isError` result, the server keeps serving requests.

## 5. Module interface (for tests and composition)

```text
src/mcp/server.ts
  export const MCP_SERVER_NAME = "opspilot"
  export const MCP_TOOL_NAMES = ["list_alerts", "open_incident", "resolve_incident"] as const
  export function createOpsMcpServer(store: OpsStore): McpServer   // registers the 3 tools over this one store
  // entrypoint (only when run as main): one SqliteOpsStore → seed → StdioServerTransport → stderr notice
```

The module must not import `src/index.ts`, `src/seed.ts`, `src/arena.ts` or `src/bench.ts`.
