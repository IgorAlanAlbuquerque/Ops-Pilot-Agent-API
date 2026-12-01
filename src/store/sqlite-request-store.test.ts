import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { ChatTraceEvent } from "../agents/types.ts";
import type { RequestRecord } from "../models/request-store.ts";
import { SqliteRequestStore } from "./sqlite-request-store.ts";

const REQUEST_ID = "89f93751-e0c9-4c8d-b607-371150e479d4";

function request(overrides: Partial<RequestRecord> = {}): RequestRecord {
  return {
    id: REQUEST_ID,
    userId: "operator-1",
    route: "react",
    modelUsed: "test-model",
    promptTokens: 17,
    latencyMs: 42,
    status: "ok",
    statusCode: 200,
    durationMs: 50,
    startedAt: "2026-12-02T10:00:00.000Z",
    completedAt: "2026-12-02T10:00:00.050Z",
    metrics: { llmCalls: 1, promptTokens: 17 },
    ...overrides,
  };
}

const trace: ChatTraceEvent[] = [
  {
    type: "route",
    node: "router",
    route: "react",
    reason: "selected",
    override: false,
  },
  { type: "answer", node: "react", content: "done" },
];

test("saves request fields and trace events in their original order", async () => {
  const store = new SqliteRequestStore(":memory:");
  try {
    await store.save(request(), trace);
    const stored = await store.get(REQUEST_ID);

    assert.deepEqual(stored?.request, request());
    assert.deepEqual(stored?.trace, [
      { sequence: 0, node: "router", payload: trace[0] },
      { sequence: 1, node: "react", payload: trace[1] },
    ]);
  } finally {
    store.close();
  }
});

test("supports an empty trace and returns null for an unknown request", async () => {
  const store = new SqliteRequestStore(":memory:");
  try {
    await store.save(request({ userId: null, route: null, status: "error", statusCode: 400 }), []);
    assert.deepEqual((await store.get(REQUEST_ID))?.trace, []);
    assert.equal(await store.get("dd9c3d53-4d26-4d07-8b78-2589e0db9d3c"), null);
  } finally {
    store.close();
  }
});

test("rejects invalid records before writing", async () => {
  const store = new SqliteRequestStore(":memory:");
  try {
    await assert.rejects(
      store.save(request({ completedAt: "2026-12-02T09:00:00.000Z" }), trace),
    );
    assert.equal(await store.get(REQUEST_ID), null);
  } finally {
    store.close();
  }
});

test("rolls back the request and all trace events if writing any event fails", async () => {
  const directory = mkdtempSync(join(tmpdir(), "opspilot-requests-rollback-"));
  const path = join(directory, "ops.db");
  const store = new SqliteRequestStore(path);
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      CREATE TRIGGER reject_answer_event
      BEFORE INSERT ON trace_events
      WHEN NEW.event_type = 'answer'
      BEGIN
        SELECT RAISE(ABORT, 'forced trace insert failure');
      END;
    `);
    await assert.rejects(store.save(request(), trace));
    assert.equal(await store.get(REQUEST_ID), null);
  } finally {
    db.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("request and ordered trace survive reopening the database", async () => {
  const directory = mkdtempSync(join(tmpdir(), "opspilot-requests-"));
  const path = join(directory, "ops.db");
  try {
    let store = new SqliteRequestStore(path);
    await store.save(request(), trace);
    store.close();

    store = new SqliteRequestStore(path);
    assert.deepEqual((await store.get(REQUEST_ID))?.trace.map((event) => event.sequence), [0, 1]);
    store.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("lists only request metadata inside the inclusive start-time range", async () => {
  const store = new SqliteRequestStore(":memory:");
  const from = "2026-12-02T10:00:00.000Z";
  const to = "2026-12-02T10:01:00.000Z";
  const requests = [
    request({
      id: "00000000-0000-4000-8000-000000000001",
      startedAt: "2026-12-02T09:59:59.999Z",
      completedAt: "2026-12-02T10:00:00.010Z",
    }),
    request({
      id: "00000000-0000-4000-8000-000000000002",
      startedAt: from,
      completedAt: "2026-12-02T10:00:00.010Z",
    }),
    request({
      id: "00000000-0000-4000-8000-000000000003",
      startedAt: to,
      completedAt: "2026-12-02T10:01:00.010Z",
      route: null,
      modelUsed: null,
      promptTokens: null,
      status: "error",
      statusCode: 500,
    }),
    request({
      id: "00000000-0000-4000-8000-000000000004",
      startedAt: "2026-12-02T10:01:00.001Z",
      completedAt: "2026-12-02T10:01:00.010Z",
    }),
  ];

  try {
    for (const record of requests) {
      await store.save(record, trace);
    }

    const listed = await store.listInRange(from, to);
    assert.deepEqual(
      listed.map(({ route, modelUsed, promptTokens, status, durationMs, startedAt }) => ({
        route,
        modelUsed,
        promptTokens,
        status,
        durationMs,
        startedAt,
      })),
      [
        {
          route: "react",
          modelUsed: "test-model",
          promptTokens: 17,
          status: "ok",
          durationMs: 50,
          startedAt: from,
        },
        {
          route: null,
          modelUsed: null,
          promptTokens: null,
          status: "error",
          durationMs: 50,
          startedAt: to,
        },
      ],
    );
    assert.equal("id" in listed[0]!, false);
    assert.equal("userId" in listed[0]!, false);
    assert.equal("metrics" in listed[0]!, false);
  } finally {
    store.close();
  }
});
