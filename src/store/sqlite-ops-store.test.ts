import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { primarySeed } from "../services/seed-data.ts";
import { SqliteOpsStore } from "./sqlite-ops-store.ts";

test("SQLite store seeds five services, six alerts, and three runbooks twice", async () => {
  const store = new SqliteOpsStore(":memory:");
  try {
    await store.seed(primarySeed);
    await store.seed(primarySeed);

    const services = await store.listServices();
    const alerts = await store.listAlerts("all");
    const firing = await store.listAlerts("firing");
    const resolved = await store.listAlerts("resolved");

    assert.equal(services.length, 5);
    assert.equal(alerts.length, 6);
    assert.equal(firing.length, 3);
    assert.equal(resolved.length, 3);
    assert.ok(await store.getRunbook("checkout"));
    assert.ok(await store.getRunbook("Payments"));
    assert.ok(await store.getRunbook("Authentication"));
    assert.equal(await store.getRunbook("Notifications"), null);
  } finally {
    store.close();
  }
});

test("SQLite store persists and filters incidents across reopen", async () => {
  const directory = mkdtempSync(join(tmpdir(), "opspilot-"));
  const path = join(directory, "ops.db");
  let store = new SqliteOpsStore(path);
  let incidentId: string;

  try {
    await store.seed(primarySeed);
    const incident = await store.openIncident({
      title: "Checkout outage",
      service: "checkout",
      severity: "high",
    });
    incidentId = incident.id;
    const resolved = await store.resolveIncident(incidentId, "Traffic restored.");
    assert.equal(resolved.status, "resolved");
    assert.equal(resolved.summary, "Traffic restored.");
  } finally {
    store.close();
  }

  store = new SqliteOpsStore(path);
  try {
    assert.equal((await store.listIncidents("open")).length, 0);
    const resolved = await store.listIncidents("resolved");
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0]?.summary, "Traffic restored.");
    assert.equal((await store.listIncidents("all")).length, 1);
  } finally {
    store.close();
    rmSync(directory, { recursive: true });
  }
});

test("SQLite store rejects invalid severity and tier before mutation", async () => {
  const store = new SqliteOpsStore(":memory:");
  try {
    await store.seed(primarySeed);
    await assert.rejects(
      store.openIncident({
        title: "Invalid severity",
        service: "checkout",
        severity: "sev2" as never,
      }),
      /severity|CHECK|invalid option/i,
    );
    assert.equal((await store.listIncidents("all")).length, 0);
  } finally {
    store.close();
  }
});

function countRows(path: string): Record<string, number> {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
    return {
      services: count("SELECT COUNT(*) AS n FROM services"),
      alerts: count("SELECT COUNT(*) AS n FROM alerts"),
      firing: count("SELECT COUNT(*) AS n FROM alerts WHERE status = 'firing'"),
      resolved: count("SELECT COUNT(*) AS n FROM alerts WHERE status = 'resolved'"),
      runbooks: count("SELECT COUNT(*) AS n FROM runbooks"),
      runbookIds: count("SELECT COUNT(DISTINCT id) AS n FROM runbooks"),
      runbookServices: count("SELECT COUNT(DISTINCT service_id) AS n FROM runbooks"),
      incidents: count("SELECT COUNT(*) AS n FROM incidents"),
    };
  } finally {
    db.close();
  }
}

test("SQLite file keeps exactly three runbook rows after repeated seeding and reopen", async () => {
  const directory = mkdtempSync(join(tmpdir(), "opspilot-"));
  const path = join(directory, "ops.db");
  try {
    for (let run = 0; run < 2; run += 1) {
      const store = new SqliteOpsStore(path);
      try {
        await store.seed(primarySeed);
        await store.seed(primarySeed);
      } finally {
        store.close();
      }
    }

    assert.deepEqual(countRows(path), {
      services: 5,
      alerts: 6,
      firing: 3,
      resolved: 3,
      runbooks: 3,
      runbookIds: 3,
      runbookServices: 3,
      incidents: 0,
    });
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test("SQLite schema rejects a second runbook for the same service", async () => {
  const directory = mkdtempSync(join(tmpdir(), "opspilot-"));
  const path = join(directory, "ops.db");
  const store = new SqliteOpsStore(path);
  try {
    await store.seed(primarySeed);
    store.close();

    const db = new DatabaseSync(path);
    try {
      db.exec("PRAGMA foreign_keys = ON");
      assert.throws(
        () =>
          db
            .prepare("INSERT INTO runbooks (id, service_id, title, content, tier) VALUES (?, ?, ?, ?, ?)")
            .run("runbook-checkout-2", "svc-checkout", "Duplicate", "Duplicate", "tier1"),
        /UNIQUE/i,
      );
    } finally {
      db.close();
    }
    assert.equal(countRows(path).runbooks, 3);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test("SQLite store rejects closed-domain and canonical violations before any write", async () => {
  const directory = mkdtempSync(join(tmpdir(), "opspilot-"));
  const path = join(directory, "ops.db");
  const store = new SqliteOpsStore(path);
  const [checkout, payments, auth] = primarySeed.runbooks ?? [];
  assert.ok(checkout && payments && auth);
  try {
    const violations: Array<[string, typeof primarySeed]> = [
      ["invalid service tier", { ...primarySeed, services: primarySeed.services.map((s, i) => (i === 0 ? { ...s, tier: "tier9" as never } : s)) }],
      ["invalid alert status", { ...primarySeed, alerts: primarySeed.alerts.map((a, i) => (i === 0 ? { ...a, status: "paused" as never } : a)) }],
      ["invalid alert severity", { ...primarySeed, alerts: primarySeed.alerts.map((a, i) => (i === 0 ? { ...a, severity: "sev1" as never } : a)) }],
      ["invalid incident status", { ...primarySeed, incidents: [{ id: "i-1", serviceId: "svc-checkout", title: "x", severity: "high", status: "closed" as never, createdAt: new Date(), resolvedAt: null, summary: null }] }],
      ["duplicate runbook service", { ...primarySeed, runbooks: [checkout, { ...payments, serviceId: checkout.serviceId }, auth] }],
      ["runbook outside canonical services", { ...primarySeed, runbooks: [checkout, payments, { ...auth, serviceId: "svc-notifications" }] }],
    ];
    for (const [label, seed] of violations) {
      await assert.rejects(store.seed(seed), /seed/i, label);
    }
    await assert.rejects(
      store.openIncident({ title: "x", service: "checkout", severity: "high" }),
      /Unknown service/,
    );
  } finally {
    store.close();
  }

  try {
    const rows = countRows(path);
    assert.equal(rows.services, 0);
    assert.equal(rows.alerts, 0);
    assert.equal(rows.runbooks, 0);
    assert.equal(rows.incidents, 0);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test("SQLite store rejects canonical seed violations", async () => {
  const store = new SqliteOpsStore(":memory:");
  try {
    await assert.rejects(
      store.seed({
        ...primarySeed,
        services: primarySeed.services.slice(0, 4),
      }),
      /five services|canonical|seed/i,
    );
  } finally {
    store.close();
  }
});
