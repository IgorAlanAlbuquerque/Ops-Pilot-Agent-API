import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createTableEmbedder } from "./fake-embedder.ts";
import { FORGET_MIN_SCORE, SqliteMemoryStore } from "./memory-store.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const QUERY = "query";

/**
 * Table where each fact has an exact similarity `s` to QUERY (and to "base", which equals QUERY),
 * but the facts stay dissimilar to EACH OTHER: fact k = s·e0 + √(1−s²)·e_k, with its own
 * orthogonal axis, so fact_i·fact_j = s_i·s_j. Otherwise two facts close to the query would also
 * be close to each other and be deduplicated (> 0.92), hiding what the test is measuring.
 */
function tableFor(similarities: Record<string, number>) {
  const table: Record<string, number[]> = { [QUERY]: [1], base: [1] };
  Object.entries(similarities).forEach(([text, similarity], index) => {
    const vector = new Array<number>(index + 2).fill(0);
    vector[0] = similarity;
    vector[index + 1] = Math.sqrt(1 - similarity * similarity);
    table[text] = vector;
  });
  return createTableEmbedder(table);
}

// --- US1: remember / recall / isolation / validation ---------------------------------------

test("remember stores a new fact with a UUID, the trimmed text and a creation time", async () => {
  const store = new SqliteMemoryStore(":memory:", tableFor({ "fato": 0.5 }));
  try {
    const { memory, created } = await store.remember("u1", "fato");
    assert.equal(created, true);
    assert.match(memory.id, UUID);
    assert.equal(memory.userId, "u1");
    assert.equal(memory.fact, "fato");
    assert.ok(memory.createdAt instanceof Date);
  } finally {
    store.close();
  }
});

test("recall returns the top 3 scoring at least 0.3, best first, with exact scores", async () => {
  const facts = { f95: 0.95, f80: 0.8, f60: 0.6, f40: 0.4, f31: 0.31 };
  const store = new SqliteMemoryStore(":memory:", tableFor(facts));
  try {
    for (const fact of Object.keys(facts)) {
      await store.remember("u1", fact);
    }
    const recalled = await store.recall("u1", QUERY);
    assert.deepEqual(recalled.map((entry) => entry.memory.fact), ["f95", "f80", "f60"]);
    for (const entry of recalled) {
      assert.ok(Math.abs(entry.score - facts[entry.memory.fact as keyof typeof facts]) < 1e-6);
    }
    assert.equal((await store.recall("u1", QUERY, 5)).length, 5);
  } finally {
    store.close();
  }
});

test("recall keeps a memory at 0.31 and drops one at 0.29; nothing relevant returns []", async () => {
  const store = new SqliteMemoryStore(":memory:", tableFor({ above: 0.31, below: 0.29, low: 0.1 }));
  try {
    await store.remember("u1", "above");
    await store.remember("u1", "below");
    assert.deepEqual((await store.recall("u1", QUERY)).map((entry) => entry.memory.fact), ["above"]);

    await store.remember("u2", "low");
    assert.deepEqual(await store.recall("u2", QUERY), []);
  } finally {
    store.close();
  }
});

test("recall never returns another user's memory, even a perfect match", async () => {
  const store = new SqliteMemoryStore(":memory:", tableFor({ secret: 1, mine: 0.5 }));
  try {
    await store.remember("b", "secret");
    await store.remember("a", "mine");
    assert.deepEqual((await store.recall("a", QUERY)).map((entry) => entry.memory.fact), ["mine"]);
    assert.deepEqual(await store.recall("c", QUERY), []);
  } finally {
    store.close();
  }
});

test("invalid user ids and empty facts are rejected and nothing is stored", async () => {
  const store = new SqliteMemoryStore(":memory:", tableFor({ x: 0.5, "   ": 0.5 }));
  try {
    await assert.rejects(store.remember("", "x"));
    await assert.rejects(store.remember("   ", "x"));
    await assert.rejects(store.remember("u".repeat(129), "x"));
    await assert.rejects(store.remember("u1", "   "));
    assert.deepEqual(await store.recall("u1", QUERY), []);
  } finally {
    store.close();
  }
});

test("embeddings are stored as 1536-byte BLOBs and survive reopening the database file", async () => {
  const directory = mkdtempSync(join(tmpdir(), "opspilot-mem-"));
  const path = join(directory, "ops.db");
  const embedder = tableFor({ durable: 0.7 });
  try {
    let store = new SqliteMemoryStore(path, embedder);
    await store.remember("u1", "durable");
    store.close();

    const db = new DatabaseSync(path, { readOnly: true });
    const row = db.prepare("SELECT length(embedding) AS bytes FROM memories").get() as { bytes: number };
    db.close();
    assert.equal(row.bytes, 1536);

    store = new SqliteMemoryStore(path, embedder);
    const recalled = await store.recall("u1", QUERY);
    store.close();
    assert.equal(recalled[0]?.memory.fact, "durable");
    assert.ok(Math.abs((recalled[0]?.score ?? 0) - 0.7) < 1e-6);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

// --- US2: dedup (> 0.92, per user) and forget (owner only) ----------------------------------

test("a fact more than 0.92 similar to one of the same user is not stored again", async () => {
  const store = new SqliteMemoryStore(":memory:", tableFor({ near: 0.95, distinct: 0.9 }));
  try {
    const original = await store.remember("u1", "base");
    const duplicate = await store.remember("u1", "near");
    assert.equal(duplicate.created, false);
    assert.equal(duplicate.memory.id, original.memory.id);
    assert.equal((await store.recall("u1", QUERY, 10)).length, 1);

    const separate = await store.remember("u1", "distinct");
    assert.equal(separate.created, true);
    assert.equal((await store.recall("u1", QUERY, 10)).length, 2);
  } finally {
    store.close();
  }
});

test("deduplication is per user: the same fact is stored once for each user", async () => {
  const store = new SqliteMemoryStore(":memory:", tableFor({}));
  try {
    assert.equal((await store.remember("a", "base")).created, true);
    assert.equal((await store.remember("b", "base")).created, true);
    assert.equal((await store.remember("a", "base")).created, false);
  } finally {
    store.close();
  }
});

test("forget removes only the owner's memory and reports whether anything was removed", async () => {
  const store = new SqliteMemoryStore(":memory:", tableFor({ fact: 0.8 }));
  try {
    const { memory } = await store.remember("a", "fact");

    assert.equal(await store.forget("b", memory.id), false);
    assert.equal((await store.recall("a", QUERY)).length, 1);

    assert.equal(await store.forget("a", memory.id), true);
    assert.deepEqual(await store.recall("a", QUERY), []);

    assert.equal(await store.forget("a", memory.id), false);
    assert.equal(await store.forget("a", globalThis.crypto.randomUUID()), false);
  } finally {
    store.close();
  }
});

// --- 011: forget by description (top-1, inclusive 0.6, owner only) --------------------------

test("forgetMostSimilar removes the best match at 0.65 and keeps everything at 0.55", async () => {
  assert.equal(FORGET_MIN_SCORE, 0.6);
  const store = new SqliteMemoryStore(":memory:", tableFor({ close: 0.65, far: 0.55 }));
  try {
    const { memory } = await store.remember("a", "close");
    const removed = await store.forgetMostSimilar("a", QUERY);
    assert.equal(removed?.id, memory.id);
    assert.deepEqual(await store.recall("a", QUERY, 10), []);

    await store.remember("a", "far");
    assert.equal(await store.forgetMostSimilar("a", QUERY), null);
    assert.equal((await store.recall("a", QUERY, 10)).length, 1);
  } finally {
    store.close();
  }
});

test("forgetMostSimilar removes only the single most similar memory", async () => {
  const store = new SqliteMemoryStore(":memory:", tableFor({ best: 0.7, second: 0.62 }));
  try {
    await store.remember("a", "best");
    await store.remember("a", "second");
    assert.equal((await store.forgetMostSimilar("a", QUERY))?.fact, "best");
    assert.deepEqual((await store.recall("a", QUERY, 10)).map((entry) => entry.memory.fact), ["second"]);
  } finally {
    store.close();
  }
});

test("forgetMostSimilar never touches another user's memories", async () => {
  const store = new SqliteMemoryStore(":memory:", tableFor({ theirs: 0.95, mine: 0.65 }));
  try {
    await store.remember("b", "theirs");
    await store.remember("a", "mine");
    assert.equal((await store.forgetMostSimilar("a", QUERY))?.fact, "mine");
    assert.equal(await store.forgetMostSimilar("a", QUERY), null);
    assert.deepEqual((await store.recall("b", QUERY)).map((entry) => entry.memory.fact), ["theirs"]);
  } finally {
    store.close();
  }
});
