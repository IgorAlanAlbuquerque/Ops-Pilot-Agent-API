import assert from "node:assert/strict";
import test from "node:test";
import type { RecalledMemory } from "../memory/memory-store.ts";
import { composeInputWithMemories, formatMemoriesBlock, withRecalledMemories } from "./memory-context.ts";
import type { ReasoningInput, ReasoningRunContext, ReasoningStrategy } from "./types.ts";

function recalled(id: string, fact: string, score = 0.5): RecalledMemory {
  return { memory: { id, userId: "u", fact, createdAt: new Date(0) }, score };
}

test("nothing recalled leaves the input unchanged", () => {
  assert.equal(composeInputWithMemories("oi", []), "oi");
});

test("recalled memories are listed verbatim (no ids) before the input, pointing to forget_preference", () => {
  assert.equal(
    composeInputWithMemories("X", [recalled("m1", "F1"), recalled("m2", "F2")]),
    "Memórias do usuário (fatos duradouros; para esquecer use forget_preference com o texto do fato):\n- F1\n- F2\n\nX",
  );
});

test("withRecalledMemories forwards the composed input and the same context object", async () => {
  const calls: Array<{ input: ReasoningInput; context: ReasoningRunContext | undefined }> = [];
  const inner: ReasoningStrategy = {
    name: "react",
    async run(input, context) {
      calls.push({ input, context });
      return { answer: "ok", trace: [], metrics: { llmCalls: 1, latencyMs: 1 } };
    },
  };
  const context: ReasoningRunContext = { extraTools: [] };

  const wrapped = withRecalledMemories(inner, [recalled("m1", "F1")]);
  await wrapped.run({ input: "X", maxIterations: 4, responseStyle: "plain" }, context);

  assert.equal(wrapped.name, "react");
  assert.equal(calls[0]?.context, context);
  assert.equal(
    calls[0]?.input.input,
    "Memórias do usuário (fatos duradouros; para esquecer use forget_preference com o texto do fato):\n- F1\n\nX",
  );
  assert.equal(calls[0]?.input.maxIterations, 4);
});

// --- 012: the memory block on its own, for the context breakdown -----------------------------

test("formatMemoriesBlock is empty without memories and is exactly the block composed before the input", () => {
  const memories = [recalled("m1", "F1"), recalled("m2", "F2")];
  assert.equal(formatMemoriesBlock([]), "");
  assert.equal(
    formatMemoriesBlock(memories),
    "Memórias do usuário (fatos duradouros; para esquecer use forget_preference com o texto do fato):\n- F1\n- F2",
  );
  assert.equal(composeInputWithMemories("X", memories), `${formatMemoriesBlock(memories)}\n\nX`);
});
