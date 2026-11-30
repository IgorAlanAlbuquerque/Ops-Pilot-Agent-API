import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import { createFakeSummarizer } from "../agents/fake-summarizer.ts";
import { currentModelCallLog, type FallbackRecord } from "../agents/model-call-log.ts";
import {
  createStrategyRouter,
  NO_ROUTER_REASON,
  ROUTER_FALLBACK_REASON,
} from "../agents/strategy-router.ts";
import {
  formatSummaryBlock,
  RECENT_WINDOW,
  SUMMARY_TOKEN_BUDGET,
} from "../agents/conversation-summary.ts";
import type { HistorySummarizer } from "../agents/history-summarizer.ts";
import type { ConversationStore } from "../models/conversation-store.ts";
import { ConversationNotFoundError, createChatService, type ChatService } from "./chat.ts";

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

test("without a summarizer only the recent window is sent, oldest first", async () => {
  const strategy = recordingStrategy();
  const { chat, conversations } = setup(strategy);
  try {
    assert.equal(RECENT_WINDOW, 8);

    const longId = await seedConversation(conversations, 20);
    const long = await chat.run({ message: "nova", strategy: "react", reflect: false, conversationId: longId });
    const longInput = strategy.inputs[0] ?? "";
    assert.equal(long.metrics.historyMessages, 8);
    assert.ok(longInput.includes(": m13\n") && longInput.includes(": m20\n"));
    assert.ok(!longInput.includes(": m12\n") && !longInput.includes(": m1\n"));
    assert.ok(longInput.indexOf(": m13\n") < longInput.indexOf(": m20\n"));
    // No summarizer: nothing is summarized and no summary is stored.
    assert.equal(await conversations.summary(longId), null);
    assert.equal(long.metrics.contextBreakdown.summary, 0);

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
    const history = await conversations.lastMessages(conversationId, RECENT_WINDOW);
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
      summary: 0,
      history: estimateTokens(formatHistoryBlock(history)),
      message: estimateTokens(message),
    };
    assert.deepEqual(result.metrics.contextBreakdown, {
      ...expected,
      total:
        expected.instructions +
        expected.tools +
        expected.memories +
        expected.summary +
        expected.history +
        expected.message,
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
      summary: 0,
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

// --- 013: history summarization -----------------------------------------------------------------

function setupWithSummarizer(
  strategy: ReasoningStrategy,
  summarizer: HistorySummarizer,
  conversations = new SqliteConversationStore(":memory:"),
) {
  return {
    chat: createChatService({ strategies: new Map([["react", strategy]]), conversations, summarizer }),
    conversations,
  };
}

/** The history lines of a composed prompt: "Usuário: mN" / "Assistente: mN". */
function historyContents(input: string): string[] {
  return [...input.matchAll(/^(?:Usuário|Assistente): (m\d+)$/gmu)].map((match) => match[1] ?? "");
}

test("a batch that left the window becomes a summary that keeps the early decision", async () => {
  const strategy = recordingStrategy();
  const fake = createFakeSummarizer();
  const { chat, conversations } = setupWithSummarizer(strategy, fake);
  try {
    const { id: conversationId } = await conversations.create();
    await conversations.append(conversationId, { role: "user", content: "decisão: congelar deploys" });
    for (let index = 2; index <= 16; index += 1) {
      await conversations.append(conversationId, {
        role: index % 2 === 1 ? "user" : "assistant",
        content: `m${index}`,
      });
    }

    const result = await chat.run({
      message: "o que já decidimos?",
      strategy: "react",
      reflect: false,
      conversationId,
    });

    // One call, with the oldest 8 messages and no previous summary.
    assert.equal(fake.calls.length, 1);
    assert.equal(fake.calls[0]?.previous, null);
    assert.equal(fake.calls[0]?.messages.length, 8);
    assert.equal(fake.calls[0]?.messages[0]?.content, "decisão: congelar deploys");
    assert.equal(fake.calls[0]?.messages[7]?.content, "m8");

    // Stored, covering the oldest 8 messages.
    const stored = await conversations.summary(conversationId);
    assert.equal(stored?.coveredCount, 8);
    assert.ok(stored?.content.includes("congelar deploys"));

    // The decision reaches the context through the summary (SC-003); only m9..m16 stay verbatim.
    const input = strategy.inputs[0] ?? "";
    assert.ok(input.includes("congelar deploys"));
    assert.ok(input.includes(formatSummaryBlock(stored?.content ?? "")));
    assert.deepEqual(historyContents(input), ["m9", "m10", "m11", "m12", "m13", "m14", "m15", "m16"]);
    assert.equal(result.metrics.historyMessages, 8);
  } finally {
    conversations.close();
  }
});

test("a conversation below the threshold is never summarized", async () => {
  const strategy = recordingStrategy();
  const fake = createFakeSummarizer();
  const { chat, conversations } = setupWithSummarizer(strategy, fake);
  try {
    for (const count of [5, 15]) {
      const conversationId = await seedConversation(conversations, count);
      const result = await chat.run({ message: "e agora?", strategy: "react", reflect: false, conversationId });

      assert.equal(fake.calls.length, 0, `count ${count}`);
      assert.equal(await conversations.summary(conversationId), null, `count ${count}`);
      assert.equal(result.metrics.contextBreakdown.summary, 0, `count ${count}`);
      assert.equal(result.metrics.historyMessages, count, `count ${count}`);
      // Every stored message is still verbatim (clarification Q1 → A).
      assert.equal(historyContents(strategy.inputs.at(-1) ?? "").length, count, `count ${count}`);
    }
  } finally {
    conversations.close();
  }
});

test("the context order is memories, then summary, then history, then the new message", async () => {
  const strategy = recordingStrategy();
  const fake = createFakeSummarizer({ respond: () => "RESUMO-MESCLADO" });
  const conversations = new SqliteConversationStore(":memory:");
  const memories = new SqliteMemoryStore(":memory:", memoryEmbedder());
  const chat = createChatService({
    strategies: new Map([["react", strategy]]),
    conversations,
    memories,
    summarizer: fake,
  });
  try {
    await memories.remember("igor", "F");
    const conversationId = await seedConversation(conversations, 16);

    await chat.run({ message: "e agora?", strategy: "react", reflect: false, userId: "igor", conversationId });

    const input = strategy.inputs[0] ?? "";
    const positions = [
      input.indexOf("F"),
      input.indexOf("RESUMO-MESCLADO"),
      input.indexOf("m9"),
      input.lastIndexOf("e agora?"),
    ];
    assert.ok(positions.every((position) => position >= 0), `all blocks present: ${positions.join()}`);
    assert.deepEqual([...positions].sort((a, b) => a - b), positions, "memories → summary → history → message");
  } finally {
    conversations.close();
    memories.close();
  }
});

test("contextBreakdown.summary estimates the summary block and is part of the total", async () => {
  const strategy = metricsStrategy({ llmCalls: 1, latencyMs: 1, promptTokens: 400 });
  const fake = createFakeSummarizer({ respond: () => "Decisões: congelar deploys; Pendências: provedor." });
  const { chat, conversations } = setupWithSummarizer(strategy, fake);
  try {
    const conversationId = await seedConversation(conversations, 16);
    const result = await chat.run({ message: "e agora?", strategy: "react", reflect: false, conversationId });

    const stored = await conversations.summary(conversationId);
    const breakdown = result.metrics.contextBreakdown;
    assert.equal(breakdown.summary, estimateTokens(formatSummaryBlock(stored?.content ?? null)));
    assert.ok(breakdown.summary > 0);
    assert.equal(
      breakdown.total,
      breakdown.instructions +
        breakdown.tools +
        breakdown.memories +
        breakdown.summary +
        breakdown.history +
        breakdown.message,
    );
    // Only the strategy's own first call is the real count (feature 012 is unchanged).
    assert.equal(result.metrics.promptTokens, 400);
  } finally {
    conversations.close();
  }
});

test("a stored summary is reused on later turns without summarizing again", async () => {
  const strategy = recordingStrategy();
  const fake = createFakeSummarizer({ respond: () => "RESUMO" });
  const { chat, conversations } = setupWithSummarizer(strategy, fake);
  try {
    const conversationId = await seedConversation(conversations, 16);
    await chat.run({ message: "primeira", strategy: "react", reflect: false, conversationId });
    assert.equal(fake.calls.length, 1);

    const second = await chat.run({ message: "segunda", strategy: "react", reflect: false, conversationId });

    // The first turn stored 2 more messages: 10 unsummarized, still below window + batch.
    assert.equal(fake.calls.length, 1);
    assert.equal(second.metrics.historyMessages, 10);
    assert.ok((strategy.inputs[1] ?? "").includes("RESUMO"));
    assert.ok(second.metrics.contextBreakdown.summary > 0);
    assert.equal((await conversations.summary(conversationId))?.coveredCount, 8);
  } finally {
    conversations.close();
  }
});

test("an over-budget summary is cut to the budget before it is stored", async () => {
  const strategy = recordingStrategy();
  const fake = createFakeSummarizer({ respond: () => "palavra ".repeat(400) });
  const { chat, conversations } = setupWithSummarizer(strategy, fake);
  try {
    const conversationId = await seedConversation(conversations, 16);
    await chat.run({ message: "e agora?", strategy: "react", reflect: false, conversationId });

    const stored = await conversations.summary(conversationId);
    assert.ok(stored !== null);
    assert.ok(estimateTokens(stored.content) <= SUMMARY_TOKEN_BUDGET);
    assert.ok(stored.content.endsWith("…"));
  } finally {
    conversations.close();
  }
});

// --- 013 US2: cadence, event, failures ----------------------------------------------------------

/** The summarize event of a turn, if the turn produced one. */
function summarizeEvent(result: Awaited<ReturnType<ChatService["run"]>>) {
  return result.trace.find((event) => event.type === "summarize");
}

test("30 turns summarize only when a batch of 8 leaves the window", async () => {
  const strategy = recordingStrategy();
  const fake = createFakeSummarizer({ respond: (input) => `resumo após ${input.messages.length}` });
  const { chat, conversations } = setupWithSummarizer(strategy, fake);
  try {
    const { id: conversationId } = await conversations.create();
    const batchTurns: number[] = [];
    const historySizes: number[] = [];

    for (let turn = 1; turn <= 30; turn += 1) {
      const callsBefore = fake.calls.length;
      const storedBefore = (await conversations.messagesAfter(conversationId, 0)).length;
      const result = await chat.run({
        message: `pergunta ${turn}`,
        strategy: "react",
        reflect: false,
        conversationId,
      });
      historySizes.push(result.metrics.historyMessages);
      const event = summarizeEvent(result);
      if (fake.calls.length > callsBefore) {
        batchTurns.push(turn);
        assert.ok(event !== undefined, `turn ${turn} has a summarize event`);
      } else {
        assert.equal(event, undefined, `turn ${turn} has no summarize event`);
      }

      // Partition (SC-004): everything stored before the turn is either summarized or verbatim.
      const covered = (await conversations.summary(conversationId))?.coveredCount ?? 0;
      assert.equal(covered + result.metrics.historyMessages, storedBefore, `turn ${turn} partition`);
    }

    // SC-001: 6 calls, on the turns where a full batch has left the window.
    assert.deepEqual(batchTurns, [9, 13, 17, 21, 25, 29]);
    assert.equal(fake.calls.length, 6);
    assert.deepEqual(historySizes.slice(0, 10), [0, 2, 4, 6, 8, 10, 12, 14, 8, 10]);
    assert.ok(historySizes.every((size) => size <= 15), "the verbatim window never exceeds 15");
    assert.equal((await conversations.summary(conversationId))?.coveredCount, 48);
  } finally {
    conversations.close();
  }
});

test("each batch merges the previous summary with the next 8 messages", async () => {
  const strategy = recordingStrategy();
  const fake = createFakeSummarizer();
  const { chat, conversations } = setupWithSummarizer(strategy, fake);
  try {
    const conversationId = await seedConversation(conversations, 32);

    const first = await chat.run({ message: "t1", strategy: "react", reflect: false, conversationId });
    const second = await chat.run({ message: "t2", strategy: "react", reflect: false, conversationId });

    assert.equal(fake.calls.length, 2);
    // FR-004: the second call receives the stored summary and the next batch.
    assert.equal(fake.calls[0]?.previous, null);
    assert.deepEqual(
      fake.calls[0]?.messages.map((message) => message.content),
      ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8"],
    );
    assert.equal(fake.calls[1]?.previous, summarizeEvent(first)?.content);
    assert.deepEqual(
      fake.calls[1]?.messages.map((message) => message.content),
      ["m9", "m10", "m11", "m12", "m13", "m14", "m15", "m16"],
    );

    // The merged summary still carries the first batch, and covers 16 messages.
    const stored = await conversations.summary(conversationId);
    assert.equal(stored?.coveredCount, 16);
    assert.ok(stored?.content.includes("m1"));
    assert.ok(stored?.content.includes("m16"));
    assert.equal(summarizeEvent(second)?.coveredMessages, 16);
  } finally {
    conversations.close();
  }
});

test("the summarize event is first in the trace and reports the stored summary", async () => {
  const strategy = recordingStrategy();
  const fake = createFakeSummarizer({ respond: () => "Decisões: congelar deploys." });
  const { chat, conversations } = setupWithSummarizer(strategy, fake);
  try {
    const conversationId = await seedConversation(conversations, 16);
    const result = await chat.run({ message: "e agora?", strategy: "react", reflect: false, conversationId });

    assert.deepEqual(result.trace[0], {
      type: "summarize",
      node: "context",
      coveredMessages: 8,
      summarizedMessages: 8,
      content: "Decisões: congelar deploys.",
    });
    // The route event follows the summarize event, then the strategy's own trace (feature 015).
    assert.equal(result.trace[1]?.type, "route");
    assert.equal(result.trace[2]?.type, "answer");
    assert.equal(result.trace.filter((event) => event.type === "summarize").length, 1);
    assert.equal(summarizeEvent(result)?.content, (await conversations.summary(conversationId))?.content);
  } finally {
    conversations.close();
  }
});

test("a summarizer call is counted in llmCalls and never in promptTokens", async () => {
  const strategy = metricsStrategy({ llmCalls: 3, latencyMs: 1, promptTokens: 777 });
  const fake = createFakeSummarizer();
  const { chat, conversations } = setupWithSummarizer(strategy, fake);
  try {
    const conversationId = await seedConversation(conversations, 16);

    const batchTurn = await chat.run({ message: "t1", strategy: "react", reflect: false, conversationId });
    assert.equal(batchTurn.metrics.llmCalls, 4, "strategy's 3 + 1 summarizer call");
    assert.equal(batchTurn.metrics.promptTokens, 777);

    const plainTurn = await chat.run({ message: "t2", strategy: "react", reflect: false, conversationId });
    assert.equal(plainTurn.metrics.llmCalls, 3, "no summary, no extra call");
    assert.equal(plainTurn.metrics.promptTokens, 777);
  } finally {
    conversations.close();
  }
});

test("an over-budget summary is cut before the event and the store see it", async () => {
  const strategy = recordingStrategy();
  const fake = createFakeSummarizer({ respond: () => "palavra ".repeat(500) });
  const { chat, conversations } = setupWithSummarizer(strategy, fake);
  try {
    const conversationId = await seedConversation(conversations, 16);
    const result = await chat.run({ message: "e agora?", strategy: "react", reflect: false, conversationId });

    const content = summarizeEvent(result)?.content ?? "";
    assert.ok(estimateTokens(content) <= SUMMARY_TOKEN_BUDGET);
    assert.equal(content, (await conversations.summary(conversationId))?.content);
  } finally {
    conversations.close();
  }
});

/** Runs one turn with a summarizer that fails, with console.error captured. */
async function turnWithFailingSummarizer(summarizer: HistorySummarizer) {
  const strategy = recordingStrategy();
  const { chat, conversations } = setupWithSummarizer(strategy, summarizer);
  const logged: unknown[][] = [];
  const originalConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    logged.push(args);
  };
  try {
    const conversationId = await seedConversation(conversations, 16);
    const result = await chat.run({ message: "e agora?", strategy: "react", reflect: false, conversationId });
    return { result, logged, conversationId, conversations, strategy };
  } finally {
    console.error = originalConsoleError;
  }
}

test("a throwing summarizer never fails the turn and keeps every message verbatim", async () => {
  const fake = createFakeSummarizer({ fail: true });
  const { result, logged, conversationId, conversations, strategy } = await turnWithFailingSummarizer(fake);
  try {
    // FR-010, SC-005: the turn succeeds.
    assert.equal(result.answer, "resposta 1");
    assert.equal(summarizeEvent(result), undefined);
    assert.equal(await conversations.summary(conversationId), null);
    // The attempted call is still counted.
    assert.equal(result.metrics.llmCalls, 2);
    // Nothing is lost: all 16 unsummarized messages stay verbatim (FR-001).
    assert.equal(result.metrics.historyMessages, 16);
    assert.equal(historyContents(strategy.inputs[0] ?? "").length, 16);
    assert.equal(result.metrics.contextBreakdown.summary, 0);

    // Logged without conversation content.
    assert.equal(logged.length, 1);
    assert.equal(logged[0]?.[0], "History summarization failed.");
    assert.ok(!JSON.stringify(logged).includes("m1"));
  } finally {
    conversations.close();
  }
});

test("a blank summary is treated as a failure", async () => {
  const fake = createFakeSummarizer({ respond: () => "   " });
  const { result, logged, conversationId, conversations } = await turnWithFailingSummarizer(fake);
  try {
    assert.equal(result.answer, "resposta 1");
    assert.equal(summarizeEvent(result), undefined);
    assert.equal(await conversations.summary(conversationId), null);
    assert.equal(result.metrics.historyMessages, 16);
    assert.equal(logged.length, 1);
  } finally {
    conversations.close();
  }
});

test("a failed batch is retried on a later turn", async () => {
  const strategy = recordingStrategy();
  // Only the first call fails.
  const fake = createFakeSummarizer({ fail: (call) => call === 1 });
  const { chat, conversations } = setupWithSummarizer(strategy, fake);
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    const conversationId = await seedConversation(conversations, 16);
    await chat.run({ message: "t1", strategy: "react", reflect: false, conversationId });
    assert.equal(await conversations.summary(conversationId), null);

    const retry = await chat.run({ message: "t2", strategy: "react", reflect: false, conversationId });

    assert.equal(fake.calls.length, 2);
    // The same oldest 8 messages are summarized.
    assert.deepEqual(
      fake.calls[1]?.messages.map((message) => message.content),
      ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8"],
    );
    assert.equal((await conversations.summary(conversationId))?.coveredCount, 8);
    assert.equal(summarizeEvent(retry)?.coveredMessages, 8);
  } finally {
    console.error = originalConsoleError;
    conversations.close();
  }
});

test("a summary that lost the race is discarded and the newer one is used", async () => {
  const strategy = recordingStrategy();
  const fake = createFakeSummarizer({ respond: () => "RESUMO-PERDIDO" });
  const conversations = new SqliteConversationStore(":memory:");
  const concurrent = {
    content: "RESUMO-VENCEDOR",
    coveredCount: 16,
  };
  // Simulates another turn that saved a newer summary first: the guarded upsert refuses this one.
  const racing: ConversationStore = {
    ...conversations,
    create: () => conversations.create(),
    exists: (id) => conversations.exists(id),
    append: (id, ...messages) => conversations.append(id, ...messages),
    lastMessages: (id, limit) => conversations.lastMessages(id, limit),
    summary: (id) => conversations.summary(id),
    messagesAfter: (id, after) => conversations.messagesAfter(id, after),
    async saveSummary(id, input) {
      const messages = await conversations.messagesAfter(id, 0);
      await conversations.saveSummary(id, {
        ...concurrent,
        coveredUntilMessageId: messages[concurrent.coveredCount - 1]?.id ?? 0,
      });
      return conversations.saveSummary(id, input);
    },
    close: () => conversations.close(),
  };
  const chat = createChatService({
    strategies: new Map([["react", strategy]]),
    conversations: racing,
    summarizer: fake,
  });
  try {
    const conversationId = await seedConversation(conversations, 20);
    const result = await chat.run({ message: "e agora?", strategy: "react", reflect: false, conversationId });

    // The refused summary is not used, and no event claims it.
    assert.equal(summarizeEvent(result), undefined);
    assert.equal((await conversations.summary(conversationId))?.content, "RESUMO-VENCEDOR");
    assert.ok((strategy.inputs[0] ?? "").includes("RESUMO-VENCEDOR"));
    assert.ok(!(strategy.inputs[0] ?? "").includes("RESUMO-PERDIDO"));
    // The reloaded cursor leaves m17..m20 verbatim, so the partition still holds.
    assert.equal(result.metrics.historyMessages, 4);
    assert.deepEqual(historyContents(strategy.inputs[0] ?? ""), ["m17", "m18", "m19", "m20"]);
  } finally {
    conversations.close();
  }
});

// --- 013 US3: summaries survive restarts --------------------------------------------------------

test("a summary stored before a restart is reused without summarizing again", async () => {
  const directory = mkdtempSync(join(tmpdir(), "opspilot-chat-summary-"));
  const path = join(directory, "ops.db");
  try {
    // Before the restart: one batch turn stores a summary.
    const beforeStore = new SqliteConversationStore(path);
    const fakeA = createFakeSummarizer({ respond: () => "Decisões: congelar deploys." });
    const beforeStrategy = recordingStrategy();
    const beforeChat = createChatService({
      strategies: new Map([["react", beforeStrategy]]),
      conversations: beforeStore,
      summarizer: fakeA,
    });
    const conversationId = await seedConversation(beforeStore, 16);
    await beforeChat.run({ message: "t1", strategy: "react", reflect: false, conversationId });
    assert.equal(fakeA.calls.length, 1);
    assert.equal((await beforeStore.summary(conversationId))?.coveredCount, 8);
    beforeStore.close();

    // After the restart: a new store, a new service and a summarizer that must stay untouched.
    const afterStore = new SqliteConversationStore(path);
    const fakeB = createFakeSummarizer({ respond: () => "NUNCA-CHAMADO" });
    const afterStrategy = recordingStrategy();
    const afterChat = createChatService({
      strategies: new Map([["react", afterStrategy]]),
      conversations: afterStore,
      summarizer: fakeB,
    });
    try {
      const result = await afterChat.run({ message: "t2", strategy: "react", reflect: false, conversationId });

      // SC-006: the stored summary is reused, with no summarizer call and no event.
      assert.equal(fakeB.calls.length, 0);
      assert.equal(result.trace.find((event) => event.type === "summarize"), undefined);
      assert.ok((afterStrategy.inputs[0] ?? "").includes("Decisões: congelar deploys."));
      assert.ok(result.metrics.contextBreakdown.summary > 0);
      assert.equal((await afterStore.summary(conversationId))?.coveredCount, 8);
      // The 8 covered messages stay out of the verbatim history; the other 10 are in it.
      assert.equal(result.metrics.historyMessages, 10);
    } finally {
      afterStore.close();
    }
  } finally {
    rmSync(directory, { recursive: true });
  }
});

// --- 014: context builder with per-section budgets ----------------------------------------------

/** A table embedder giving three facts distinct recall scores against the query "pergunta". */
function scoredMemoryEmbedder() {
  return createTableEmbedder({
    FA: angleVector(angleFor(0.9)),
    FB: angleVector(angleFor(0.5)),
    FC: angleVector(angleFor(0.7)),
    pergunta: angleVector(0),
  });
}

function memoryBudgetForOneFact(): number {
  const one = [{ memory: { id: "x", userId: "u", fact: "FA", createdAt: new Date(0) }, score: 0.9 }];
  return estimateTokens(formatMemoriesBlock(one));
}

async function seedLongMessages(conversations: SqliteConversationStore, count: number): Promise<string> {
  const { id } = await conversations.create();
  for (let index = 1; index <= count; index += 1) {
    await conversations.append(id, {
      role: index % 2 === 1 ? "user" : "assistant",
      content: `mensagem longa da conversa numero ${index} com bastante texto para ocupar espaco`,
    });
  }
  return id;
}

test("US1: react, plan-and-execute and reflection all receive the same built, bounded prompt", async () => {
  const budgets = { summary: 30, window: 60, memories: 25 };
  const prompts: string[] = [];
  const configs = [
    { strategy: "react", reflect: false },
    { strategy: "plan-and-execute", reflect: false },
    { strategy: "react", reflect: true },
  ];
  for (const config of configs) {
    const sReact = capturingStrategy();
    const sPlan = capturingStrategy();
    const conversations = new SqliteConversationStore(":memory:");
    const memories = new SqliteMemoryStore(":memory:", memoryEmbedder());
    const chat = createChatService({
      strategies: new Map([["react", sReact], ["plan-and-execute", sPlan]]),
      conversations,
      memories,
      contextBudgets: budgets,
      reflectionOptions: {
        modelFactory: () => new FakeListChatModel({ responses: [JSON.stringify({ approved: true, feedback: "" })] }),
      },
    });
    try {
      await memories.remember("igor", "F");
      const id = await seedLongMessages(conversations, 12);
      const result = await chat.run({
        message: "qual o meu nome?",
        strategy: config.strategy,
        reflect: config.reflect,
        conversationId: id,
        userId: "igor",
      });
      const used = config.strategy === "react" ? sReact : sPlan;
      prompts.push(used.runs[0]!.input);
      assert.ok(result.metrics.contextBreakdown.history <= 60);
      assert.ok(result.metrics.contextBreakdown.summary <= 30);
      assert.ok(result.metrics.contextBreakdown.memories <= 25);
      assert.equal(result.metrics.recalledMemories, 1);
    } finally {
      conversations.close();
      memories.close();
    }
  }
  assert.equal(prompts[0], prompts[1]);
  assert.equal(prompts[1], prompts[2]);
  assert.ok(prompts[0]!.endsWith("qual o meu nome?"));
});

test("US1: with no contextBudgets the defaults apply and a short turn is not cut", async () => {
  const strategy = recordingStrategy();
  const { chat, conversations } = setup(strategy);
  try {
    const id = await seedConversation(conversations, 4);
    const result = await chat.run({ message: "nova", strategy: "react", reflect: false, conversationId: id });
    assert.deepEqual(result.metrics.contextTrim, {
      historyMessagesDropped: 0,
      memoriesDropped: 0,
      summaryTruncated: false,
    });
    assert.equal(result.metrics.historyMessages, 4);
  } finally {
    conversations.close();
  }
});

test("US2: the window limit keeps only the newest messages", async () => {
  const strategy = recordingStrategy();
  const conversations = new SqliteConversationStore(":memory:");
  const id = await seedConversation(conversations, 8);
  const stored = await conversations.messagesAfter(id, 0);
  const lastTwo = stored.slice(-2);
  const windowBudget = estimateTokens(formatHistoryBlock(lastTwo));
  const chat = createChatService({
    strategies: new Map([["react", strategy]]),
    conversations,
    contextBudgets: { summary: 10_000, window: windowBudget, memories: 10_000 },
  });
  try {
    const result = await chat.run({ message: "nova", strategy: "react", reflect: false, conversationId: id });
    assert.equal(result.metrics.historyMessages, 2);
    const input = strategy.inputs[0] ?? "";
    assert.deepEqual(historyContents(input), ["m7", "m8"]);
  } finally {
    conversations.close();
  }
});

test("US2: the memory limit keeps only the best-scoring fact", async () => {
  const strategy = capturingStrategy();
  const conversations = new SqliteConversationStore(":memory:");
  const memories = new SqliteMemoryStore(":memory:", scoredMemoryEmbedder());
  const chat = createChatService({
    strategies: new Map([["react", strategy]]),
    conversations,
    memories,
    contextBudgets: { summary: 10_000, window: 10_000, memories: memoryBudgetForOneFact() },
  });
  try {
    await memories.remember("igor", "FA");
    await memories.remember("igor", "FB");
    await memories.remember("igor", "FC");
    const result = await chat.run({ message: "pergunta", strategy: "react", reflect: false, userId: "igor" });
    assert.equal(result.metrics.recalledMemories, 1);
    const input = strategy.runs[0]?.input ?? "";
    assert.ok(input.includes("- FA"));
    assert.ok(!input.includes("- FB") && !input.includes("- FC"));
  } finally {
    conversations.close();
    memories.close();
  }
});

test("US2: a tiny window limit does not change the summarization schedule or stored messages", async () => {
  const strategy = recordingStrategy();
  const fake = createFakeSummarizer({ respond: (input) => `resumo apos ${input.messages.length}` });
  const conversations = new SqliteConversationStore(":memory:");
  const chat = createChatService({
    strategies: new Map([["react", strategy]]),
    conversations,
    summarizer: fake,
    contextBudgets: { summary: 20, window: 30, memories: 20 },
  });
  try {
    const { id } = await conversations.create();
    const batchTurns: number[] = [];
    for (let turn = 1; turn <= 30; turn += 1) {
      const before = fake.calls.length;
      await chat.run({ message: `pergunta ${turn}`, strategy: "react", reflect: false, conversationId: id });
      if (fake.calls.length > before) {
        batchTurns.push(turn);
      }
    }
    assert.deepEqual(batchTurns, [9, 13, 17, 21, 25, 29]);
    assert.equal(fake.calls.length, 6);
    assert.equal((await conversations.summary(id))?.coveredCount, 48);
    assert.equal((await conversations.messagesAfter(id, 0)).length, 60);
  } finally {
    conversations.close();
  }
});

test("US2: a low summary limit never changes the stored summary", async () => {
  const strategy = recordingStrategy();
  const fake = createFakeSummarizer();
  const conversations = new SqliteConversationStore(":memory:");
  const chat = createChatService({
    strategies: new Map([["react", strategy]]),
    conversations,
    summarizer: fake,
    contextBudgets: { summary: 10, window: 10_000, memories: 10_000 },
  });
  try {
    const { id } = await conversations.create();
    await conversations.append(id, { role: "user", content: "decisao: congelar deploys" });
    for (let index = 2; index <= 16; index += 1) {
      await conversations.append(id, { role: index % 2 === 1 ? "user" : "assistant", content: `m${index}` });
    }
    const result = await chat.run({ message: "o que ja decidimos?", strategy: "react", reflect: false, conversationId: id });
    assert.equal(result.metrics.contextTrim.summaryTruncated, true);
    const stored = await conversations.summary(id);
    assert.ok(stored?.content.includes("congelar deploys"));
  } finally {
    conversations.close();
  }
});

test("US3: contextTrim reports dropped messages, dropped memories and a shortened summary", async () => {
  const strategy = capturingStrategy();
  const conversations = new SqliteConversationStore(":memory:");
  const memories = new SqliteMemoryStore(":memory:", scoredMemoryEmbedder());
  const fake = createFakeSummarizer();
  const chat = createChatService({
    strategies: new Map([["react", strategy]]),
    conversations,
    memories,
    summarizer: fake,
    contextBudgets: { summary: 10, window: 40, memories: memoryBudgetForOneFact() },
  });
  try {
    await memories.remember("igor", "FA");
    await memories.remember("igor", "FB");
    await memories.remember("igor", "FC");
    const { id } = await conversations.create();
    await conversations.append(id, { role: "user", content: "decisao: congelar deploys" });
    for (let index = 2; index <= 16; index += 1) {
      await conversations.append(id, { role: index % 2 === 1 ? "user" : "assistant", content: `conteudo da mensagem ${index}` });
    }
    const result = await chat.run({ message: "pergunta", strategy: "react", reflect: false, conversationId: id, userId: "igor" });
    assert.ok(result.metrics.contextTrim.historyMessagesDropped > 0);
    assert.ok(result.metrics.contextTrim.memoriesDropped > 0);
    assert.equal(result.metrics.contextTrim.summaryTruncated, true);
    assert.equal(result.metrics.historyMessages + result.metrics.contextTrim.historyMessagesDropped, 8);
  } finally {
    conversations.close();
    memories.close();
  }
});

// --- 015: unified production graph with strategy router -----------------------------------------

/** A router whose single structured-output call returns the scripted route and reason. */
function routerReturning(route: string, reason: string) {
  return createStrategyRouter({
    modelFactory: () => new FakeListChatModel({ responses: [JSON.stringify({ route, reason })] }),
  });
}

test("015: with no strategy the router chooses, and its event leads the trace", async () => {
  const strategy = recordingStrategy();
  const conversations = new SqliteConversationStore(":memory:");
  const chat = createChatService({
    strategies: new Map([["react", strategy]]),
    conversations,
    router: routerReturning("react", "Single lookup."),
  });
  try {
    const result = await chat.run({ message: "liste os alertas", reflect: false });
    assert.deepEqual(result.trace[0], {
      type: "route",
      node: "router",
      route: "react",
      reason: "Single lookup.",
      override: false,
    });
    // Strategy's one call plus the router's one call.
    assert.equal(result.metrics.llmCalls, 2);
    assert.equal(result.trace.at(-1)?.node, "react");
  } finally {
    conversations.close();
  }
});

test("015: a request that names a strategy overrides the router with no model call", async () => {
  const strategy = recordingStrategy();
  const conversations = new SqliteConversationStore(":memory:");
  let routerCalls = 0;
  const chat = createChatService({
    strategies: new Map([["react", strategy]]),
    conversations,
    router: {
      async route() {
        routerCalls += 1;
        return { route: "react" as const, reason: "x", llmCalls: 1 };
      },
    },
  });
  try {
    const result = await chat.run({ message: "oi", strategy: "react", reflect: false });
    assert.equal(routerCalls, 0);
    assert.equal(result.metrics.llmCalls, 1);
    const routeEvent = result.trace.find((event) => event.type === "route");
    assert.equal(routeEvent?.type === "route" ? routeEvent.override : null, true);
  } finally {
    conversations.close();
  }
});

test("015: a router failure falls back to react without failing the turn", async () => {
  const strategy = recordingStrategy();
  const conversations = new SqliteConversationStore(":memory:");
  const originalConsoleError = console.error;
  console.error = () => {};
  const chat = createChatService({
    strategies: new Map([["react", strategy]]),
    conversations,
    // An empty response list makes the model throw, so the router falls back.
    router: createStrategyRouter({ modelFactory: () => new FakeListChatModel({ responses: [] }) }),
  });
  try {
    const result = await chat.run({ message: "oi", reflect: false });
    const routeEvent = result.trace.find((event) => event.type === "route");
    assert.equal(routeEvent?.type === "route" ? routeEvent.route : null, "react");
    assert.equal(routeEvent?.type === "route" ? routeEvent.reason : null, ROUTER_FALLBACK_REASON);
    assert.equal(result.answer, "resposta 1");
  } finally {
    console.error = originalConsoleError;
    conversations.close();
  }
});

test("015: with no router configured the turn routes to react", async () => {
  const strategy = recordingStrategy();
  const conversations = new SqliteConversationStore(":memory:");
  const chat = createChatService({ strategies: new Map([["react", strategy]]), conversations });
  try {
    const result = await chat.run({ message: "oi", reflect: false });
    const routeEvent = result.trace.find((event) => event.type === "route");
    assert.equal(routeEvent?.type === "route" ? routeEvent.reason : null, NO_ROUTER_REASON);
    assert.equal(result.metrics.llmCalls, 1);
  } finally {
    conversations.close();
  }
});

test("015: every trace event of a routed turn carries a node, in order context then router then strategy", async () => {
  const strategy = recordingStrategy();
  const fake = createFakeSummarizer({ respond: () => "resumo do plantao" });
  const conversations = new SqliteConversationStore(":memory:");
  const chat = createChatService({
    strategies: new Map([["react", strategy]]),
    conversations,
    summarizer: fake,
    router: routerReturning("react", "Single lookup."),
  });
  try {
    const { id } = await conversations.create();
    for (let index = 1; index <= 16; index += 1) {
      await conversations.append(id, { role: index % 2 === 1 ? "user" : "assistant", content: `m${index}` });
    }
    const result = await chat.run({ message: "e agora?", reflect: false, conversationId: id });
    assert.equal(result.trace[0]?.type, "summarize");
    assert.equal(result.trace[0]?.node, "context");
    assert.equal(result.trace[1]?.type, "route");
    assert.equal(result.trace[1]?.node, "router");
    for (const event of result.trace) {
      assert.ok(["context", "router", "react"].includes(event.node));
    }
  } finally {
    conversations.close();
  }
});

// --- feature 016: modelUsed and fallback events through the service -----------

const CHAT_FALLBACK: FallbackRecord = {
  from: "primary/x",
  to: "reserve/y",
  reason: "server_error",
  attempts: 2,
  succeeded: true,
};

test("metrics.modelUsed and a fallback event flow through from a reserve takeover", async () => {
  const strategy: ReasoningStrategy = {
    name: "react",
    async run(): Promise<ReasoningResult> {
      const log = currentModelCallLog();
      log?.recordFallback(CHAT_FALLBACK);
      log?.recordServed("reserve/y");
      return {
        answer: "ok",
        trace: [{ type: "answer", content: "ok" }],
        metrics: { llmCalls: 1, latencyMs: 1 },
      };
    },
  };
  const conversations = new SqliteConversationStore(":memory:");
  const chat = createChatService({ strategies: new Map([["react", strategy]]), conversations });
  try {
    const result = await chat.run({ message: "hi", strategy: "react", reflect: false });
    assert.equal(result.metrics.modelUsed, "reserve/y");
    const fallback = result.trace.find((event) => event.type === "fallback");
    assert.ok(fallback);
    assert.equal(fallback.node, "react");
    assert.equal(fallback.type === "fallback" ? fallback.to : "", "reserve/y");
  } finally {
    conversations.close();
  }
});

test("metrics.modelUsed is null when the strategy records no served model", async () => {
  const strategy = recordingStrategy();
  const { chat, conversations } = setup(strategy);
  try {
    const result = await chat.run({ message: "hi", strategy: "react", reflect: false });
    assert.equal(result.metrics.modelUsed, null);
    assert.ok(!result.trace.some((event) => event.type === "fallback"));
  } finally {
    conversations.close();
  }
});
