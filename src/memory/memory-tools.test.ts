import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import type { Embedder } from "./embeddings.ts";
import { createFakeEmbedder } from "./fake-embedder.ts";
import { SqliteMemoryStore } from "./memory-store.ts";
import { createMemoryTools } from "./memory-tools.ts";

function parse(result: unknown): Record<string, unknown> {
  return JSON.parse(String(result)) as Record<string, unknown>;
}

test("forget_preference is the only memory tool and its schema has no userId", () => {
  const store = new SqliteMemoryStore(":memory:", createFakeEmbedder());
  try {
    const tools = createMemoryTools(store, "a");
    assert.deepEqual(tools.map((tool) => tool.name), ["forget_preference"]);
    const properties = Object.keys(
      (z.toJSONSchema(tools[0].schema as z.ZodType) as { properties?: object }).properties ?? {},
    );
    assert.deepEqual(properties, ["preference"]);
  } finally {
    store.close();
  }
});

test("forget_preference removes the bound user's matching memory, never another user's", async () => {
  const store = new SqliteMemoryStore(":memory:", createFakeEmbedder());
  try {
    const fact = "O usuário prefere respostas curtas";
    const mine = await store.remember("a", fact);
    await store.remember("b", fact);
    const [forgetForA] = createMemoryTools(store, "a");

    assert.deepEqual(parse(await forgetForA.invoke({ preference: fact })), {
      removed: true,
      fact,
      memoryId: mine.memory.id,
    });
    assert.deepEqual(await store.recall("a", fact), []);
    assert.equal((await store.recall("b", fact)).length, 1);
  } finally {
    store.close();
  }
});

test("forget_preference removes nothing for an unrelated description", async () => {
  const store = new SqliteMemoryStore(":memory:", createFakeEmbedder());
  try {
    await store.remember("a", "O usuário prefere respostas curtas");
    const [forget] = createMemoryTools(store, "a");
    assert.deepEqual(parse(await forget.invoke({ preference: "alertas do checkout disparando" })), {
      removed: false,
    });
    assert.equal((await store.recall("a", "O usuário prefere respostas curtas")).length, 1);
  } finally {
    store.close();
  }
});

test("a failing embedder becomes a readable error result instead of an exception", async () => {
  const failing: Embedder = {
    async embed() {
      throw new Error("model unavailable");
    },
  };
  const store = new SqliteMemoryStore(":memory:", failing);
  try {
    const [forget] = createMemoryTools(store, "a");
    assert.match(String(parse(await forget.invoke({ preference: "qualquer coisa" })).error), /model unavailable/);
  } finally {
    store.close();
  }
});

test("forget_preference description explains when and how to use it", () => {
  const store = new SqliteMemoryStore(":memory:", createFakeEmbedder());
  try {
    const [forget] = createMemoryTools(store, "a");
    for (const expected of ["esquecer", "Memórias do usuário", "texto", "efeito colateral"]) {
      assert.ok(forget.description.includes(expected), expected);
    }
  } finally {
    store.close();
  }
});
