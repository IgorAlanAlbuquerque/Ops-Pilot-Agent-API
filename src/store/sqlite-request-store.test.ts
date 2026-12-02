import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { ChatTraceEvent } from "../agents/types.ts";
import { requestTraceEventSchema, type RequestRecord } from "../models/request-store.ts";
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

test("team route and ordered handoff events round-trip through SQLite", async () => {
  const store = new SqliteRequestStore(":memory:");
  const teamTrace: ChatTraceEvent[] = [
    {
      type: "route",
      node: "router",
      route: "team",
      reason: "Coordinate the work.",
      override: true,
    },
    {
      type: "handoff",
      node: "team",
      from: "supervisor",
      to: "analista",
      brief: "Collect factual evidence.",
    },
    {
      type: "handoff",
      node: "team",
      from: "supervisor",
      to: "done",
      brief: "The evidence is summarized.",
    },
    { type: "answer", node: "team", content: "The evidence is summarized." },
  ];
  try {
    await store.save(request({ route: "team" }), teamTrace);
    const stored = await store.get(REQUEST_ID);

    assert.equal(stored?.request.route, "team");
    assert.deepEqual(stored?.trace.map(({ sequence, payload }) => ({ sequence, payload })), [
      { sequence: 0, payload: teamTrace[0] },
      { sequence: 1, payload: teamTrace[1] },
      { sequence: 2, payload: teamTrace[2] },
      { sequence: 3, payload: teamTrace[3] },
    ]);
  } finally {
    store.close();
  }
});

test("migrates the previous SQLite route and node constraints without losing requests", async () => {
  const directory = mkdtempSync(join(tmpdir(), "opspilot-requests-migration-"));
  const path = join(directory, "ops.db");
  const legacyDb = new DatabaseSync(path);
  let legacyDbOpen = true;
  const legacyRequest = request();
  const legacyRouteEvent = {
    type: "route",
    node: "router",
    route: "react",
    reason: "Legacy route remains available.",
    override: false,
  };
  try {
    legacyDb.exec(`
      CREATE TABLE requests (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        route TEXT CHECK (route IS NULL OR route IN ('react','plan-and-execute','reflection')),
        model_used TEXT,
        prompt_tokens INTEGER,
        latency_ms REAL,
        status TEXT NOT NULL CHECK (status IN ('ok','error')),
        status_code INTEGER NOT NULL,
        duration_ms REAL NOT NULL,
        started_at TEXT NOT NULL,
        completed_at TEXT NOT NULL,
        metrics_json TEXT
      );
      CREATE TABLE trace_events (
        request_id TEXT NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
        sequence INTEGER NOT NULL,
        node TEXT NOT NULL CHECK (
          node IN ('context','router','react','plan-and-execute','reflection','response')
        ),
        event_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        PRIMARY KEY (request_id, sequence)
      );
      CREATE INDEX idx_requests_started_at ON requests(started_at);
    `);
    legacyDb.prepare(`
      INSERT INTO requests
        (id, user_id, route, model_used, prompt_tokens, latency_ms, status, status_code,
         duration_ms, started_at, completed_at, metrics_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      legacyRequest.id,
      legacyRequest.userId,
      legacyRequest.route,
      legacyRequest.modelUsed,
      legacyRequest.promptTokens,
      legacyRequest.latencyMs,
      legacyRequest.status,
      legacyRequest.statusCode,
      legacyRequest.durationMs,
      legacyRequest.startedAt,
      legacyRequest.completedAt,
      JSON.stringify(legacyRequest.metrics),
    );
    legacyDb.prepare(`
      INSERT INTO trace_events (request_id, sequence, node, event_type, payload_json)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      REQUEST_ID,
      0,
      "router",
      "route",
      JSON.stringify(legacyRouteEvent),
    );
    legacyDb.close();
    legacyDbOpen = false;

    const store = new SqliteRequestStore(path);
    try {
      assert.deepEqual((await store.get(REQUEST_ID))?.request, legacyRequest);
      assert.deepEqual((await store.get(REQUEST_ID))?.trace, [
        { sequence: 0, node: "router", payload: legacyRouteEvent },
      ]);
      const newRequest = request({
        id: "c10d251d-37a0-4b9e-9dcf-57cc85d96e8e",
        route: "team",
      });
      await store.save(newRequest, [
        {
          type: "handoff",
          node: "team",
          from: "supervisor",
          to: "done",
          brief: "Migration preserved the database.",
        },
      ]);
      assert.equal((await store.get(newRequest.id))?.trace[0]?.node, "team");
    } finally {
      store.close();
    }
  } finally {
    if (legacyDbOpen) {
      legacyDb.close();
    }
    rmSync(directory, { recursive: true, force: true });
  }
});

test("request trace schema rejects a handoff with the wrong node", () => {
  assert.equal(
    requestTraceEventSchema.safeParse({
      sequence: 0,
      node: "react",
      payload: {
        type: "handoff",
        node: "react",
        from: "supervisor",
        to: "done",
        brief: "Not a team event.",
      },
    }).success,
    false,
  );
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
