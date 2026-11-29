import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ConversationMessageInput } from "../models/conversation-store.ts";
import { SqliteConversationStore } from "./sqlite-conversation-store.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function simplify(messages: Array<{ role: string; content: string }>) {
  return messages.map(({ role, content }) => ({ role, content }));
}

// --- US1: contract ------------------------------------------------------------

test("create returns a UUID and exists distinguishes known from unknown conversations", async () => {
  const store = new SqliteConversationStore(":memory:");
  try {
    const conversation = await store.create();
    assert.match(conversation.id, UUID);
    assert.ok(conversation.createdAt instanceof Date);
    assert.equal(await store.exists(conversation.id), true);
    assert.equal(await store.exists(globalThis.crypto.randomUUID()), false);
  } finally {
    store.close();
  }
});

test("append stores an exchange in order and lastMessages returns it oldest first", async () => {
  const store = new SqliteConversationStore(":memory:");
  try {
    const { id } = await store.create();
    await store.append(id, { role: "user", content: "a" }, { role: "assistant", content: "b" });

    const messages = await store.lastMessages(id, 12);
    assert.deepEqual(simplify(messages), [
      { role: "user", content: "a" },
      { role: "assistant", content: "b" },
    ]);
    assert.ok(messages.every((message) => message.conversationId === id && message.createdAt instanceof Date));
    assert.ok((messages[0]?.id ?? 0) < (messages[1]?.id ?? 0));
  } finally {
    store.close();
  }
});

test("invalid messages are rejected atomically and nothing is written", async () => {
  const store = new SqliteConversationStore(":memory:");
  try {
    const { id } = await store.create();
    const invalid: Array<[string, ConversationMessageInput[]]> = [
      ["role system", [{ role: "system" as never, content: "x" }]],
      ["empty content", [{ role: "user", content: "   " }]],
      ["valid + invalid", [{ role: "user", content: "ok" }, { role: "assistant", content: "" }]],
    ];
    for (const [label, messages] of invalid) {
      await assert.rejects(store.append(id, ...messages), Error, label);
      assert.deepEqual(await store.lastMessages(id, 12), [], label);
    }
  } finally {
    store.close();
  }
});

test("append to an unknown conversation is rejected and lastMessages of it is empty", async () => {
  const store = new SqliteConversationStore(":memory:");
  try {
    const unknown = globalThis.crypto.randomUUID();
    await assert.rejects(store.append(unknown, { role: "user", content: "hello" }));
    assert.deepEqual(await store.lastMessages(unknown, 12), []);
    assert.equal(await store.exists(unknown), false);
  } finally {
    store.close();
  }
});

// --- US2: bounded window ------------------------------------------------------

test("lastMessages returns exactly the most recent window in chronological order", async () => {
  const store = new SqliteConversationStore(":memory:");
  try {
    const { id } = await store.create();
    for (let index = 1; index <= 20; index += 1) {
      await store.append(id, { role: index % 2 === 1 ? "user" : "assistant", content: `m${index}` });
    }

    const window = await store.lastMessages(id, 12);
    assert.deepEqual(window.map((message) => message.content), Array.from({ length: 12 }, (_, i) => `m${i + 9}`));
    assert.equal((await store.lastMessages(id, 50)).length, 20);
    await assert.rejects(store.lastMessages(id, 0));
    await assert.rejects(store.lastMessages(id, -1));
  } finally {
    store.close();
  }
});

// --- US3: survives restarts ---------------------------------------------------

test("conversations survive closing and reopening the same database file", async () => {
  const directory = mkdtempSync(join(tmpdir(), "opspilot-conv-"));
  const path = join(directory, "ops.db");
  try {
    let store = new SqliteConversationStore(path);
    const { id } = await store.create();
    await store.append(id, { role: "user", content: "q1" }, { role: "assistant", content: "a1" });
    await store.append(id, { role: "user", content: "q2" }, { role: "assistant", content: "a2" });
    store.close();

    store = new SqliteConversationStore(path);
    assert.equal(await store.exists(id), true);
    assert.deepEqual((await store.lastMessages(id, 12)).map((message) => message.content), ["q1", "a1", "q2", "a2"]);
    store.close();

    // Idempotent DDL: opening the same file again must not fail.
    new SqliteConversationStore(path).close();
  } finally {
    rmSync(directory, { recursive: true });
  }
});
