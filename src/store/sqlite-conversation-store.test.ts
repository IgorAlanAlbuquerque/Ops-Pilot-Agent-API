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

// --- 013: summary storage -----------------------------------------------------

/** Appends `count` single messages m1..mN and returns their ids in order. */
async function seedMessages(store: SqliteConversationStore, id: string, count: number) {
  for (let index = 1; index <= count; index += 1) {
    await store.append(id, { role: index % 2 === 1 ? "user" : "assistant", content: `m${index}` });
  }
  return (await store.messagesAfter(id, 0)).map((message) => message.id);
}

test("a fresh conversation has no summary and an unknown one reads as empty", async () => {
  const store = new SqliteConversationStore(":memory:");
  try {
    const { id } = await store.create();
    assert.equal(await store.summary(id), null);
    assert.deepEqual(await store.messagesAfter(id, 0), []);

    const unknown = globalThis.crypto.randomUUID();
    assert.equal(await store.summary(unknown), null);
    assert.deepEqual(await store.messagesAfter(unknown, 0), []);
  } finally {
    store.close();
  }
});

test("messagesAfter returns the messages past the cursor, oldest first", async () => {
  const store = new SqliteConversationStore(":memory:");
  try {
    const { id } = await store.create();
    const ids = await seedMessages(store, id, 6);

    assert.deepEqual(
      (await store.messagesAfter(id, 0)).map((message) => message.content),
      ["m1", "m2", "m3", "m4", "m5", "m6"],
    );
    assert.deepEqual(
      (await store.messagesAfter(id, ids[2] ?? 0)).map((message) => message.content),
      ["m4", "m5", "m6"],
    );
    assert.deepEqual(await store.messagesAfter(id, ids[5] ?? 0), []);
    await assert.rejects(store.messagesAfter(id, -1));
    await assert.rejects(store.messagesAfter(id, 1.5));
  } finally {
    store.close();
  }
});

test("saveSummary inserts, then only replaces a summary that covers more messages", async () => {
  const store = new SqliteConversationStore(":memory:");
  try {
    const { id } = await store.create();
    const ids = await seedMessages(store, id, 24);

    assert.equal(
      await store.saveSummary(id, {
        content: "Decisões: congelar deploys.",
        coveredCount: 8,
        coveredUntilMessageId: ids[7] ?? 0,
      }),
      true,
    );
    const first = await store.summary(id);
    assert.equal(first?.content, "Decisões: congelar deploys.");
    assert.equal(first?.coveredCount, 8);
    assert.equal(first?.coveredUntilMessageId, ids[7]);
    assert.equal(first?.conversationId, id);
    assert.ok(first?.updatedAt instanceof Date);

    // Forward: replaced.
    assert.equal(
      await store.saveSummary(id, {
        content: "Decisões: congelar deploys; INC-42 aberto.",
        coveredCount: 16,
        coveredUntilMessageId: ids[15] ?? 0,
      }),
      true,
    );
    assert.equal((await store.summary(id))?.coveredCount, 16);

    // Equal and backward: refused, nothing changes (FR-011).
    for (const coveredCount of [16, 8]) {
      assert.equal(
        await store.saveSummary(id, {
          content: "resumo atrasado",
          coveredCount,
          coveredUntilMessageId: ids[7] ?? 0,
        }),
        false,
      );
    }
    const kept = await store.summary(id);
    assert.equal(kept?.coveredCount, 16);
    assert.equal(kept?.content, "Decisões: congelar deploys; INC-42 aberto.");
    assert.equal(kept?.coveredUntilMessageId, ids[15]);
  } finally {
    store.close();
  }
});

test("an invalid summary is rejected before anything is written", async () => {
  const store = new SqliteConversationStore(":memory:");
  try {
    const { id } = await store.create();
    const ids = await seedMessages(store, id, 8);
    const valid = { content: "ok", coveredCount: 8, coveredUntilMessageId: ids[7] ?? 0 };
    const invalid = [
      ["blank content", { ...valid, content: "   " }],
      // 604 code points → 151 estimated tokens, over SUMMARY_TOKEN_BUDGET.
      ["over budget", { ...valid, content: "a".repeat(604) }],
      ["zero coveredCount", { ...valid, coveredCount: 0 }],
      ["fractional coveredCount", { ...valid, coveredCount: 1.5 }],
      ["zero cursor", { ...valid, coveredUntilMessageId: 0 }],
    ] as const;

    for (const [label, input] of invalid) {
      await assert.rejects(store.saveSummary(id, input), Error, label);
      assert.equal(await store.summary(id), null, label);
    }

    // Exactly at the budget is accepted.
    assert.equal(await store.saveSummary(id, { ...valid, content: "a".repeat(600) }), true);
  } finally {
    store.close();
  }
});

test("a summary survives closing and reopening the same database file", async () => {
  const directory = mkdtempSync(join(tmpdir(), "opspilot-summary-"));
  const path = join(directory, "ops.db");
  try {
    let store = new SqliteConversationStore(path);
    const { id } = await store.create();
    const ids = await seedMessages(store, id, 16);
    await store.saveSummary(id, {
      content: "Decisões: congelar deploys; Pendências: confirmar provedor.",
      coveredCount: 8,
      coveredUntilMessageId: ids[7] ?? 0,
    });
    store.close();

    store = new SqliteConversationStore(path);
    const summary = await store.summary(id);
    assert.equal(summary?.content, "Decisões: congelar deploys; Pendências: confirmar provedor.");
    assert.equal(summary?.coveredCount, 8);
    assert.equal(summary?.coveredUntilMessageId, ids[7]);
    assert.deepEqual(
      (await store.messagesAfter(id, summary?.coveredUntilMessageId ?? 0)).map((m) => m.content),
      ["m9", "m10", "m11", "m12", "m13", "m14", "m15", "m16"],
    );
    store.close();

    // Idempotent DDL with the summary table present.
    new SqliteConversationStore(path).close();
  } finally {
    rmSync(directory, { recursive: true });
  }
});
