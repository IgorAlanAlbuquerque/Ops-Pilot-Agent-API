import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type {
  AlertRecord,
  AlertStatusFilter,
  IncidentRecord,
  IncidentStatusFilter,
  OpenIncidentInput,
  OpsStore,
  RunbookRecord,
  SeedData,
  ServiceRecord,
} from "../models/ops-store.ts";
import {
  validateCanonicalSeedData,
  parseOpenIncidentInput,
  alertStatusFilterSchema,
  incidentStatusFilterSchema,
} from "../models/ops-store.ts";

interface ServiceRow {
  id: string;
  name: string;
  tier: ServiceRecord["tier"];
  created_at: string;
  updated_at: string;
}

interface AlertRow {
  id: string;
  service_id: string;
  service_name: string;
  title: string;
  status: AlertRecord["status"];
  severity: AlertRecord["severity"];
  created_at: string;
  resolved_at: string | null;
}

interface IncidentRow {
  id: string;
  service_id: string;
  service_name: string;
  title: string;
  severity: IncidentRecord["severity"];
  status: IncidentRecord["status"];
  created_at: string;
  resolved_at: string | null;
  summary: string | null;
  updated_at: string;
}

interface RunbookRow {
  id: string;
  service_id: string;
  service_name: string;
  title: string;
  content: string;
  tier: RunbookRecord["tier"];
}

function iso(value: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid stored timestamp: ${value}`);
  }
  return date;
}

export class SqliteOpsStore implements OpsStore {
  private readonly db: DatabaseSync;
  private readonly listAlertAll: StatementSync;
  private readonly listAlertStatus: StatementSync;
  private readonly listIncidentAll: StatementSync;
  private readonly listIncidentStatus: StatementSync;
  private readonly findServiceByIdOrName: StatementSync;
  private readonly findIncident: StatementSync;
  private readonly findRunbook: StatementSync;
  private readonly insertService: StatementSync;
  private readonly insertAlert: StatementSync;
  private readonly insertIncident: StatementSync;
  private readonly insertRunbook: StatementSync;
  private readonly resolveIncidentStatement: StatementSync;

  constructor(path = process.env.OPSPILOT_DB ?? "data/opspilot.db") {
    if (path !== ":memory:") {
      const absolutePath = resolve(path);
      mkdirSync(dirname(absolutePath), { recursive: true });
      this.db = new DatabaseSync(absolutePath);
    } else {
      this.db = new DatabaseSync(":memory:");
    }

    this.db.exec("PRAGMA foreign_keys = ON");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS services (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        tier TEXT NOT NULL CHECK (tier IN ('tier1','tier2','tier3','tier4','tier5')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS alerts (
        id TEXT PRIMARY KEY,
        service_id TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('firing','resolved')),
        severity TEXT NOT NULL CHECK (severity IN ('low','medium','high','critical')),
        created_at TEXT NOT NULL,
        resolved_at TEXT,
        FOREIGN KEY (service_id) REFERENCES services(id) ON UPDATE CASCADE ON DELETE RESTRICT
      );
      CREATE TABLE IF NOT EXISTS incidents (
        id TEXT PRIMARY KEY,
        service_id TEXT NOT NULL,
        title TEXT NOT NULL,
        severity TEXT NOT NULL CHECK (severity IN ('low','medium','high','critical')),
        status TEXT NOT NULL CHECK (status IN ('open','resolved')),
        created_at TEXT NOT NULL,
        resolved_at TEXT,
        summary TEXT,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (service_id) REFERENCES services(id) ON UPDATE CASCADE ON DELETE RESTRICT
      );
      CREATE TABLE IF NOT EXISTS runbooks (
        id TEXT PRIMARY KEY,
        service_id TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        tier TEXT NOT NULL CHECK (tier IN ('tier1','tier2','tier3','tier4','tier5')),
        FOREIGN KEY (service_id) REFERENCES services(id) ON UPDATE CASCADE ON DELETE RESTRICT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS runbooks_service_id_unique ON runbooks(service_id);
    `);

    this.listAlertAll = this.db.prepare(`
      SELECT a.id, a.service_id, s.name AS service_name, a.title, a.status, a.severity,
             a.created_at, a.resolved_at
      FROM alerts a JOIN services s ON s.id = a.service_id
      ORDER BY a.created_at ASC, a.id ASC
    `);
    this.listAlertStatus = this.db.prepare(`
      SELECT a.id, a.service_id, s.name AS service_name, a.title, a.status, a.severity,
             a.created_at, a.resolved_at
      FROM alerts a JOIN services s ON s.id = a.service_id
      WHERE a.status = ?
      ORDER BY a.created_at ASC, a.id ASC
    `);
    this.listIncidentAll = this.db.prepare(`
      SELECT i.id, i.service_id, s.name AS service_name, i.title, i.severity, i.status,
             i.created_at, i.resolved_at, i.summary, i.updated_at
      FROM incidents i JOIN services s ON s.id = i.service_id
      ORDER BY i.created_at ASC, i.id ASC
    `);
    this.listIncidentStatus = this.db.prepare(`
      SELECT i.id, i.service_id, s.name AS service_name, i.title, i.severity, i.status,
             i.created_at, i.resolved_at, i.summary, i.updated_at
      FROM incidents i JOIN services s ON s.id = i.service_id
      WHERE i.status = ?
      ORDER BY i.created_at ASC, i.id ASC
    `);
    this.findServiceByIdOrName = this.db.prepare(`
      SELECT id, name, tier, created_at, updated_at
      FROM services
      WHERE id = ? OR lower(name) = lower(?)
      LIMIT 1
    `);
    this.findIncident = this.db.prepare(`
      SELECT i.id, i.service_id, s.name AS service_name, i.title, i.severity, i.status,
             i.created_at, i.resolved_at, i.summary, i.updated_at
      FROM incidents i JOIN services s ON s.id = i.service_id
      WHERE i.id = ?
      LIMIT 1
    `);
    this.findRunbook = this.db.prepare(`
      SELECT r.id, r.service_id, s.name AS service_name, r.title, r.content, r.tier
      FROM runbooks r JOIN services s ON s.id = r.service_id
      WHERE r.service_id = ?
      LIMIT 1
    `);
    this.insertService = this.db.prepare(`
      INSERT INTO services (id, name, tier, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        tier = excluded.tier,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at
    `);
    this.insertAlert = this.db.prepare(`
      INSERT INTO alerts (id, service_id, title, status, severity, created_at, resolved_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        service_id = excluded.service_id,
        title = excluded.title,
        status = excluded.status,
        severity = excluded.severity,
        created_at = excluded.created_at,
        resolved_at = excluded.resolved_at
    `);
    this.insertIncident = this.db.prepare(`
      INSERT INTO incidents (id, service_id, title, severity, status, created_at, resolved_at, summary, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        service_id = excluded.service_id,
        title = excluded.title,
        severity = excluded.severity,
        status = excluded.status,
        created_at = excluded.created_at,
        resolved_at = excluded.resolved_at,
        summary = excluded.summary,
        updated_at = excluded.updated_at
    `);
    this.insertRunbook = this.db.prepare(`
      INSERT INTO runbooks (id, service_id, title, content, tier)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        service_id = excluded.service_id,
        title = excluded.title,
        content = excluded.content,
        tier = excluded.tier
    `);
    this.resolveIncidentStatement = this.db.prepare(`
      UPDATE incidents
      SET status = 'resolved', resolved_at = ?, summary = ?, updated_at = ?
      WHERE id = ?
    `);
  }

  async listServices(): Promise<ServiceRecord[]> {
    const rows = this.db.prepare(`
      SELECT id, name, tier, created_at, updated_at
      FROM services
      ORDER BY id ASC
    `).all() as unknown as ServiceRow[];
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      tier: row.tier,
      createdAt: iso(row.created_at),
      updatedAt: iso(row.updated_at),
    }));
  }

  async listAlerts(status: AlertStatusFilter = "firing"): Promise<AlertRecord[]> {
    alertStatusFilterSchema.parse(status);
    const rows = (status === "all"
      ? this.listAlertAll.all()
      : this.listAlertStatus.all(status)) as unknown as AlertRow[];
    return rows.map((row) => ({
      id: row.id,
      serviceId: row.service_id,
      serviceName: row.service_name,
      title: row.title,
      status: row.status,
      severity: row.severity,
      createdAt: iso(row.created_at),
      resolvedAt: row.resolved_at ? iso(row.resolved_at) : null,
    }));
  }

  async listIncidents(status: IncidentStatusFilter = "open"): Promise<IncidentRecord[]> {
    incidentStatusFilterSchema.parse(status);
    const rows = (status === "all"
      ? this.listIncidentAll.all()
      : this.listIncidentStatus.all(status)) as unknown as IncidentRow[];
    return rows.map((row) => this.incidentFromRow(row));
  }

  async openIncident(input: OpenIncidentInput): Promise<IncidentRecord> {
    const { title, service: serviceRef, severity } = parseOpenIncidentInput(input);
    const service = this.findServiceByIdOrName.get(serviceRef, serviceRef) as
      | ServiceRow
      | undefined;
    if (!service) {
      throw new Error(`Unknown service: ${input.service}.`);
    }

    const id = globalThis.crypto.randomUUID();
    const now = new Date();
    const timestamp = now.toISOString();
    this.insertIncident.run(
      id,
      service.id,
      title,
      severity,
      "open",
      timestamp,
      null,
      null,
      timestamp,
    );
    const row = this.findIncident.get(id) as unknown as IncidentRow;
    return this.incidentFromRow(row);
  }

  async resolveIncident(id: string, summary?: string): Promise<IncidentRecord> {
    const row = this.findIncident.get(id) as unknown as IncidentRow | undefined;
    if (!row) {
      throw new Error(`Unknown incident: ${id}.`);
    }
    if (row.status === "resolved") {
      return this.incidentFromRow(row);
    }
    const now = new Date();
    const timestamp = now.toISOString();
    const nextSummary = summary?.trim() || row.summary;
    this.resolveIncidentStatement.run(timestamp, nextSummary, timestamp, id);
    const resolved = this.findIncident.get(id) as unknown as IncidentRow;
    return this.incidentFromRow(resolved);
  }

  async getRunbook(service: string): Promise<RunbookRecord | null> {
    const normalized = service.trim();
    const serviceRow = this.findServiceByIdOrName.get(normalized, normalized) as
      | ServiceRow
      | undefined;
    if (!serviceRow) {
      return null;
    }
    const row = this.findRunbook.get(serviceRow.id) as RunbookRow | undefined;
    if (!row) {
      return null;
    }
    return {
      id: row.id,
      serviceId: row.service_id,
      serviceName: row.service_name,
      title: row.title,
      content: row.content,
      tier: row.tier,
    };
  }

  async seed(input: SeedData): Promise<void> {
    // Validate before BEGIN so invalid seeds never reach the database.
    const data = validateCanonicalSeedData(input);
    this.db.exec("BEGIN");
    try {
      for (const service of data.services) {
        const now = service.createdAt.toISOString();
        this.insertService.run(
          service.id,
          service.name,
          service.tier,
          now,
          service.updatedAt.toISOString(),
        );
      }
      for (const alert of data.alerts) {
        this.insertAlert.run(
          alert.id,
          alert.serviceId,
          alert.title,
          alert.status,
          alert.severity,
          alert.createdAt.toISOString(),
          alert.resolvedAt?.toISOString() ?? null,
        );
      }
      for (const incident of data.incidents ?? []) {
        this.insertIncident.run(
          incident.id,
          incident.serviceId,
          incident.title,
          incident.severity,
          incident.status,
          incident.createdAt.toISOString(),
          incident.resolvedAt?.toISOString() ?? null,
          incident.summary,
          incident.createdAt.toISOString(),
        );
      }
      for (const runbook of data.runbooks ?? []) {
        this.insertRunbook.run(
          runbook.id,
          runbook.serviceId,
          runbook.title,
          runbook.content,
          runbook.tier,
        );
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  private incidentFromRow(row: IncidentRow): IncidentRecord {
    return {
      id: row.id,
      serviceId: row.service_id,
      serviceName: row.service_name,
      title: row.title,
      severity: row.severity,
      status: row.status,
      createdAt: iso(row.created_at),
      resolvedAt: row.resolved_at ? iso(row.resolved_at) : null,
      summary: row.summary,
    };
  }
}
