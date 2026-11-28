import assert from "node:assert/strict";
import test from "node:test";
import type { OpsStore } from "./models/ops-store.ts";
import { createProviderStatusChecker } from "./services/provider-status.ts";
import {
  formatBenchmarkTable,
  offlineFetch,
  parseBenchArgs,
  runBenchmark,
  type BenchmarkRow,
  type BenchmarkScenarioId,
} from "./bench.ts";
import type { ReasoningStrategy } from "./agents/types.ts";

function fakeFactory(
  options: {
    incorrectC1?: boolean;
    spellC1Count?: boolean;
    mutateC1?: boolean;
    wrongC3Service?: boolean;
    wrongC3TieBreak?: boolean;
  } = {},
) {
  return (
    name: "react" | "plan-and-execute",
    store: OpsStore,
    _enableReplanner: boolean,
    scenario: BenchmarkScenarioId,
  ): ReasoningStrategy => ({
    name,
    async run() {
      if (scenario === "C1") {
        const alerts = await store.listAlerts("firing");
        const count = alerts.filter((alert) => alert.severity === "critical").length;
        if (options.mutateC1) {
          await store.openIncident({
            title: "Unexpected mutation",
            service: "checkout",
            severity: "low",
          });
        }
        return {
          answer: options.incorrectC1
            ? `There are ${count + 1} critical alerts firing.`
            : options.spellC1Count
              ? "Há um alerta crítico disparando."
              : `There are ${count} critical alerts firing.`,
          trace: [],
          metrics: { llmCalls: 2, latencyMs: 5 },
        };
      }

      if (scenario === "C2") {
        const checkOut = await store.openIncident({
          title: "Checkout errors",
          service: "checkout",
          severity: "high",
        });
        await store.openIncident({
          title: "Payment latency",
          service: "payments",
          severity: "high",
        });
        await store.openIncident({
          title: "Notifications errors",
          service: "notifications",
          severity: "high",
        });
        await store.resolveIncident(checkOut.id);
        return {
          answer: "Opened incidents in the requested order and resolved Checkout.",
          trace: [],
          metrics: { llmCalls: 7, latencyMs: 11 },
        };
      }

      const alerts = await store.listAlerts("firing");
      const oldest = [...alerts].sort(
        (left, right) =>
          left.createdAt.getTime() - right.createdAt.getTime() ||
          (options.wrongC3TieBreak
            ? left.id > right.id
              ? -1
              : left.id < right.id
                ? 1
                : 0
            : left.id < right.id
              ? -1
              : left.id > right.id
                ? 1
                : 0),
      )[0];
      assert.ok(oldest);
      await store.openIncident({
        title: "Oldest firing alert",
        service: options.wrongC3Service ? "payments" : oldest.serviceId,
        severity: "high",
      });
      return {
        answer: `${alerts.length - 1} other firing alerts remain.`,
        trace: [],
        metrics: { llmCalls: 4, latencyMs: 8 },
      };
    },
  });
}

test("benchmark runs all scenarios against both strategies with state-based scoring", async () => {
  const rows = await runBenchmark(
    { noReplanner: false },
    fakeFactory(),
  );

  assert.equal(rows.length, 6);
  assert.deepEqual(
    rows.map((row) => [row.scenario, row.strategy, row.acerto]),
    [
      ["C1", "react", true],
      ["C1", "plan-and-execute", true],
      ["C2", "react", true],
      ["C2", "plan-and-execute", true],
      ["C3", "react", true],
      ["C3", "plan-and-execute", true],
    ],
  );
  assert.deepEqual(
    rows.map((row) => [row.llCalls, row.latencyMs]),
    [[2, 5], [2, 5], [7, 11], [7, 11], [4, 8], [4, 8]],
  );
});

test("benchmark rejects incorrect numeric answers and unexpected C1 mutations", async () => {
  const incorrectAnswer = await runBenchmark(
    { scenario: "C1", noReplanner: false },
    fakeFactory({ incorrectC1: true }),
  );
  const mutatedState = await runBenchmark(
    { scenario: "C1", noReplanner: false },
    fakeFactory({ mutateC1: true }),
  );

  assert.deepEqual(incorrectAnswer.map((row) => row.acerto), [false, false]);
  assert.deepEqual(mutatedState.map((row) => row.acerto), [false, false]);
});

test("C1 recognizes a count expressed as a Portuguese number word", async () => {
  const rows = await runBenchmark(
    { scenario: "C1", noReplanner: false },
    fakeFactory({ spellC1Count: true }),
  );

  assert.deepEqual(rows.map((row) => row.acerto), [true, true]);
});

test("C3 score requires an incident for the oldest alert's service", async () => {
  const rows = await runBenchmark(
    { scenario: "C3", noReplanner: false },
    fakeFactory({ wrongC3Service: true }),
  );

  assert.deepEqual(rows.map((row) => row.acerto), [false, false]);
});

test("C3 score breaks equal timestamps by ascending alert identifier", async () => {
  const rows = await runBenchmark(
    { scenario: "C3", noReplanner: false },
    fakeFactory({ wrongC3TieBreak: true }),
  );

  assert.deepEqual(rows.map((row) => row.acerto), [false, false]);
});

test("benchmark table labels all five columns and distinguishes result states", () => {
  const rows: BenchmarkRow[] = [
    {
      scenario: "C1",
      strategy: "react",
      acerto: true,
      llCalls: 3,
      latencyMs: 125,
    },
    {
      scenario: "C2",
      strategy: "plan-and-execute",
      acerto: false,
      llCalls: 0,
      latencyMs: 0,
    },
    {
      scenario: "C3",
      strategy: "react",
      acerto: false,
      llCalls: null,
      latencyMs: null,
      error: "model unavailable",
    },
  ];
  const table = formatBenchmarkTable(rows);
  const lines = table.split("\n");
  const header = lines[2];

  assert.equal(lines[0], "Resultado do benchmark");
  assert.equal(
    header?.split(" | ").length,
    5,
    "the table must preserve exactly five semantic columns",
  );
  assert.match(header ?? "", /Cenário.*Estratégia.*Acerto.*Chamadas de LLM.*Latência \(ms\)/);
  assert.match(table, /C1\s+\| react\s+\| Sim\s+\| 3\s+\| 125/);
  assert.match(table, /C2\s+\| plan-and-execute\s+\| Não\s+\| 0\s+\| 0/);
  assert.match(table, /C3\s+\| react\s+\| Erro\s+\| —\s+\| —/);
});

test("empty benchmark report retains title and five headers", () => {
  const lines = formatBenchmarkTable([]).split("\n");

  assert.equal(lines[0], "Resultado do benchmark");
  assert.equal(lines[2]?.split(" | ").length, 5);
  assert.equal(lines.length, 4);
});

test("benchmark parses scenario selection and no-replanner flags", () => {
  assert.deepEqual(parseBenchArgs([]), { noReplanner: false });
  assert.deepEqual(
    parseBenchArgs(["--scenario=c2", "--no-replanner"]),
    { scenario: "C2", noReplanner: true },
  );
  assert.deepEqual(
    parseBenchArgs(["--scenario", "c3"]),
    { scenario: "C3", noReplanner: false },
  );
  assert.throws(() => parseBenchArgs(["--scenario"]), /requires a value/i);
  assert.throws(() => parseBenchArgs(["--scenario", "C4"]), /invalid benchmark/i);
  assert.throws(
    () => parseBenchArgs(["--scenario", "C1", "--scenario", "C2"]),
    /only be provided once/i,
  );
  assert.throws(() => parseBenchArgs(["--unknown"]), /unknown benchmark option/i);
});

test("scenario filter produces two rows and no-replanner applies only to Plan-and-Execute", async () => {
  const receivedOptions: Array<[string, boolean]> = [];
  const rows = await runBenchmark(
    { scenario: "C2", noReplanner: true },
    (name, store, enableReplanner, scenario) => {
      receivedOptions.push([name, enableReplanner]);
      return fakeFactory()(name, store, enableReplanner, scenario);
    },
  );

  assert.equal(rows.length, 2);
  assert.deepEqual(receivedOptions, [
    ["react", true],
    ["plan-and-execute", false],
  ]);
});

test("a strategy error is an incorrect row and does not stop remaining runs", async () => {
  const rows = await runBenchmark(
    { scenario: "C1", noReplanner: false },
    (name, store, enableReplanner, scenario) => {
      if (name === "react") {
        return {
          name,
          async run() {
            throw new Error("model unavailable");
          },
        };
      }
      return fakeFactory()(name, store, enableReplanner, scenario);
    },
  );

  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.acerto, false);
  assert.equal(rows[0]?.llCalls, null);
  assert.equal(rows[1]?.acerto, true);
});

test("benchmark provider status checks stay offline and report an honest observation", async () => {
  const result = await createProviderStatusChecker({ fetch: offlineFetch }).check("github");

  assert.match(
    result,
    /^github: status indisponível — falha de rede: network disabled in benchmark \(2 tentativas\)\. /,
  );
});
