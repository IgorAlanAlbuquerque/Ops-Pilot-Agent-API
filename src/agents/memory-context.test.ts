import assert from "node:assert/strict";
import test from "node:test";
import type { RecalledMemory } from "../memory/memory-store.ts";
import { composeInputWithMemories, formatMemoriesBlock } from "./memory-context.ts";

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
