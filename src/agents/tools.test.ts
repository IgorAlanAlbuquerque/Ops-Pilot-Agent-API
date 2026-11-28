import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryOpsStore } from "../models/in-memory-ops-store.ts";
import { primarySeed } from "../services/seed-data.ts";
import { z } from "zod";
import { PROVIDER_STATUS_URLS, type FetchLike } from "../services/provider-status.ts";
import {
  checkProviderStatusInputSchema,
  createOpsTools,
  invokeOpsTool,
  openIncidentInputSchema,
} from "./tools.ts";

/** Fake fetch that records requested URLs and answers with a fixed Statuspage payload. */
function statusFetch(indicator: string, description: string) {
  const urls: string[] = [];
  const fetch: FetchLike = async (url) => {
    urls.push(url);
    return new Response(JSON.stringify({ status: { indicator, description } }), { status: 200 });
  };
  return { fetch, urls };
}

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

test("check_provider_status defaults to github and queries only the requested provider", async () => {
  const store = new InMemoryOpsStore(primarySeed);
  const fake = statusFetch("none", "All Systems Operational");
  const tools = createOpsTools(store, { fetch: fake.fetch });

  assert.equal(await tools.checkProviderStatus.invoke({}), "github: none — All Systems Operational");
  assert.equal(
    await tools.checkProviderStatus.invoke({ provider: "cloudflare" }),
    "cloudflare: none — All Systems Operational",
  );
  assert.deepEqual(fake.urls, [PROVIDER_STATUS_URLS.github, PROVIDER_STATUS_URLS.cloudflare]);

  // Read-only: operational state is untouched.
  assert.equal((await store.listIncidents("all")).length, 0);
  assert.equal((await store.listAlerts("all")).length, 6);
});

test("check_provider_status rejects unsupported providers before any request", async () => {
  const fake = statusFetch("none", "ok");
  const tools = createOpsTools(new InMemoryOpsStore(primarySeed), { fetch: fake.fetch });

  assert.equal(checkProviderStatusInputSchema.safeParse({ provider: "aws" }).success, false);
  await assert.rejects(tools.checkProviderStatus.invoke({ provider: "aws" as never }));
  await assert.rejects(invokeOpsTool(tools, "check_provider_status", { provider: "aws" }));
  assert.equal(fake.urls.length, 0);
});

test("check_provider_status turns provider failures into observations instead of errors", async () => {
  const failing: FetchLike = async () => {
    throw new TypeError("fetch failed");
  };
  const tools = createOpsTools(new InMemoryOpsStore(primarySeed), { fetch: failing });

  const direct = await tools.checkProviderStatus.invoke({});
  const dispatched = await invokeOpsTool(tools, "check_provider_status", {});
  for (const result of [direct, dispatched]) {
    assert.match(String(result), /^github: status indisponível — falha de rede: fetch failed \(2 tentativas\)/);
    assert.ok(!String(result).includes("\n"));
  }
});

test("check_provider_status description says when to use it, its values, default and safety", () => {
  const tools = createOpsTools(new InMemoryOpsStore(primarySeed));
  const description = tools.checkProviderStatus.description;
  for (const expected of ["problema externo", "nosso ou do provedor", "fora do ar", "github", "cloudflare", "padrão", "somente leitura"]) {
    assert.ok(description.includes(expected), `tool description should mention "${expected}"`);
  }

  const provider = z.toJSONSchema(checkProviderStatusInputSchema).properties?.provider as {
    description?: string;
    default?: string;
    enum?: string[];
  };
  for (const expected of ["github", "cloudflare", "padrão"]) {
    assert.ok(provider.description?.includes(expected), `field description should mention "${expected}"`);
  }
  assert.equal(provider.default, "github");
  assert.deepEqual(provider.enum, ["github", "cloudflare"]);
});
