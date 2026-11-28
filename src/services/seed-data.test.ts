import assert from "node:assert/strict";
import test from "node:test";
import { parseSeedData, primarySeed } from "./seed-data.ts";

test("JSON seed loader validates and loads the canonical operational dataset", () => {
  assert.equal(primarySeed.services.length, 5);
  assert.equal(primarySeed.alerts.filter((alert) => alert.status === "firing").length, 3);
  assert.equal(primarySeed.alerts.filter((alert) => alert.status === "resolved").length, 3);
  assert.equal(primarySeed.alerts.length, 6);
  assert.ok(primarySeed.services.some((service) => service.name === "Notifications"));
  assert.equal(primarySeed.runbooks?.length, 3);
  assert.deepEqual(primarySeed.incidents, []);

  const parsed = parseSeedData(JSON.stringify({
    services: [],
    alerts: [],
  }));
  assert.deepEqual(parsed, { services: [], alerts: [], incidents: [], runbooks: [] });
});

test("JSON seed loader enforces canonical and referential invariants", () => {
  const canonical = JSON.parse(JSON.stringify(primarySeed)) as Record<
    string,
    Array<Record<string, unknown>>
  >;
  const withRunbooks = (runbooks: unknown[]) => JSON.stringify({ ...canonical, runbooks });
  const [checkout, payments, auth] = canonical.runbooks ?? [];

  assert.throws(
    () => parseSeedData(withRunbooks([checkout, { ...payments, id: checkout?.id }, auth])),
    /seed file is invalid.*Duplicate runbook ID/is,
  );
  assert.throws(
    () => parseSeedData(withRunbooks([checkout, payments, { ...auth, serviceId: "svc-missing" }])),
    /seed file is invalid.*Unknown service reference/is,
  );
  assert.throws(
    () => parseSeedData(withRunbooks([checkout, payments, { ...auth, serviceId: "svc-notifications" }])),
    /Checkout, Payments, and Authentication/,
  );
  assert.throws(
    () => parseSeedData(JSON.stringify({ services: [], alerts: [] }), { canonical: true }),
    /five services/,
  );
});

test("JSON seed loader reports malformed JSON and invalid records", () => {
  assert.throws(() => parseSeedData("{"), /invalid JSON/i);
  assert.throws(
    () => parseSeedData(JSON.stringify({ services: [{ id: "", name: "" }], alerts: [] })),
    /seed file is invalid/i,
  );
});
