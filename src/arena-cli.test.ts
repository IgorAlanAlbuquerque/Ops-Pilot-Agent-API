import assert from "node:assert/strict";
import test from "node:test";
import { parseArenaArgs } from "./arena.ts";

test("arena CLI parses explicit options and applies defaults", () => {
  assert.deepEqual(parseArenaArgs(["--input", "Review alerts"]), {
    input: "Review alerts",
    strategies: ["react", "plan-and-execute"],
    maxIterations: 10,
  });
  assert.deepEqual(
    parseArenaArgs([
      "--input",
      "Open an incident.",
      "--strategies",
      "react",
      "--max-iterations",
      "3",
    ]),
    {
      input: "Open an incident.",
      strategies: ["react"],
      maxIterations: 3,
    },
  );
});

test("arena CLI accepts both reflected strategies without changing defaults", () => {
  assert.deepEqual(
    parseArenaArgs([
      "--input",
      "Review alerts",
      "--strategies",
      "reflect:react, reflect:plan-and-execute",
    ]),
    {
      input: "Review alerts",
      strategies: ["reflect:react", "reflect:plan-and-execute"],
      maxIterations: 10,
    },
  );
  assert.deepEqual(parseArenaArgs(["--input", "Review alerts"]).strategies, [
    "react",
    "plan-and-execute",
  ]);
});

test("arena CLI rejects missing input, unknown strategies, and invalid limits", () => {
  assert.throws(() => parseArenaArgs([]), /input/i);
  assert.throws(
    () => parseArenaArgs(["--input", "Review", "--strategies", "unknown"]),
    /strateg/i,
  );
  assert.throws(
    () => parseArenaArgs(["--input", "Review", "--max-iterations", "0"]),
    /iteration/i,
  );
  assert.throws(
    () => parseArenaArgs(["--input", "Review", "--unexpected"]),
    /option/i,
  );
});
