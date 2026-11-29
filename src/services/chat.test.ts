import assert from "node:assert/strict";
import test from "node:test";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import type { ReasoningInput, ReasoningStrategy } from "../agents/types.ts";
import { SqliteConversationStore } from "../store/sqlite-conversation-store.ts";
import { ConversationNotFoundError, createChatService, HISTORY_LIMIT } from "./chat.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface FakeStrategy extends ReasoningStrategy {
  inputs: string[];
}

/** Records every input it receives and answers "resposta N". */
function recordingStrategy(options: { fail?: boolean; delayMs?: number } = {}): FakeStrategy {
  const inputs: string[] = [];
  return {
    name: "react",
    inputs,
    async run(input: ReasoningInput) {
      inputs.push(input.input);
      if (options.delayMs) {
        await new Promise((resolve) => setTimeout(resolve, options.delayMs));
      }
      if (options.fail) {
        throw new Error("strategy failed");
      }
      return {
        answer: `resposta ${inputs.length}`,
        trace: [{ type: "answer" as const, content: `resposta ${inputs.length}` }],
        metrics: { llmCalls: 1, latencyMs: 1 },
      };
    },
  };
}

function setup(strategy: FakeStrategy, reflect?: { modelFactory: () => FakeListChatModel }) {
  const conversations = new SqliteConversationStore(":memory:");
  const chat = createChatService({
    strategies: new Map([["react", strategy]]),
    conversations,
    ...(reflect ? { reflectionOptions: reflect } : {}),
  });
  return { chat, conversations };
}

async function seedConversation(conversations: SqliteConversationStore, count: number): Promise<string> {
  const { id } = await conversations.create();
  for (let index = 1; index <= count; index += 1) {
    await conversations.append(id, { role: index % 2 === 1 ? "user" : "assistant", content: `m${index}` });
  }
  return id;
}

// --- US1: continuity ----------------------------------------------------------

test("a turn without an id starts a conversation, sends the raw message and stores the exchange", async () => {
  const strategy = recordingStrategy();
  const { chat, conversations } = setup(strategy);
  try {
    const result = await chat.run({ message: "primeira", strategy: "react", reflect: false });

    assert.match(result.conversationId, UUID);
    assert.equal(result.metrics.historyMessages, 0);
    assert.equal(result.metrics.llmCalls, 1);
    assert.deepEqual(strategy.inputs, ["primeira"]);
    assert.deepEqual(
      (await conversations.lastMessages(result.conversationId, 12)).map(({ role, content }) => ({ role, content })),
      [
        { role: "user", content: "primeira" },
        { role: "assistant", content: "resposta 1" },
      ],
    );
  } finally {
    conversations.close();
  }
});

test("a follow-up with the returned id receives the earlier exchange as context", async () => {
  const strategy = recordingStrategy();
  const { chat, conversations } = setup(strategy);
  try {
    const first = await chat.run({ message: "primeira", strategy: "react", reflect: false });
    const second = await chat.run({
      message: "segunda",
      strategy: "react",
      reflect: false,
      conversationId: first.conversationId,
    });

    assert.equal(second.conversationId, first.conversationId);
    assert.equal(second.metrics.historyMessages, 2);
    assert.ok(strategy.inputs[1]?.includes("Usuário: primeira"));
    assert.ok(strategy.inputs[1]?.includes("Assistente: resposta 1"));
    assert.ok(strategy.inputs[1]?.endsWith("Nova mensagem do usuário:\nsegunda"));
    assert.equal((await conversations.lastMessages(first.conversationId, 12)).length, 4);
  } finally {
    conversations.close();
  }
});

test("an unknown id is rejected before the strategy runs and creates nothing", async () => {
  const strategy = recordingStrategy();
  const { chat, conversations } = setup(strategy);
  const unknown = globalThis.crypto.randomUUID();
  try {
    await assert.rejects(
      chat.run({ message: "x", strategy: "react", reflect: false, conversationId: unknown }),
      (error: unknown) => error instanceof ConversationNotFoundError && error.conversationId === unknown,
    );
    assert.deepEqual(strategy.inputs, []);
    assert.equal(await conversations.exists(unknown), false);
  } finally {
    conversations.close();
  }
});

test("a failed turn stores nothing and a failed first turn creates no conversation", async () => {
  const { chat, conversations } = setup(recordingStrategy({ fail: true }));
  try {
    const id = await seedConversation(conversations, 2);
    await assert.rejects(chat.run({ message: "x", strategy: "react", reflect: false, conversationId: id }), /strategy failed/);
    assert.equal((await conversations.lastMessages(id, 12)).length, 2);

    let created: string | undefined;
    const original = conversations.create.bind(conversations);
    conversations.create = async () => {
      const record = await original();
      created = record.id;
      return record;
    };
    await assert.rejects(chat.run({ message: "x", strategy: "react", reflect: false }), /strategy failed/);
    assert.equal(created, undefined);
  } finally {
    conversations.close();
  }
});

test("an aborted turn (deadline exceeded) stores nothing and creates no conversation", async () => {
  const { chat, conversations } = setup(recordingStrategy({ delayMs: 20 }));
  try {
    const id = await seedConversation(conversations, 2);
    const controller = new AbortController();
    const pending = chat.run({ message: "lenta", strategy: "react", reflect: false, conversationId: id }, { signal: controller.signal });
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal((await conversations.lastMessages(id, 12)).length, 2);

    let created = 0;
    const original = conversations.create.bind(conversations);
    conversations.create = async () => {
      created += 1;
      return original();
    };
    const fresh = new AbortController();
    const pendingNew = chat.run({ message: "lenta", strategy: "react", reflect: false }, { signal: fresh.signal });
    fresh.abort();
    await assert.rejects(pendingNew, { name: "AbortError" });
    assert.equal(created, 0);
  } finally {
    conversations.close();
  }
});

test("with reflection only the final answer is stored", async () => {
  const strategy = recordingStrategy();
  const { chat, conversations } = setup(strategy, {
    modelFactory: () => new FakeListChatModel({ responses: [JSON.stringify({ approved: true, feedback: "" })] }),
  });
  try {
    const result = await chat.run({ message: "verifique", strategy: "react", reflect: true });
    const stored = await conversations.lastMessages(result.conversationId, 12);

    assert.equal(stored.length, 2);
    assert.equal(stored[1]?.role, "assistant");
    assert.equal(stored[1]?.content, result.answer);
    assert.ok(result.trace.some((event) => event.type === "critique"));
  } finally {
    conversations.close();
  }
});

// --- US2: bounded window ------------------------------------------------------

test("only the 12 most recent stored messages are sent, oldest first", async () => {
  const strategy = recordingStrategy();
  const { chat, conversations } = setup(strategy);
  try {
    assert.equal(HISTORY_LIMIT, 12);

    const longId = await seedConversation(conversations, 20);
    const long = await chat.run({ message: "nova", strategy: "react", reflect: false, conversationId: longId });
    const longInput = strategy.inputs[0] ?? "";
    assert.equal(long.metrics.historyMessages, 12);
    assert.ok(longInput.includes(": m9\n") && longInput.includes(": m20\n"));
    assert.ok(!longInput.includes(": m8\n") && !longInput.includes(": m1\n"));
    assert.ok(longInput.indexOf(": m9\n") < longInput.indexOf(": m20\n"));

    const shortId = await seedConversation(conversations, 5);
    const short = await chat.run({ message: "nova", strategy: "react", reflect: false, conversationId: shortId });
    assert.equal(short.metrics.historyMessages, 5);
    for (let index = 1; index <= 5; index += 1) {
      assert.ok(strategy.inputs[1]?.includes(`: m${index}\n`), `m${index}`);
    }
  } finally {
    conversations.close();
  }
});
