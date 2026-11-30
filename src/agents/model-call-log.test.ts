import assert from "node:assert/strict";
import test from "node:test";
import {
  currentModelCallLog,
  ModelCallLog,
  runWithModelCallLog,
} from "./model-call-log.ts";

const record = {
  from: "primary/x",
  to: "reserve/y",
  reason: "server_error" as const,
  attempts: 2,
  succeeded: true,
};

test("there is no log outside runWithModelCallLog", () => {
  assert.equal(currentModelCallLog(), undefined);
});

test("the current log is reachable across awaits and nested promises", async () => {
  const log = new ModelCallLog();
  await runWithModelCallLog(log, async () => {
    assert.equal(currentModelCallLog(), log);
    await Promise.resolve();
    assert.equal(currentModelCallLog(), log);
    await Promise.all([
      (async () => {
        await Promise.resolve();
        assert.equal(currentModelCallLog(), log);
      })(),
    ]);
  });
  assert.equal(currentModelCallLog(), undefined);
});

test("two concurrent runs each see their own log", async () => {
  const logA = new ModelCallLog();
  const logB = new ModelCallLog();
  await Promise.all([
    runWithModelCallLog(logA, async () => {
      await Promise.resolve();
      currentModelCallLog()?.recordServed("a");
      assert.equal(currentModelCallLog(), logA);
    }),
    runWithModelCallLog(logB, async () => {
      await Promise.resolve();
      currentModelCallLog()?.recordServed("b");
      assert.equal(currentModelCallLog(), logB);
    }),
  ]);
  assert.deepEqual(logA.served, ["a"]);
  assert.deepEqual(logB.served, ["b"]);
});

test("records keep insertion order and are ignored after close()", () => {
  const log = new ModelCallLog();
  log.recordFallback(record);
  log.recordServed("primary/x");
  log.recordServed("reserve/y");
  assert.deepEqual(log.fallbacks, [record]);
  assert.deepEqual(log.served, ["primary/x", "reserve/y"]);

  log.close();
  log.recordFallback({ ...record, to: "late" });
  log.recordServed("late");
  assert.deepEqual(log.fallbacks, [record]);
  assert.deepEqual(log.served, ["primary/x", "reserve/y"]);
});
