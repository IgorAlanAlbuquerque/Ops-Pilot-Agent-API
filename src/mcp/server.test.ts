import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  createOpsTools,
  listAlertsInputSchema,
  openIncidentInputSchema,
  resolveIncidentInputSchema,
} from "../agents/tools.ts";
import { InMemoryOpsStore } from "../models/in-memory-ops-store.ts";
import { primarySeed } from "../services/seed-data.ts";
import { createOpsMcpServer, MCP_TOOL_NAMES } from "./server.ts";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SERVER_ARGS = ["--import", "tsx", "src/mcp/server.ts"];
const SUBPROCESS_TIMEOUT = { timeout: 30_000 };

/** Launches the real entrypoint with throwaway state; never touches data/opspilot.db. */
function serverCommand(env: Record<string, string> = {}) {
  return {
    command: process.execPath,
    args: SERVER_ARGS,
    cwd: REPO_ROOT,
    env: { ...getDefaultEnvironment(), OPSPILOT_DB: ":memory:", ...env },
  };
}

/** Reference definitions: the agent tools are the single source of truth. */
function agentTools() {
  return createOpsTools(new InMemoryOpsStore(primarySeed));
}

interface ToolResult {
  content?: unknown;
  isError?: boolean;
}

function textOf(result: ToolResult): string {
  const content = result.content as Array<{ type: string; text?: string }> | undefined;
  const first = content?.[0];
  assert.equal(first?.type, "text");
  return String(first?.text);
}

async function connectInProcess(store: InMemoryOpsStore) {
  const server = createOpsMcpServer(store);
  const client = new Client({ name: "test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    async close() {
      await client.close();
      await server.close();
    },
  };
}

// --- US1: discovery over stdio (subprocess) ---------------------------------

test("stdio server identifies as opspilot and lists exactly the three shared tools", SUBPROCESS_TIMEOUT, async () => {
  const transport = new StdioClientTransport({ ...serverCommand(), stderr: "pipe" });
  let stderr = "";
  transport.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const client = new Client({ name: "test", version: "1.0.0" });

  try {
    await client.connect(transport);
    assert.equal(client.getServerVersion()?.name, "opspilot");

    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name), [...MCP_TOOL_NAMES]);

    const reference = agentTools();
    const expected = {
      list_alerts: { description: reference.listAlerts.description, schema: listAlertsInputSchema },
      open_incident: { description: reference.openIncident.description, schema: openIncidentInputSchema },
      resolve_incident: { description: reference.resolveIncident.description, schema: resolveIncidentInputSchema },
    } as const;

    for (const tool of tools) {
      const want = expected[tool.name as keyof typeof expected];
      assert.equal(tool.description, want.description, `${tool.name} description`);

      const wantJson = z.toJSONSchema(want.schema, { io: "input" }) as {
        properties: Record<string, Record<string, unknown>>;
        required?: string[];
      };
      const got = tool.inputSchema as { properties?: Record<string, Record<string, unknown>>; required?: string[] };
      assert.deepEqual(Object.keys(got.properties ?? {}).sort(), Object.keys(wantJson.properties).sort(), `${tool.name} properties`);
      assert.deepEqual([...(got.required ?? [])].sort(), [...(wantJson.required ?? [])].sort(), `${tool.name} required`);
      for (const [field, spec] of Object.entries(wantJson.properties)) {
        for (const key of ["enum", "default", "description"] as const) {
          assert.deepEqual(got.properties?.[field]?.[key], spec[key], `${tool.name}.${field}.${key}`);
        }
      }
    }

    // Spot-check the concrete contract values.
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool.inputSchema as { properties: Record<string, Record<string, unknown>>; required?: string[] }]));
    assert.deepEqual(byName.list_alerts?.properties.status?.enum, ["firing", "resolved", "all"]);
    assert.equal(byName.list_alerts?.properties.status?.default, "firing");
    assert.deepEqual([...(byName.open_incident?.required ?? [])].sort(), ["service", "severity", "title"]);
    assert.deepEqual(byName.open_incident?.properties.severity?.enum, ["low", "medium", "high", "critical"]);
    assert.deepEqual(byName.resolve_incident?.required, ["id"]);

    assert.match(stderr, /\[opspilot-mcp\] ready \(3 tools\)/);
  } finally {
    await client.close();
  }
});

// --- US2: operations over one shared store (in-process) ----------------------

test("the three MCP tools operate on one shared OpsStore instance", async () => {
  const store = new InMemoryOpsStore(primarySeed);
  const session = await connectInProcess(store);
  try {
    const firing = JSON.parse(textOf(await session.client.callTool({ name: "list_alerts", arguments: {} }) as ToolResult));
    assert.equal(firing.length, 3);
    assert.ok(firing.every((alert: { status: string }) => alert.status === "firing"));
    const all = JSON.parse(textOf(await session.client.callTool({ name: "list_alerts", arguments: { status: "all" } }) as ToolResult));
    assert.equal(all.length, 6);

    const opened = JSON.parse(textOf(await session.client.callTool({
      name: "open_incident",
      arguments: { title: "Falha no pagamento", service: "payments", severity: "medium" },
    }) as ToolResult));
    assert.equal(opened.status, "open");
    assert.equal(opened.severity, "medium");

    const resolved = JSON.parse(textOf(await session.client.callTool({
      name: "resolve_incident",
      arguments: { id: opened.id, summary: "Provedor normalizado" },
    }) as ToolResult));
    assert.equal(resolved.status, "resolved");
    assert.ok(resolved.resolvedAt);
    assert.equal(resolved.summary, "Provedor normalizado");

    // Same instance: the change made through MCP is visible directly on the store.
    const fromStore = await store.listIncidents("resolved");
    assert.deepEqual(fromStore.map((incident) => incident.id), [opened.id]);

    const again = JSON.parse(textOf(await session.client.callTool({ name: "resolve_incident", arguments: { id: opened.id } }) as ToolResult));
    assert.equal(again.status, "resolved");
    assert.equal(again.resolvedAt, resolved.resolvedAt);
  } finally {
    await session.close();
  }
});

test("invalid MCP calls return isError, change nothing, and the server keeps serving", async () => {
  const store = new InMemoryOpsStore(primarySeed);
  const session = await connectInProcess(store);
  const cases: Array<{ name: string; arguments: Record<string, unknown>; expect: RegExp }> = [
    { name: "open_incident", arguments: { title: "x", service: "payments", severity: "sev2" }, expect: /Input validation error/ },
    { name: "open_incident", arguments: { title: "   ", service: "payments", severity: "high" }, expect: /Input validation error/ },
    { name: "open_incident", arguments: { title: "x", service: "unknown", severity: "high" }, expect: /Unknown service/ },
    { name: "resolve_incident", arguments: { id: "missing" }, expect: /Unknown incident/ },
    { name: "list_incidents", arguments: {}, expect: /not found/ },
  ];
  try {
    for (const call of cases) {
      const result = await session.client.callTool({ name: call.name, arguments: call.arguments }) as ToolResult;
      const label = `${call.name} ${JSON.stringify(call.arguments)}`;
      assert.equal(result.isError, true, label);
      assert.match(textOf(result), call.expect, label);
      assert.equal((await store.listIncidents("all")).length, 0, label);

      const next = await session.client.callTool({ name: "list_alerts", arguments: {} }) as ToolResult;
      assert.notEqual(next.isError, true, `server still serving after ${label}`);
    }
  } finally {
    await session.close();
  }
});

// --- US3: clean protocol channel ----------------------------------------------

test("stdout carries only JSON-RPC messages and the server exits cleanly when stdin closes", SUBPROCESS_TIMEOUT, async () => {
  const child = spawn(process.execPath, SERVER_ARGS, {
    cwd: REPO_ROOT,
    env: { ...process.env, OPSPILOT_DB: ":memory:" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  const allResponses = new Promise<void>((resolve) => {
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      const ids = new Set(
        stdout.split("\n").filter(Boolean).flatMap((line) => {
          try {
            return [(JSON.parse(line) as { id?: number }).id];
          } catch {
            return [];
          }
        }),
      );
      if ([1, 2, 3, 4].every((id) => ids.has(id))) {
        resolve();
      }
    });
  });

  const send = (message: unknown) => child.stdin.write(`${JSON.stringify(message)}\n`);
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "test", version: "1.0.0" } } });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_alerts", arguments: {} } });
  send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "open_incident", arguments: { title: "x", service: "payments", severity: "sev2" } } });

  await allResponses;
  child.stdin.end();
  const code = await exited;

  const lines = stdout.split("\n").filter((line) => line.trim() !== "");
  const messages = lines.map((line) => {
    const parsed = JSON.parse(line) as { jsonrpc?: string; id?: number; result?: { isError?: boolean } };
    assert.equal(parsed.jsonrpc, "2.0", `not a JSON-RPC line: ${line}`);
    return parsed;
  });
  assert.equal(messages.length, 4);
  assert.equal(messages.find((message) => message.id === 4)?.result?.isError, true);
  assert.match(stderr, /ready \(3 tools\)/);
  assert.equal(code, 0);
});

test("a startup failure is reported on stderr with a non-zero exit and nothing on stdout", SUBPROCESS_TIMEOUT, async () => {
  // A directory cannot be opened as a SQLite database, so the store fails at startup.
  const child = spawn(process.execPath, SERVER_ARGS, {
    cwd: REPO_ROOT,
    env: { ...process.env, OPSPILOT_DB: fileURLToPath(new URL("..", import.meta.url)) },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const code = await new Promise<number | null>((resolve) => child.on("exit", (exitCode) => resolve(exitCode)));

  assert.notEqual(code, 0);
  assert.match(stderr, /startup failed/);
  assert.equal(stdout, "");
});

test("the server module never writes to stdout and never imports stdout-writing entrypoints", () => {
  const source = readFileSync(new URL("./server.ts", import.meta.url), "utf8");
  // Ignore the explanatory header comment, which names the forbidden calls on purpose.
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

  for (const forbidden of ["console.log(", "console.info(", "process.stdout.write"]) {
    assert.ok(!code.includes(forbidden), `server.ts must not contain ${forbidden}`);
  }
  for (const entrypoint of ["../index.ts", "../seed.ts", "../arena.ts", "../bench.ts"]) {
    assert.ok(!code.includes(`"${entrypoint}"`), `server.ts must not import ${entrypoint}`);
  }
});
