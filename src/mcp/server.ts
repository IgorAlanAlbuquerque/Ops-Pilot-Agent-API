/**
 * OpsPilot MCP server (stdio).
 *
 * CRITICAL: over stdio, stdout is the JSON-RPC channel. Nothing in this module may write to stdout.
 * Use `logToStderr` for every diagnostic. Do not import the stdout-writing entrypoints
 * (src/index.ts, src/seed.ts, src/arena.ts, src/bench.ts).
 *
 * Single source of truth: input schemas, descriptions and handlers come from the agent tools in
 * src/agents/tools.ts, and every tool runs over one shared OpsStore instance.
 */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { format } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  createOpsTools,
  listAlertsInputSchema,
  openIncidentInputSchema,
  resolveIncidentInputSchema,
} from "../agents/tools.ts";
import type { OpsStore } from "../models/ops-store.ts";
import { primarySeed } from "../services/seed-data.ts";
import { SqliteOpsStore } from "../store/sqlite-ops-store.ts";

export const MCP_SERVER_NAME = "opspilot";
export const MCP_SERVER_VERSION = "1.0.0";
export const MCP_TOOL_NAMES = ["list_alerts", "open_incident", "resolve_incident"] as const;

export function logToStderr(message: string): void {
  process.stderr.write(`[opspilot-mcp] ${message}\n`);
}

function textResult(text: unknown) {
  return { content: [{ type: "text" as const, text: String(text) }] };
}

/**
 * Registers list_alerts, open_incident and resolve_incident over `store`.
 * Handlers delegate to the agent tools and do not catch errors: the SDK turns a thrown error or a
 * failed input validation into an `isError` result, and the server keeps serving.
 */
export function createOpsMcpServer(store: OpsStore): McpServer {
  const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });
  const tools = createOpsTools(store);

  server.registerTool(
    "list_alerts",
    { description: tools.listAlerts.description, inputSchema: listAlertsInputSchema },
    async (args) => textResult(await tools.listAlerts.invoke(args)),
  );
  server.registerTool(
    "open_incident",
    { description: tools.openIncident.description, inputSchema: openIncidentInputSchema },
    async (args) => textResult(await tools.openIncident.invoke(args)),
  );
  server.registerTool(
    "resolve_incident",
    { description: tools.resolveIncident.description, inputSchema: resolveIncidentInputSchema },
    async (args) => textResult(await tools.resolveIncident.invoke(args)),
  );

  return server;
}

/** Defense in depth: a stray console call from any dependency must never reach stdout. */
function redirectConsoleToStderr(): void {
  const toStderr = (...args: unknown[]): void => {
    process.stderr.write(`${format(...args)}\n`);
  };
  console.log = toStderr;
  console.info = toStderr;
  console.debug = toStderr;
}

async function main(): Promise<void> {
  redirectConsoleToStderr();

  let store: SqliteOpsStore | undefined;
  let server: McpServer | undefined;
  try {
    store = new SqliteOpsStore();
    await store.seed(primarySeed);
    server = createOpsMcpServer(store);
    await server.connect(new StdioServerTransport());
  } catch (error) {
    logToStderr(`startup failed: ${error instanceof Error ? error.message : String(error)}`);
    store?.close();
    process.exitCode = 1;
    return;
  }
  logToStderr(`ready (${MCP_TOOL_NAMES.length} tools)`);

  const openServer = server;
  const openStore = store;
  let closing = false;
  const shutdown = async (reason: string): Promise<void> => {
    if (closing) {
      return;
    }
    closing = true;
    try {
      await openServer.close();
      openStore.close();
      logToStderr(`closed (${reason})`);
    } catch (error) {
      logToStderr(`shutdown failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  };

  process.stdin.once("end", () => void shutdown("stdin closed"));
  process.stdin.once("close", () => void shutdown("stdin closed"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
}

function isMainModule(): boolean {
  const entryPoint = process.argv[1];
  return entryPoint !== undefined && import.meta.url === pathToFileURL(resolve(entryPoint)).href;
}

if (isMainModule()) {
  void main();
}
