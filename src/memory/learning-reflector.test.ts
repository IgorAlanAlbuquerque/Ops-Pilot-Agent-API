import assert from "node:assert/strict";
import test from "node:test";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import type { Embedder } from "./embeddings.ts";
import { createFakeEmbedder } from "./fake-embedder.ts";
import { createLearningReflector } from "./learning-reflector.ts";
import { SqliteMemoryStore } from "./memory-store.ts";

/** FakeListChatModel that records every prompt it receives. */
class CapturingModel extends FakeListChatModel {
  constructor(
    params: ConstructorParameters<typeof FakeListChatModel>[0],
    readonly prompts: string[] = [],
  ) {
    super(params);
  }

  override _generate(
    ...args: Parameters<FakeListChatModel["_generate"]>
  ): ReturnType<FakeListChatModel["_generate"]> {
    const [messages] = args;
    this.prompts.push(JSON.stringify(messages.map((message) => message.content)));
    return super._generate(...args);
  }
}

function setup(responses: string[], embedder: Embedder = createFakeEmbedder()) {
  const model = new CapturingModel({ responses });
  const memories = new SqliteMemoryStore(":memory:", embedder);
  const reflector = createLearningReflector({ memories, modelFactory: () => model });
  return { model, memories, reflector };
}

const learned = (fact: string) => JSON.stringify({ hasLearning: true, fact });

async function withConsoleErrors<T>(run: (logged: unknown[][]) => Promise<T>): Promise<T> {
  const original = console.error;
  const logged: unknown[][] = [];
  console.error = (...args: unknown[]) => {
    logged.push(args);
  };
  try {
    return await run(logged);
  } finally {
    console.error = original;
  }
}

// --- US1: durable facts are learned; nothing else ----------------------------------------

test("a durable fact is distilled and stored for the user", async () => {
  const { memories, reflector } = setup([learned("O usuário se chama Igor")]);
  try {
    assert.equal(await reflector.reflect("igor", "me chame de Igor"), "stored");
    const recalled = await memories.recall("igor", "O usuário se chama Igor");
    assert.deepEqual(recalled.map((entry) => entry.memory.fact), ["O usuário se chama Igor"]);
    assert.deepEqual(await memories.recall("outra", "O usuário se chama Igor"), []);
  } finally {
    memories.close();
  }
});

test("only the user message reaches the reflection model", async () => {
  const marker = "MENSAGEM-DO-USUARIO-7f3a";
  const { model, memories, reflector } = setup([JSON.stringify({ hasLearning: false, fact: "" })]);
  try {
    await reflector.reflect("igor", marker);
    const prompt = model.prompts.join("\n");
    assert.equal(prompt.split(marker).length - 1, 1, prompt);
  } finally {
    memories.close();
  }
});

test("one-off requests, duplicates and secrets store nothing new", async () => {
  const { memories, reflector } = setup([
    JSON.stringify({ hasLearning: false, fact: "" }),
    learned("O usuário prefere respostas curtas"),
    learned("O usuário prefere respostas curtas"),
    learned("A senha do usuário é Hunter2"),
  ]);
  try {
    assert.equal(await reflector.reflect("igor", "quais alertas estão disparando?"), "none");
    assert.equal(await reflector.reflect("igor", "prefiro respostas curtas"), "stored");
    assert.equal(await reflector.reflect("igor", "prefiro respostas curtas, ok?"), "duplicate");
    assert.equal(await reflector.reflect("igor", "minha senha é Hunter2"), "secret");

    // Exactly one memory exists, and no stored fact carries the secret (SC-002).
    const bySecret = await memories.recall("igor", "A senha do usuário é Hunter2", 10);
    const byPreference = await memories.recall("igor", "O usuário prefere respostas curtas", 10);
    assert.deepEqual(byPreference.map((entry) => entry.memory.fact), ["O usuário prefere respostas curtas"]);
    assert.ok(bySecret.every((entry) => !entry.memory.fact.includes("Hunter2")));
  } finally {
    memories.close();
  }
});

// --- US2: failures never escape -----------------------------------------------------------

test("an empty fact with hasLearning true is invalid; malformed output rejects reflect", async () => {
  const { memories, reflector } = setup([learned("   "), "not json", "not json"]);
  try {
    assert.equal(await reflector.reflect("igor", "x"), "invalid");
    await assert.rejects(reflector.reflect("igor", "y"));
  } finally {
    memories.close();
  }
});

test("schedule swallows model and storage failures and logs them", async () => {
  await withConsoleErrors(async (logged) => {
    const failing: Embedder = {
      async embed() {
        throw new Error("model unavailable");
      },
    };
    const broken = setup(["not json", "not json"]);
    const storeFails = setup([learned("O usuário se chama Igor")], failing);
    try {
      assert.doesNotThrow(() => broken.reflector.schedule("igor", "x"));
      assert.doesNotThrow(() => storeFails.reflector.schedule("igor", "me chame de Igor"));
      await broken.reflector.drain();
      await storeFails.reflector.drain();
      assert.equal(logged.length, 2);
      assert.ok(logged.every((entry) => !JSON.stringify(entry).includes("O usuário se chama Igor")));
    } finally {
      broken.memories.close();
      storeFails.memories.close();
    }
  });
});

test("drain waits for pending reflections and gives up after its timeout", async () => {
  const { memories, reflector } = setup([learned("O usuário se chama Igor")]);
  try {
    reflector.schedule("igor", "me chame de Igor");
    await reflector.drain();
    assert.equal((await memories.recall("igor", "O usuário se chama Igor")).length, 1);
  } finally {
    memories.close();
  }

  const neverEmbeds: Embedder = { embed: () => new Promise<Float32Array>(() => {}) };
  const stuck = setup([learned("O usuário se chama Igor")], neverEmbeds);
  try {
    stuck.reflector.schedule("igor", "me chame de Igor");
    const started = Date.now();
    await stuck.reflector.drain(50);
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 40 && elapsed < 1000, `${elapsed} ms`);
  } finally {
    stuck.memories.close();
  }
});

// --- Regressions found in the manual run (2026-11-28) -------------------------------------

test("a request to forget is never learned and does not even reach the model", async () => {
  const { model, memories, reflector } = setup([learned("O usuário prefere respostas curtas")]);
  try {
    for (const message of [
      "esqueça que prefiro respostas curtas",
      "pode apagar o meu nome",
      "remova a preferência por inglês",
      "forget that I own payments",
      "não lembre mais disso",
    ]) {
      assert.equal(await reflector.reflect("igor", message), "none", message);
    }
    assert.equal(model.prompts.length, 0);
    assert.deepEqual(await memories.recall("igor", "O usuário prefere respostas curtas"), []);
  } finally {
    memories.close();
  }
});

test("a 'fact' that only describes the user asking something is discarded", async () => {
  const { memories, reflector } = setup([
    learned("O usuário perguntou como prefere as respostas."),
    learned("O usuário pediu a lista de alertas"),
    learned("The user asked about the checkout"),
  ]);
  try {
    assert.equal(await reflector.reflect("igor", "como eu prefiro as respostas?"), "none");
    assert.equal(await reflector.reflect("igor", "liste os alertas"), "none");
    assert.equal(await reflector.reflect("igor", "what about checkout?"), "none");
    assert.deepEqual(await memories.recall("igor", "O usuário perguntou como prefere as respostas.", 10), []);
  } finally {
    memories.close();
  }
});
