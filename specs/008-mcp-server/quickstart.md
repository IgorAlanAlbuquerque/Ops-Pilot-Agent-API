# Quickstart: OpsPilot MCP Server

**Feature**: [spec.md](./spec.md) | **Contract**: [contracts/mcp-server.md](./contracts/mcp-server.md)

## Prerequisites

- Node.js 22+ with dependencies installed (`npm install`, which now includes
  `@modelcontextprotocol/sdk`).
- No model or network keys. `OPSPILOT_DB` is optional.

## 1. Automated tests

```powershell
npm run test
npm run typecheck
```

Expected: the whole suite passes, including `src/mcp/server.test.ts`:

- **Subprocess**: server name `opspilot`; exactly `list_alerts`, `open_incident` and
  `resolve_incident`; schemas and descriptions identical to the agent tools; ready notice on stderr.
- **Raw stdout**: 100% of stdout lines are JSON-RPC 2.0, and the process exits with code 0 when stdin
  closes.
- **In-process**: incident opened and resolved against one shared store; invalid calls give
  `isError` with no state change.

The tests use `OPSPILOT_DB=:memory:` or an in-memory store, so `data/opspilot.db` is never touched.

## 2. Manual check with the MCP Inspector (optional)

```powershell
npx @modelcontextprotocol/inspector node --import tsx src/mcp/server.ts
```

Expected: "Connect" succeeds, the server shows as `opspilot`, the Tools tab lists the 3 tools, and
calling `list_alerts` returns the firing alerts. Set `OPSPILOT_DB=:memory:` in the Inspector to avoid
touching the local database.

## 3. Shared state with the chat API (optional)

1. Configure an MCP client with the command from the contract, pointing at the same `OPSPILOT_DB` as
   the API (or the default `data/opspilot.db`).
2. Call `open_incident` with `{"title":"Teste MCP","service":"payments","severity":"medium"}`.
3. Start the API (`npm run dev`) and ask `/chat` to list open incidents. The incident from step 2
   appears.

## 4. Do not use plain `npm run mcp` in a client configuration

`npm run mcp` prints `> ops-pilot@1.0.0 mcp` on stdout before the server starts, which breaks the
protocol. Use `npm run --silent mcp`, or the `node …` command from the contract.

## Verified results (2026-11-28)

- **Test suite**: 95/95 pass (89 existing + 6 new in `src/mcp/server.test.ts`, about 4 s); typecheck
  is clean. The `data/opspilot.db` fingerprint was the same before and after the run.
- **Mutation check**: a `process.stdout.write` injected after the ready notice was caught by both the
  raw stdout test and the static guard. The SDK client test alone did **not** fail, because the client
  only reports bad lines through `onerror`. This is why the raw stdout test exists.
- **`OPSPILOT_DB=:memory: npm run --silent mcp`**, with `initialize` and `tools/list` piped in:
  - stdout had 2 lines, both JSON-RPC 2.0;
  - `serverInfo.name` was `opspilot`, and the tools were `list_alerts`, `open_incident` and
    `resolve_incident`;
  - stderr had `[opspilot-mcp] ready (3 tools)` and then `[opspilot-mcp] closed (stdin closed)`.
- **`npm run mcp` without `--silent`**: stdout started with 2 non-JSON lines
  (`> ops-pilot@1.0.0 mcp` and `> node --env-file-if-exists=.env …`), which confirms the warning in §4.
