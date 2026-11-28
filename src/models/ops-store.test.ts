import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryOpsStore } from "./in-memory-ops-store.ts";
import { primarySeed } from "../services/seed-data.ts";

test("in-memory store filters seeded alerts and defaults to firing", async () => {
  const store = new InMemoryOpsStore();
  await store.seed(primarySeed);

  assert.equal((await store.listServices()).length, 5);
  assert.equal((await store.listAlerts()).length, 3);
  assert.equal((await store.listAlerts("firing")).length, 3);
  assert.equal((await store.listAlerts("resolved")).length, 3);
  assert.equal((await store.listAlerts("all")).length, 6);
});

test("seeding twice keeps exactly the primary services and alerts", async () => {
  const store = new InMemoryOpsStore();

  await store.seed(primarySeed);
  await store.seed(primarySeed);

  assert.equal((await store.listServices()).length, 5);
  assert.equal((await store.listAlerts("all")).length, 6);
  assert.ok(await store.getRunbook("checkout"));
  assert.ok(await store.getRunbook("payments"));
  assert.ok(await store.getRunbook("authentication"));
  assert.equal(await store.getRunbook("notifications"), null);
});

async function countRunbooks(store: InMemoryOpsStore): Promise<number> {
  const services = await store.listServices();
  const runbooks = await Promise.all(services.map((service) => store.getRunbook(service.id)));
  return runbooks.filter((runbook) => runbook !== null).length;
}

test("seeding twice keeps exactly three runbooks with no duplicates in memory", async () => {
  const store = new InMemoryOpsStore();
  await store.seed(primarySeed);
  await store.seed(primarySeed);

  assert.equal(await countRunbooks(store), 3);
  const services = await store.listServices();
  const runbookIds = (
    await Promise.all(services.map((service) => store.getRunbook(service.id)))
  ).flatMap((runbook) => (runbook ? [runbook.id] : []));
  assert.equal(new Set(runbookIds).size, 3);
});

test("canonical seed violations are rejected without mutating the in-memory store", async () => {
  const store = new InMemoryOpsStore(primarySeed);
  const [checkout, payments, auth] = primarySeed.runbooks ?? [];
  assert.ok(checkout && payments && auth);

  const violations: Array<[string, typeof primarySeed]> = [
    ["duplicate runbook id", { ...primarySeed, runbooks: [checkout, { ...payments, id: checkout.id }, auth] }],
    ["second runbook for a service", { ...primarySeed, runbooks: [checkout, { ...payments, serviceId: checkout.serviceId }, auth] }],
    ["runbook outside canonical services", { ...primarySeed, runbooks: [checkout, payments, { ...auth, serviceId: "svc-notifications" }] }],
    ["unknown service reference", { ...primarySeed, runbooks: [checkout, payments, { ...auth, serviceId: "svc-missing" }] }],
    ["invalid tier", { ...primarySeed, services: primarySeed.services.map((s, i) => (i === 0 ? { ...s, tier: "tier9" as never } : s)) }],
    ["invalid timestamp", { ...primarySeed, alerts: primarySeed.alerts.map((a, i) => (i === 0 ? { ...a, createdAt: new Date("not-a-date") } : a)) }],
    ["resolved alert without resolvedAt", { ...primarySeed, alerts: primarySeed.alerts.map((a) => (a.status === "resolved" ? { ...a, resolvedAt: null } : a)) }],
  ];

  for (const [label, seed] of violations) {
    await assert.rejects(store.seed(seed), /seed/i, label);
  }
  assert.equal((await store.listServices()).length, 5);
  assert.equal((await store.listAlerts("all")).length, 6);
  assert.equal(await countRunbooks(store), 3);
  assert.equal((await store.getRunbook("checkout"))?.id, "runbook-checkout");
  assert.equal(await store.getRunbook("notifications"), null);
});

test("closed-domain incident values are rejected by the in-memory store", async () => {
  const store = new InMemoryOpsStore(primarySeed);

  await assert.rejects(
    store.openIncident({
      title: "Invalid incident",
      service: "checkout",
      severity: "sev2" as never,
    }),
    /severity|invalid option/i,
  );
  assert.equal((await store.listIncidents("all")).length, 0);
});

test("incident operations validate service references and resolve by identifier", async () => {
  const store = new InMemoryOpsStore();
  await store.seed(primarySeed);

  await assert.rejects(
    store.openIncident({
      title: "Payment latency",
      service: "missing-service",
      severity: "high",
    }),
    /service/i,
  );
  assert.equal((await store.listIncidents()).length, 0);

  const incident = await store.openIncident({
    title: "  Payment latency  ",
    service: "payments",
    severity: "high",
  });
  assert.equal(incident.title, "Payment latency");
  assert.equal(incident.status, "open");

  const resolved = await store.resolveIncident(incident.id);
  assert.equal(resolved.status, "resolved");
  assert.ok(resolved.resolvedAt instanceof Date);
  assert.equal((await store.resolveIncident(incident.id)).status, "resolved");
  await assert.rejects(store.resolveIncident("missing-incident"), /incident/i);
});

test("in-memory store loads existing incidents from JSON-shaped seed data", async () => {
  const store = new InMemoryOpsStore({
    ...primarySeed,
    incidents: [
      {
        id: "incident-seeded",
        serviceId: "svc-payments",
        title: "Existing payment incident",
        severity: "high",
        status: "open",
        createdAt: new Date("2026-11-15T02:00:00.000Z"),
        resolvedAt: null,
        summary: null,
      },
    ],
  });

  const incidents = await store.listIncidents();
  assert.equal(incidents.length, 1);
  assert.equal(incidents[0]?.serviceName, "Payments");
  assert.equal(incidents[0]?.id, "incident-seeded");

  const added = await store.openIncident({
    title: "New payment incident",
    service: "payments",
    severity: "low",
  });
  assert.notEqual(added.id, "incident-seeded");
  assert.equal((await store.listIncidents()).length, 2);
});
