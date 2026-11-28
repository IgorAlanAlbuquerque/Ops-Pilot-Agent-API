import assert from "node:assert/strict";
import test from "node:test";
import {
  createProviderStatusChecker,
  MAX_RESULT_LENGTH,
  PROVIDER_STATUS_URLS,
  timeoutLabel,
  type FetchLike,
} from "./provider-status.ts";

const GUIDANCE = "Responda com base nos alertas internos e avise o plantonista da limitação.";

type Step =
  | { status: number; body: unknown }
  | { raw: string; status?: number }
  | { reject: Error }
  | "hang";

interface FakeFetch {
  fetch: FetchLike;
  calls: Array<{ url: string; hasSignal: boolean }>;
}

/** Answers each call from `steps` in order (the last step repeats); never touches the network. */
function fakeFetch(...steps: Step[]): FakeFetch {
  const calls: FakeFetch["calls"] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, hasSignal: init.signal instanceof AbortSignal });
    const step = steps[Math.min(calls.length - 1, steps.length - 1)];
    if (step === "hang") {
      return new Promise<Response>((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
      });
    }
    if (!step) {
      throw new Error("fakeFetch has no steps");
    }
    if ("reject" in step) {
      throw step.reject;
    }
    if ("raw" in step) {
      return new Response(step.raw, { status: step.status ?? 200 });
    }
    return new Response(JSON.stringify(step.body), { status: step.status });
  };
  return { fetch, calls };
}

const healthy = { status: 200, body: { page: { id: "x" }, status: { indicator: "none", description: "All Systems Operational" } } };
const degraded = { status: 200, body: { status: { indicator: "minor", description: "Partially Degraded Service" } } };

// --- US1: success path -------------------------------------------------------

test("github success returns one status line from a single request to the GitHub page", async () => {
  const fake = fakeFetch(healthy);
  const result = await createProviderStatusChecker({ fetch: fake.fetch }).check("github");

  assert.equal(result, "github: none — All Systems Operational");
  assert.deepEqual(fake.calls, [{ url: PROVIDER_STATUS_URLS.github, hasSignal: true }]);
});

test("cloudflare reports its own degraded status and only calls the Cloudflare page", async () => {
  const fake = fakeFetch(degraded);
  const result = await createProviderStatusChecker({ fetch: fake.fetch }).check("cloudflare");

  assert.equal(result, "cloudflare: minor — Partially Degraded Service");
  assert.deepEqual(fake.calls.map((call) => call.url), [
    "https://www.cloudflarestatus.com/api/v2/status.json",
  ]);
});

test("unknown indicator values are passed through as reported", async () => {
  const fake = fakeFetch({ status: 200, body: { status: { indicator: "maintenance", description: "Scheduled work" } } });
  assert.equal(
    await createProviderStatusChecker({ fetch: fake.fetch }).check("github"),
    "github: maintenance — Scheduled work",
  );
});

test("multi-line and very long descriptions collapse to one bounded line", async () => {
  const description = `Line one\nLine two\r\n\t${"x".repeat(500)}`;
  const fake = fakeFetch({ status: 200, body: { status: { indicator: "major", description } } });
  const result = await createProviderStatusChecker({ fetch: fake.fetch }).check("github");

  assert.ok(!/[\r\n\t]/.test(result));
  assert.ok(result.startsWith("github: major — Line one Line two x"));
  assert.ok(result.length <= MAX_RESULT_LENGTH);
  assert.ok(result.endsWith("…"));
});

// --- US2: timeout ------------------------------------------------------------

test("a provider that never answers times out on both attempts and returns an error line", async () => {
  const fake = fakeFetch("hang");
  const started = Date.now();
  const result = await createProviderStatusChecker({ fetch: fake.fetch, timeoutMs: 20 }).check("github");

  assert.equal(fake.calls.length, 2);
  assert.equal(result, `github: status indisponível — timeout após 20ms (2 tentativas). ${GUIDANCE}`);
  assert.ok(Date.now() - started < 1000);
});

test("timeout labels use seconds from 1s up and milliseconds below", () => {
  assert.equal(timeoutLabel(5000), "5s");
  assert.equal(timeoutLabel(1500), "1.5s");
  assert.equal(timeoutLabel(20), "20ms");
});

// --- US2: transient failures (retried once) ----------------------------------

test("a network failure followed by success returns the status after two requests", async () => {
  const fake = fakeFetch({ reject: new TypeError("fetch failed") }, healthy);
  const result = await createProviderStatusChecker({ fetch: fake.fetch }).check("github");

  assert.equal(result, "github: none — All Systems Operational");
  assert.equal(fake.calls.length, 2);
});

test("two network failures return a readable error after exactly two requests", async () => {
  const fake = fakeFetch({ reject: new TypeError("fetch failed") });
  const result = await createProviderStatusChecker({ fetch: fake.fetch }).check("github");

  assert.equal(result, `github: status indisponível — falha de rede: fetch failed (2 tentativas). ${GUIDANCE}`);
  assert.equal(fake.calls.length, 2);
});

test("two server errors return an HTTP error after exactly two requests", async () => {
  const fake = fakeFetch({ status: 503, body: { error: "unavailable" } });
  const result = await createProviderStatusChecker({ fetch: fake.fetch }).check("github");

  assert.equal(result, `github: status indisponível — HTTP 503 (2 tentativas). ${GUIDANCE}`);
  assert.equal(fake.calls.length, 2);
});

test("a server error followed by success returns the status", async () => {
  const fake = fakeFetch({ status: 503, body: {} }, degraded);
  const result = await createProviderStatusChecker({ fetch: fake.fetch }).check("cloudflare");

  assert.equal(result, "cloudflare: minor — Partially Degraded Service");
  assert.equal(fake.calls.length, 2);
});

// --- US2: permanent failures (never retried) ---------------------------------

test("a client error is reported after a single request", async () => {
  const fake = fakeFetch({ status: 404, body: { error: "not found" } });
  const result = await createProviderStatusChecker({ fetch: fake.fetch }).check("github");

  assert.equal(result, `github: status indisponível — HTTP 404 (1 tentativa). ${GUIDANCE}`);
  assert.equal(fake.calls.length, 1);
});

test("invalid bodies are reported as invalid responses without retrying", async () => {
  const invalidSteps: Step[] = [
    { raw: "<html>maintenance</html>" },
    { status: 200, body: {} },
    { status: 200, body: { status: { indicator: "", description: "x" } } },
    { status: 200, body: { status: { indicator: "none" } } },
  ];
  for (const step of invalidSteps) {
    const fake = fakeFetch(step);
    const result = await createProviderStatusChecker({ fetch: fake.fetch }).check("github");

    assert.equal(result, `github: status indisponível — resposta inválida (1 tentativa). ${GUIDANCE}`, JSON.stringify(step));
    assert.equal(fake.calls.length, 1, JSON.stringify(step));
  }
});

test("a fetch that throws synchronously still resolves to an error line", async () => {
  const throwing: FetchLike = () => {
    throw new Error("boom");
  };
  const check = createProviderStatusChecker({ fetch: throwing }).check("github");

  await assert.doesNotReject(check);
  assert.match(await check, /^github: status indisponível — falha de rede: boom \(2 tentativas\)\./);
});

test("long network error messages keep the error line bounded and the guidance intact", async () => {
  const fake = fakeFetch({ reject: new Error("y".repeat(400)) });
  const result = await createProviderStatusChecker({ fetch: fake.fetch }).check("cloudflare");

  assert.ok(result.length <= MAX_RESULT_LENGTH, `${result.length} chars`);
  assert.ok(result.endsWith(GUIDANCE));
});
