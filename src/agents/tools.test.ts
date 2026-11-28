import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryOpsStore } from "../models/in-memory-ops-store.ts";
import { primarySeed } from "../services/seed-data.ts";
import { createOpsTools, openIncidentInputSchema } from "./tools.ts";

test("list_alerts defaults to firing and accepts all statuses", async () => {
  const store = new InMemoryOpsStore();
  await store.seed(primarySeed);

  const tools = createOpsTools(store);
  const defaultResult = await tools.listAlerts.invoke({});
  const allResult = await tools.listAlerts.invoke({ status: "all" });

  assert.equal(JSON.parse(String(defaultResult)).length, 3);
  assert.equal(JSON.parse(String(allResult)).length, 6);
});

test("invalid or unknown incident operations do not mutate the store", async () => {
  const store = new InMemoryOpsStore();
  await store.seed(primarySeed);

  const tools = createOpsTools(store);

  await assert.rejects(
    tools.openIncident.invoke({ title: " ", service: "payments", severity: "high" }),
  );
  assert.equal(
    openIncidentInputSchema.safeParse({
      title: "Catalog incident",
      service: "catalog",
      severity: "sev2",
    }).success,
    false,
  );
  await assert.rejects(
    tools.openIncident.invoke({ title: "API outage", service: "unknown", severity: "high" }),
    /service/i,
  );
  await assert.rejects(tools.resolveIncident.invoke({ id: "unknown" }), /incident/i);
  assert.deepEqual(await store.listIncidents(), []);
});

test("list_incidents defaults to open and filters resolved/all", async () => {
  const store = new InMemoryOpsStore(primarySeed);
  const openIncident = await store.openIncident({
    title: "Payment incident",
    service: "payments",
    severity: "high",
  });
  await store.resolveIncident(openIncident.id, "Payment provider recovered.");
  const tools = createOpsTools(store);

  assert.equal(JSON.parse(String(await tools.listIncidents.invoke({}))).length, 0);
  assert.equal(JSON.parse(String(await tools.listIncidents.invoke({ status: "resolved" }))).length, 1);
  assert.equal(JSON.parse(String(await tools.listIncidents.invoke({ status: "all" }))).length, 1);
  await assert.rejects(
    tools.listIncidents.invoke({ status: "mitigated" as never }),
  );
});

test("consult_runbook finds seeded runbooks and reports missing runbooks", async () => {
  const store = new InMemoryOpsStore(primarySeed);
  const tools = createOpsTools(store);

  const checkout = JSON.parse(String(await tools.consultRunbook.invoke({ service: "checkout" })));
  assert.equal(checkout.serviceName, "Checkout");
  const payments = JSON.parse(String(await tools.consultRunbook.invoke({ service: "svc-payments" })));
  assert.equal(payments.serviceName, "Payments");
  const missing = JSON.parse(String(await tools.consultRunbook.invoke({ service: "notifications" })));
  assert.equal(missing.found, false);
});
