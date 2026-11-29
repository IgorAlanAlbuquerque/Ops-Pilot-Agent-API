/**
 * Real-model semantic test (spec FR-012 / SC-001). It is the only test that loads
 * all-MiniLM-L6-v2; every other memory test uses the deterministic fake embedders.
 * It skips with an explicit reason when the model cannot be loaded, or when
 * OPSPILOT_SKIP_MODEL_TESTS=1.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { EMBEDDING_DIMENSIONS, getEmbedder } from "./embeddings.ts";
import { RECALL_MIN_SCORE, SqliteMemoryStore } from "./memory-store.ts";

function words(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}

function sharedWords(a: string, b: string): string[] {
  const left = words(a);
  return [...words(b)].filter((word) => left.has(word));
}

async function modelOrSkip(t: test.TestContext): Promise<boolean> {
  if (process.env.OPSPILOT_SKIP_MODEL_TESTS === "1") {
    t.skip("OPSPILOT_SKIP_MODEL_TESTS=1");
    return false;
  }
  try {
    await getEmbedder().embed("ok");
    return true;
  } catch (error) {
    t.skip(`model unavailable: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

test("the real model returns 384-dimension L2-normalized vectors", { timeout: 180_000 }, async (t) => {
  if (!(await modelOrSkip(t))) {
    return;
  }
  const vector = await getEmbedder().embed("OpsPilot memory");
  assert.equal(vector.length, EMBEDDING_DIMENSIONS);
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  assert.ok(Math.abs(norm - 1) < 1e-3, `norm ${norm}`);
});

test("recall finds a stored fact for a query that shares no words with it", { timeout: 180_000 }, async (t) => {
  if (!(await modelOrSkip(t))) {
    return;
  }
  const cases: Array<{ fact: string; query: string; recalled: boolean }> = [
    { fact: "I own the payments service", query: "Who is responsible for billing?", recalled: true },
    { fact: "me chame de Igor", query: "qual o meu nome?", recalled: true },
    { fact: "Meu nome é Igor", query: "Quantos alertas estão disparando?", recalled: false },
  ];

  for (const { fact, query, recalled } of cases) {
    assert.deepEqual(sharedWords(fact, query), [], `"${fact}" and "${query}" must share no words`);

    const store = new SqliteMemoryStore(":memory:", getEmbedder());
    try {
      await store.remember("u1", fact);
      const results = await store.recall("u1", query);
      const hit = results.find((entry) => entry.memory.fact === fact);
      if (recalled) {
        assert.ok(hit, `"${query}" should recall "${fact}"`);
        assert.ok(hit.score >= RECALL_MIN_SCORE, `score ${hit.score}`);
      } else {
        assert.equal(hit, undefined, `"${query}" should not recall "${fact}"`);
      }
    } finally {
      store.close();
    }
  }
});
