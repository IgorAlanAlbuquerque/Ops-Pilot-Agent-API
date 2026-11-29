import assert from "node:assert/strict";
import test from "node:test";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import type { ReasoningInput, ReasoningResult, ReasoningRunContext, ReasoningStrategy } from "../agents/types.ts";
import { angleFor, angleVector, createFakeEmbedder, createTableEmbedder } from "../memory/fake-embedder.ts";
import type { LearningReflector } from "../memory/learning-reflector.ts";
import { SqliteMemoryStore } from "../memory/memory-store.ts";
import { SqliteConversationStore } from "../store/sqlite-conversation-store.ts";
import { formatHistoryBlock } from "../agents/conversation-history.ts";
import { formatMemoriesBlock } from "../agents/memory-context.ts";
import { estimateTokens } from "../context/tokens.ts";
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

// --- 010: semantic memory --------------------------------------------------------------------

interface CapturedRun {
  input: string;
  context: ReasoningRunContext | undefined;
}

function capturingStrategy(): ReasoningStrategy & { runs: CapturedRun[] } {
  const runs: CapturedRun[] = [];
  return {
    name: "react",
    runs,
    async run(input: ReasoningInput, context?: ReasoningRunContext) {
      runs.push({ input: input.input, context });
      return { answer: `resposta ${runs.length}`, trace: [], metrics: { llmCalls: 1, latencyMs: 1 } };
    },
  };
}

/** Table embedder: "F" is 0.8 similar to every message used below; "far" is unrelated. */
function memoryEmbedder() {
  const message = angleVector(0);
  return createTableEmbedder({
    F: angleVector(angleFor(0.8)),
    far: angleVector(angleFor(0.1)),
    "qual o meu nome?": message,
    "e agora?": message,
    primeira: message,
  });
}

test("with userId, recalled memories come first, then history, then the new message", async () => {
  const strategy = capturingStrategy();
  const conversations = new SqliteConversationStore(":memory:");
  const memories = new SqliteMemoryStore(":memory:", memoryEmbedder());
  const chat = createChatService({ strategies: new Map([["react", strategy]]), conversations, memories });
  try {
    await memories.remember("igor", "F");
    await memories.remember("igor", "far");

    const first = await chat.run({ message: "qual o meu nome?", strategy: "react", reflect: false, userId: "igor" });
    assert.equal(first.metrics.recalledMemories, 1);
    assert.ok(strategy.runs[0]?.input.startsWith("Memórias do usuário"));
    assert.ok(strategy.runs[0]?.input.includes("\n- F\n"));
    assert.ok(!strategy.runs[0]?.input.includes("far"));

    const second = await chat.run({
      message: "e agora?",
      strategy: "react",
      reflect: false,
      userId: "igor",
      conversationId: first.conversationId,
    });
    const input = strategy.runs[1]?.input ?? "";
    const memoryAt = input.indexOf("Memórias do usuário");
    const historyAt = input.indexOf("Histórico recente da conversa");
    const messageAt = input.indexOf("Nova mensagem do usuário:\ne agora?");
    assert.ok(memoryAt === 0 && memoryAt < historyAt && historyAt < messageAt, input);
    assert.equal(second.metrics.recalledMemories, 1);
    assert.equal(second.metrics.historyMessages, 2);
  } finally {
    conversations.close();
    memories.close();
  }
});

test("without userId memory is never consulted and recalledMemories is 0", async () => {
  const strategy = capturingStrategy();
  const conversations = new SqliteConversationStore(":memory:");
  const memories = new SqliteMemoryStore(":memory:", memoryEmbedder());
  let recallCalls = 0;
  const original = memories.recall.bind(memories);
  memories.recall = async (...args) => {
    recallCalls += 1;
    return original(...args);
  };
  const chat = createChatService({ strategies: new Map([["react", strategy]]), conversations, memories });
  try {
    const result = await chat.run({ message: "primeira", strategy: "react", reflect: false });
    assert.equal(recallCalls, 0);
    assert.equal(result.metrics.recalledMemories, 0);
    assert.equal(strategy.runs[0]?.input, "primeira");
    assert.equal(strategy.runs[0]?.context?.extraTools, undefined);

    const noStore = createChatService({ strategies: new Map([["react", strategy]]), conversations });
    const withUser = await noStore.run({ message: "primeira", strategy: "react", reflect: false, userId: "igor" });
    assert.equal(withUser.metrics.recalledMemories, 0);
  } finally {
    conversations.close();
    memories.close();
  }
});

test("a recall failure is logged and the turn still answers without memory", async () => {
  const strategy = capturingStrategy();
  const conversations = new SqliteConversationStore(":memory:");
  const memories = new SqliteMemoryStore(":memory:", {
    async embed() {
      throw new Error("model unavailable");
    },
  });
  const chat = createChatService({ strategies: new Map([["react", strategy]]), conversations, memories });
  const originalError = console.error;
  const logged: unknown[][] = [];
  console.error = (...args: unknown[]) => {
    logged.push(args);
  };
  try {
    const result = await chat.run({ message: "primeira", strategy: "react", reflect: false, userId: "igor" });
    assert.equal(result.metrics.recalledMemories, 0);
    assert.equal(result.answer, "resposta 1");
    assert.equal(strategy.runs[0]?.input, "primeira");
    assert.equal(logged.length, 1);
  } finally {
    console.error = originalError;
    conversations.close();
    memories.close();
  }
});

test("with userId the strategy receives only forget_preference, bound to that user", async () => {
  const strategy = capturingStrategy();
  const conversations = new SqliteConversationStore(":memory:");
  const memories = new SqliteMemoryStore(":memory:", createFakeEmbedder());
  const chat = createChatService({ strategies: new Map([["react", strategy]]), conversations, memories });
  try {
    const fact = "O usuário se chama Igor";
    await memories.remember("igor", fact);
    await memories.remember("outra", fact);

    await chat.run({ message: "esqueça meu nome", strategy: "react", reflect: false, userId: "igor" });
    const tools = strategy.runs[0]?.context?.extraTools ?? [];
    assert.deepEqual(tools.map((tool) => tool.name), ["forget_preference"]);

    await tools[0]?.invoke({ preference: fact });
    assert.equal((await memories.recall("igor", fact)).length, 0);
    assert.equal((await memories.recall("outra", fact)).length, 1);
  } finally {
    conversations.close();
    memories.close();
  }
});

// --- 011: learning reflector --------------------------------------------------------------

interface ScheduledReflection {
  userId: string;
  message: string;
}

/** Fake reflector: records schedule() calls; its background work stays pending until released. */
function deferredReflector(options: { throwOnSchedule?: boolean } = {}) {
  const scheduled: ScheduledReflection[] = [];
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reflector: LearningReflector = {
    async reflect() {
      await pending;
      return "none";
    },
    schedule(userId, message) {
      if (options.throwOnSchedule) {
        throw new Error("reflector exploded");
      }
      scheduled.push({ userId, message });
      void pending;
    },
    async drain() {
      await pending;
    },
  };
  return { reflector, scheduled, release };
}

function memoryChat(strategy: ReasoningStrategy, reflector: LearningReflector, withMemories = true) {
  const conversations = new SqliteConversationStore(":memory:");
  const memories = withMemories ? new SqliteMemoryStore(":memory:", createFakeEmbedder()) : undefined;
  const chat = createChatService({
    strategies: new Map([["react", strategy]]),
    conversations,
    ...(memories ? { memories } : {}),
    reflector,
  });
  return {
    chat,
    close() {
      conversations.close();
      memories?.close();
    },
  };
}

test("a successful turn with userId schedules a reflection on the raw user message", async () => {
  const { reflector, scheduled, release } = deferredReflector();
  const { chat, close } = memoryChat(capturingStrategy(), reflector);
  try {
    await chat.run({ message: "me chame de Igor", strategy: "react", reflect: false, userId: "igor" });
    assert.deepEqual(scheduled, [{ userId: "igor", message: "me chame de Igor" }]);
  } finally {
    release();
    close();
  }
});

test("the response does not wait for a reflection that is still pending", async () => {
  const { reflector, release } = deferredReflector();
  const withReflector = memoryChat(capturingStrategy(), reflector);
  const withoutReflector = memoryChat(capturingStrategy(), deferredReflector().reflector);
  try {
    // The reflector's work never settles until release(); run() must resolve regardless.
    const result = await withReflector.chat.run({ message: "prefiro respostas curtas", strategy: "react", reflect: false, userId: "igor" });
    const baseline = await withoutReflector.chat.run({ message: "prefiro respostas curtas", strategy: "react", reflect: false, userId: "igor" });
    assert.equal(result.answer, baseline.answer);
    assert.deepEqual(result.metrics, { ...baseline.metrics, latencyMs: result.metrics.latencyMs });
  } finally {
    release();
    withReflector.close();
    withoutReflector.close();
  }
});

test("no reflection is scheduled without userId, without memories, or for failed and aborted turns", async () => {
  const cases: Array<{ label: string; run: (chat: ReturnType<typeof memoryChat>["chat"]) => Promise<unknown>; strategy?: ReasoningStrategy; withMemories?: boolean }> = [
    { label: "no userId", run: (chat) => chat.run({ message: "x", strategy: "react", reflect: false }) },
    { label: "no memories", withMemories: false, run: (chat) => chat.run({ message: "x", strategy: "react", reflect: false, userId: "igor" }) },
    {
      label: "strategy fails",
      strategy: recordingStrategy({ fail: true }),
      run: (chat) => chat.run({ message: "x", strategy: "react", reflect: false, userId: "igor" }).catch(() => undefined),
    },
    {
      label: "aborted turn",
      strategy: recordingStrategy({ delayMs: 20 }),
      run: (chat) => {
        const controller = new AbortController();
        const pending = chat.run({ message: "x", strategy: "react", reflect: false, userId: "igor" }, { signal: controller.signal });
        controller.abort();
        return pending.catch(() => undefined);
      },
    },
  ];
  for (const testCase of cases) {
    const { reflector, scheduled, release } = deferredReflector();
    const { chat, close } = memoryChat(testCase.strategy ?? capturingStrategy(), reflector, testCase.withMemories ?? true);
    try {
      await testCase.run(chat);
      assert.deepEqual(scheduled, [], testCase.label);
    } finally {
      release();
      close();
    }
  }
});

test("a reflector that throws while scheduling never changes the turn result", async () => {
  const { reflector } = deferredReflector({ throwOnSchedule: true });
  const throwing = memoryChat(capturingStrategy(), reflector);
  const baseline = memoryChat(capturingStrategy(), deferredReflector().reflector);
  const originalError = console.error;
  console.error = () => {};
  try {
    const result = await throwing.chat.run({ message: "prefiro respostas curtas", strategy: "react", reflect: false, userId: "igor" });
    const expected = await baseline.chat.run({ message: "prefiro respostas curtas", strategy: "react", reflect: false, userId: "igor" });
    assert.equal(result.answer, expected.answer);
    assert.equal(result.metrics.recalledMemories, expected.metrics.recalledMemories);
  } finally {
    console.error = originalError;
    throwing.close();
    baseline.close();
  }
});

test("a turn in which the assistant used forget_preference never schedules a reflection", async () => {
  const { reflector, scheduled, release } = deferredReflector();
  const forgettingStrategy: ReasoningStrategy = {
    name: "react",
    async run() {
      return {
        answer: "Removido.",
        trace: [
          { type: "action" as const, tool: "forget_preference", args: { preference: "O usuário prefere respostas curtas" } },
          { type: "observation" as const, content: '{"removed":true}' },
          { type: "answer" as const, content: "Removido." },
        ],
        metrics: { llmCalls: 2, latencyMs: 1 },
      };
    },
  };
  const { chat, close } = memoryChat(forgettingStrategy, reflector);
  try {
    await chat.run({ message: "tire isso da memória: prefiro respostas curtas", strategy: "react", reflect: false, userId: "igor" });
    assert.deepEqual(scheduled, []);
  } finally {
    release();
    close();
  }
});

// --- 012: context token metrics -------------------------------------------------------------

/** Answers once with the given strategy metrics and records its input. */
function metricsStrategy(metrics: ReasoningResult["metrics"]): ReasoningStrategy & { inputs: string[] } {
  const inputs: string[] = [];
  return {
    name: "react",
    inputs,
    async run(input: ReasoningInput) {
      inputs.push(input.input);
      return { answer: "ok", trace: [{ type: "answer" as const, content: "ok" }], metrics: { ...metrics } };
    },
  };
}

test("the turn reports the strategy's real promptTokens", async () => {
  const { chat, conversations } = setup(
    metricsStrategy({ llmCalls: 2, latencyMs: 1, promptTokens: 123 }) as FakeStrategy,
  );
  try {
    const result = await chat.run({ message: "oi", strategy: "react", reflect: false });
    assert.equal(result.metrics.promptTokens, 123);
    assert.equal(result.metrics.llmCalls, 2);
    assert.equal(result.metrics.historyMessages, 0);
    assert.equal(result.metrics.recalledMemories, 0);
  } finally {
    conversations.close();
  }
});

test("promptTokens is null when the strategy reports none", async () => {
  const { chat, conversations } = setup(recordingStrategy());
  try {
    const result = await chat.run({ message: "oi", strategy: "react", reflect: false });
    assert.equal(result.metrics.promptTokens, null);
    assert.equal(result.metrics.llmCalls, 1);
  } finally {
    conversations.close();
  }
});

test("contextBreakdown estimates each assembled block and totals them", async () => {
  const strategy = metricsStrategy({
    llmCalls: 1,
    latencyMs: 1,
    promptTokens: 400,
    firstCallEstimate: { instructions: 10, tools: 20 },
  });
  const conversations = new SqliteConversationStore(":memory:");
  const memories = new SqliteMemoryStore(":memory:", memoryEmbedder());
  const chat = createChatService({ strategies: new Map([["react", strategy]]), conversations, memories });
  try {
    await memories.remember("igor", "F");
    const conversationId = await seedConversation(conversations, 2);
    const history = await conversations.lastMessages(conversationId, HISTORY_LIMIT);
    const message = "e agora?";

    const result = await chat.run({ message, strategy: "react", reflect: false, userId: "igor", conversationId });

    const recalledBlock = formatMemoriesBlock([
      { memory: { id: "x", userId: "igor", fact: "F", createdAt: new Date(0) }, score: 1 },
    ]);
    const expected = {
      method: "chars/4",
      instructions: 10,
      tools: 20,
      memories: estimateTokens(recalledBlock),
      history: estimateTokens(formatHistoryBlock(history)),
      message: estimateTokens(message),
    };
    assert.deepEqual(result.metrics.contextBreakdown, {
      ...expected,
      total: expected.instructions + expected.tools + expected.memories + expected.history + expected.message,
    });
    assert.ok(result.metrics.contextBreakdown.memories > 0);
    assert.ok(result.metrics.contextBreakdown.history > 0);
    assert.equal(result.metrics.promptTokens, 400);
    // The strategy-internal estimate is folded into the breakdown, not exposed separately.
    assert.equal("firstCallEstimate" in result.metrics, false);
  } finally {
    conversations.close();
    memories.close();
  }
});

test("absent sources are 0 and the breakdown is deterministic", async () => {
  const { chat, conversations } = setup(recordingStrategy());
  try {
    const first = await chat.run({ message: "quais alertas?", strategy: "react", reflect: false });
    const second = await chat.run({ message: "quais alertas?", strategy: "react", reflect: false });
    assert.deepEqual(first.metrics.contextBreakdown, {
      method: "chars/4",
      instructions: 0,
      tools: 0,
      memories: 0,
      history: 0,
      message: estimateTokens("quais alertas?"),
      total: estimateTokens("quais alertas?"),
    });
    assert.deepEqual(second.metrics.contextBreakdown, first.metrics.contextBreakdown);
  } finally {
    conversations.close();
  }
});

test("an invalid strategy estimate falls back to 0 and never fails the turn", async () => {
  const { chat, conversations } = setup(
    metricsStrategy({
      llmCalls: 1,
      latencyMs: 1,
      firstCallEstimate: { instructions: Number.NaN, tools: -5 },
    }) as FakeStrategy,
  );
  try {
    const result = await chat.run({ message: "oi", strategy: "react", reflect: false });
    assert.equal(result.answer, "ok");
    assert.equal(result.metrics.contextBreakdown.instructions, 0);
    assert.equal(result.metrics.contextBreakdown.tools, 0);
    assert.equal(result.metrics.contextBreakdown.total, result.metrics.contextBreakdown.message);
  } finally {
    conversations.close();
  }
});
