import assert from "node:assert/strict";
import test from "node:test";
import type { OpsStore } from "./models/ops-store.ts";
import { runArena, type ArenaOptions } from "./arena.ts";

test("arena runs selected strategies with the same input and isolated stores", async () => {
  const options: ArenaOptions = {
    input: "Check operational status.",
    strategies: ["react", "plan-and-execute"],
    maxIterations: 4,
  };
  const stores: OpsStore[] = [];
  const receivedInputs: string[] = [];

  const results = await runArena(options, (name, store) => {
    stores.push(store);
    return {
      name,
      async run(input) {
        receivedInputs.push(input.input);
        assert.equal(input.maxIterations, 4);
        assert.equal((await store.listIncidents()).length, 0);
        await store.openIncident({
          title: `${name} incident`,
          service: "payments",
          severity: "low",
        });
        return {
          answer: `${name} complete`,
          trace: [{ type: "answer", content: `${name} complete` }],
          metrics: { llmCalls: 1, latencyMs: 1 },
        };
      },
    };
  });

  assert.equal(results.length, 2);
  assert.equal(stores[0] === stores[1], false);
  assert.deepEqual(receivedInputs, [options.input, options.input]);
  assert.equal(results[0].result.metrics.llmCalls, 1);
  assert.equal(results[1].result.trace[0]?.type, "answer");
});

test("arena dispatches both reflected strategies with isolated stores", async () => {
  const options: ArenaOptions = {
    input: "Summarize firing alerts.",
    strategies: ["reflect:react", "reflect:plan-and-execute"],
    maxIterations: 4,
  };
  const stores: OpsStore[] = [];
  const receivedNames: string[] = [];
  const receivedInputs: string[] = [];

  const results = await runArena(options, (name, store) => {
    stores.push(store);
    receivedNames.push(name);
    return {
      name,
      async run(input) {
        receivedInputs.push(input.input);
        assert.equal(input.maxIterations, 4);
        assert.equal((await store.listIncidents()).length, 0);
        return {
          answer: `${name} complete`,
          trace: [{ type: "answer", content: `${name} complete` }],
          metrics: { llmCalls: 2, latencyMs: 1 },
        };
      },
    };
  });

  assert.deepEqual(receivedNames, options.strategies);
  assert.deepEqual(receivedInputs, [options.input, options.input]);
  assert.equal(stores[0] === stores[1], false);
  assert.deepEqual(
    results.map((result) => result.strategy),
    options.strategies,
  );
  assert.deepEqual(
    results.map((result) => result.result.metrics.llmCalls),
    [2, 2],
  );
});
