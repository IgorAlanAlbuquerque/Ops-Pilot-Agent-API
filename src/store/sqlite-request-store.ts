import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { z } from "zod";
import type { ChatTraceEvent } from "../agents/types.ts";
import {
  requestStateRecordSchema,
  type RequestStateRecord,
} from "../models/request-state.ts";
import {
  requestRecordSchema,
  requestTraceEventSchema,
  type RequestRecord,
  type RequestStore,
  type RequestTraceEvent,
  type StoredRequest,
} from "../models/request-store.ts";

interface RequestRow {
  id: string;
  user_id: string | null;
  route: RequestRecord["route"];
  model_used: string | null;
  prompt_tokens: number | null;
  latency_ms: number | null;
  status: RequestRecord["status"];
  status_code: number;
  duration_ms: number;
  started_at: string;
  completed_at: string;
  metrics_json: string | null;
}

interface TraceRow {
  sequence: number;
  node: RequestTraceEvent["node"];
  event_type: string;
  payload_json: string;
}

interface RequestStateRow {
  route: RequestStateRecord["route"];
  model_used: RequestStateRecord["modelUsed"];
  prompt_tokens: RequestStateRecord["promptTokens"];
  status: RequestStateRecord["status"];
  duration_ms: number;
  started_at: string;
}

const requestIdSchema = z.uuid();
const metricsSchema = z.record(z.string(), z.unknown()).nullable();

function createRequestTables(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS requests (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      route TEXT CHECK (route IS NULL OR route IN ('react','plan-and-execute','team','reflection')),
      model_used TEXT,
      prompt_tokens INTEGER CHECK (prompt_tokens IS NULL OR prompt_tokens >= 0),
      latency_ms REAL CHECK (latency_ms IS NULL OR latency_ms >= 0),
      status TEXT NOT NULL CHECK (status IN ('ok','error')),
      status_code INTEGER NOT NULL CHECK (status_code BETWEEN 100 AND 599),
      duration_ms REAL NOT NULL CHECK (duration_ms >= 0),
      started_at TEXT NOT NULL,
      completed_at TEXT NOT NULL,
      metrics_json TEXT
    );
    CREATE TABLE IF NOT EXISTS trace_events (
      request_id TEXT NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
      sequence INTEGER NOT NULL CHECK (sequence >= 0),
      node TEXT NOT NULL CHECK (
        node IN ('context','router','react','plan-and-execute','team','reflection','response')
      ),
      event_type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      PRIMARY KEY (request_id, sequence)
    );
    CREATE INDEX IF NOT EXISTS idx_requests_started_at ON requests(started_at);
  `);
}

function migrateTeamRequestSchema(db: DatabaseSync): void {
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    db.exec("BEGIN IMMEDIATE");
    db.exec(`
      ALTER TABLE trace_events RENAME TO trace_events_legacy;
      ALTER TABLE requests RENAME TO requests_legacy;
      DROP INDEX IF EXISTS idx_requests_started_at;
    `);
    createRequestTables(db);
    db.exec(`
      INSERT INTO requests
        (id, user_id, route, model_used, prompt_tokens, latency_ms, status, status_code,
         duration_ms, started_at, completed_at, metrics_json)
      SELECT id, user_id, route, model_used, prompt_tokens, latency_ms, status, status_code,
             duration_ms, started_at, completed_at, metrics_json
      FROM requests_legacy;
      INSERT INTO trace_events (request_id, sequence, node, event_type, payload_json)
      SELECT request_id, sequence, node, event_type, payload_json
      FROM trace_events_legacy;
      DROP TABLE trace_events_legacy;
      DROP TABLE requests_legacy;
    `);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}

function serializeJson(value: unknown): string {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new Error("Request data could not be serialized as JSON.");
  }
  return serialized;
}

export class SqliteRequestStore implements RequestStore {
  private readonly db: DatabaseSync;
  private readonly insertRequest: StatementSync;
  private readonly findRequest: StatementSync;
  private readonly insertTraceEvent: StatementSync;
  private readonly findTraceEvents: StatementSync;
  private readonly listRequestsInRange: StatementSync;

  constructor(path = process.env.OPSPILOT_DB ?? "data/opspilot.db") {
    if (path === ":memory:") {
      this.db = new DatabaseSync(":memory:");
    } else {
      const absolutePath = resolve(path);
      mkdirSync(dirname(absolutePath), { recursive: true });
      this.db = new DatabaseSync(absolutePath);
    }

    this.db.exec("PRAGMA foreign_keys = ON");
    createRequestTables(this.db);
    const requestTable = this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'requests'")
      .get() as { sql: string } | undefined;
    const traceTable = this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'trace_events'")
      .get() as { sql: string } | undefined;
    if (!requestTable?.sql.includes("'team'") || !traceTable?.sql.includes("'team'")) {
      migrateTeamRequestSchema(this.db);
    }

    this.insertRequest = this.db.prepare(`
      INSERT INTO requests
        (id, user_id, route, model_used, prompt_tokens, latency_ms, status, status_code,
         duration_ms, started_at, completed_at, metrics_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.findRequest = this.db.prepare(`
      SELECT id, user_id, route, model_used, prompt_tokens, latency_ms, status, status_code,
             duration_ms, started_at, completed_at, metrics_json
      FROM requests
      WHERE id = ?
      LIMIT 1
    `);
    this.insertTraceEvent = this.db.prepare(`
      INSERT INTO trace_events (request_id, sequence, node, event_type, payload_json)
      VALUES (?, ?, ?, ?, ?)
    `);
    this.findTraceEvents = this.db.prepare(`
      SELECT sequence, node, event_type, payload_json
      FROM trace_events
      WHERE request_id = ?
      ORDER BY sequence ASC
    `);
    this.listRequestsInRange = this.db.prepare(`
      SELECT route, model_used, prompt_tokens, status, duration_ms, started_at
      FROM requests
      WHERE started_at >= ? AND started_at <= ?
      ORDER BY started_at ASC
    `);
  }

  async save(request: RequestRecord, trace: readonly ChatTraceEvent[]): Promise<void> {
    const record = requestRecordSchema.parse(request);
    const events = trace.map((payload, sequence) => {
      const event = requestTraceEventSchema.parse({
        sequence,
        node: payload.node,
        payload,
      });
      if (event.payload.node !== event.node) {
        throw new Error("Trace event node does not match its payload.");
      }
      return {
        sequence,
        node: event.node,
        type: payload.type,
        payload: serializeJson(event.payload),
      };
    });

    this.db.exec("BEGIN");
    try {
      this.insertRequest.run(
        record.id,
        record.userId,
        record.route,
        record.modelUsed,
        record.promptTokens,
        record.latencyMs,
        record.status,
        record.statusCode,
        record.durationMs,
        record.startedAt,
        record.completedAt,
        record.metrics === null ? null : serializeJson(record.metrics),
      );
      for (const event of events) {
        this.insertTraceEvent.run(
          record.id,
          event.sequence,
          event.node,
          event.type,
          event.payload,
        );
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  async get(id: string): Promise<StoredRequest | null> {
    const requestId = requestIdSchema.parse(id);
    const row = this.findRequest.get(requestId) as unknown as RequestRow | undefined;
    if (!row) {
      return null;
    }

    const request = requestRecordSchema.parse({
      id: row.id,
      userId: row.user_id,
      route: row.route,
      modelUsed: row.model_used,
      promptTokens: row.prompt_tokens,
      latencyMs: row.latency_ms,
      status: row.status,
      statusCode: row.status_code,
      durationMs: row.duration_ms,
      startedAt: row.started_at,
      completedAt: row.completed_at,
      metrics: row.metrics_json === null ? null : metricsSchema.parse(JSON.parse(row.metrics_json)),
    });
    const rows = this.findTraceEvents.all(requestId) as unknown as TraceRow[];
    const trace: RequestTraceEvent[] = rows.map((event) => {
      const parsed = requestTraceEventSchema.parse({
        sequence: event.sequence,
        node: event.node,
        payload: JSON.parse(event.payload_json),
      });
      if (parsed.payload.node !== parsed.node || parsed.payload.type !== event.event_type) {
        throw new Error("Stored trace event does not match its indexed fields.");
      }
      return parsed;
    });

    return { request, trace };
  }

  async listInRange(from: string, to: string): Promise<RequestStateRecord[]> {
    const rows = this.listRequestsInRange.all(from, to) as unknown as RequestStateRow[];
    return rows.map((row) =>
      requestStateRecordSchema.parse({
        route: row.route,
        modelUsed: row.model_used,
        promptTokens: row.prompt_tokens,
        status: row.status,
        durationMs: row.duration_ms,
        startedAt: row.started_at,
      }),
    );
  }

  close(): void {
    this.db.close();
  }
}
