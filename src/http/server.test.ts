import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import type { Express } from "express";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import { angleFor, angleVector, createTableEmbedder } from "../memory/fake-embedder.ts";
import { SqliteMemoryStore } from "../memory/memory-store.ts";
import {
  ConversationNotFoundError,
  createChatService,
  ModelUnavailableError,
  UnknownStrategyError,
} from "../services/chat.ts";
import { StructuredOutputError } from "../agents/structured-output.ts";
import { createStrategyRouter, NO_ROUTER_REASON } from "../agents/strategy-router.ts";
import { SqliteConversationStore } from "../store/sqlite-conversation-store.ts";
import type { ReasoningResult, ReasoningStrategy } from "../agents/types.ts";
import { createChatApp, findModelUnavailable } from "./server.ts";

const fakeResult: ReasoningResult = {
  answer: "The fake strategy completed.",
  trace: [{ type: "answer", content: "The fake strategy completed." }],
  metrics: { llmCalls: 1, latencyMs: 5 },
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Throwaway conversation storage: tests never touch data/opspilot.db. */
function memoryConversations(): SqliteConversationStore {
  return new SqliteConversationStore(":memory:");
}

interface RunningServer {
  server: ReturnType<typeof createServer>;
  url: string;
}

async function listen(app: Express): Promise<RunningServer> {
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    await close(server);
    throw new Error("Test HTTP server did not expose a TCP address.");
  }
  return { server, url: `http://127.0.0.1:${address.port}` };
}

async function close(server: RunningServer["server"]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

async function postChat(url: string, body: unknown): Promise<Response> {
  return fetch(`${url}/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function fakeStrategy(
  name: string,
  calls: Array<{ name: string; input: unknown }>,
): ReasoningStrategy {
  return {
    name,
    async run(input) {
      calls.push({ name, input });
      return {
        ...fakeResult,
        trace: [...fakeResult.trace],
        metrics: { ...fakeResult.metrics },
      };
    },
  };
}

test("POST /chat without a router runs react and returns the strategy result shape", async () => {
  const calls: Array<{ name: string; input: unknown }> = [];
  const strategies = new Map<string, ReasoningStrategy>([
    ["react", fakeStrategy("react", calls)],
    ["plan-and-execute", fakeStrategy("plan-and-execute", calls)],
  ]);
  const app = createChatApp({
    chatService: createChatService({ strategies, conversations: memoryConversations() }),
  });
  const running = await listen(app);

  try {
    const response = await postChat(running.url, { message: "Check alerts" });
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.deepEqual(Object.keys(body), ["conversationId", "answer", "trace", "metrics"]);
    assert.match(body.conversationId, UUID);
    assert.deepEqual(
      { answer: body.answer, trace: body.trace, metrics: body.metrics },
      {
        answer: fakeResult.answer,
        // With no router the turn routes to react (override:false), then the strategy's events,
        // every event tagged with its node (feature 015).
        trace: [
          { type: "route", node: "router", route: "react", reason: NO_ROUTER_REASON, override: false },
          { type: "answer", node: "react", content: "The fake strategy completed." },
        ],
        metrics: {
          ...fakeResult.metrics,
          historyMessages: 0,
          recalledMemories: 0,
          modelUsed: null,
          promptTokens: null,
          // "Check alerts" is 12 characters → 3 estimated tokens; the fake reports no fixed parts.
          contextBreakdown: {
            method: "chars/4",
            instructions: 0,
            tools: 0,
            memories: 0,
            summary: 0,
            history: 0,
            message: 3,
            total: 3,
          },
          contextTrim: {
            historyMessagesDropped: 0,
            memoriesDropped: 0,
            summaryTruncated: false,
          },
        },
      },
    );
    assert.deepEqual(calls, [
      {
        name: "react",
        input: {
          input: "Check alerts",
          maxIterations: 10,
          responseStyle: "structured",
        },
      },
    ]);
  } finally {
    await close(running.server);
  }
});

test("POST /chat invokes a registered strategy by name", async () => {
  const calls: Array<{ name: string; input: unknown }> = [];
  const strategies = new Map<string, ReasoningStrategy>([
    ["react", fakeStrategy("react", calls)],
    ["plan-and-execute", fakeStrategy("plan-and-execute", calls)],
  ]);
  const app = createChatApp({
    chatService: createChatService({ strategies, conversations: memoryConversations() }),
  });
  const running = await listen(app);

  try {
    const response = await postChat(running.url, {
      message: "Inspect resolved alerts",
      strategy: "plan-and-execute",
    });

    assert.equal(response.status, 200);
    assert.deepEqual(calls, [
      {
        name: "plan-and-execute",
        input: {
          input: "Inspect resolved alerts",
          maxIterations: 10,
          responseStyle: "structured",
        },
      },
    ]);
  } finally {
    await close(running.server);
  }
});

test("POST /chat applies Reflection only when requested", async () => {
  const calls: Array<{ name: string; input: unknown }> = [];
  const model = new FakeListChatModel({
    responses: [
      JSON.stringify({
        approved: true,
        feedback: "The answer is supported by the observation.",
      }),
    ],
  });
  let modelFactoryCalls = 0;
  const strategies = new Map<string, ReasoningStrategy>([
    ["react", fakeStrategy("react", calls)],
  ]);
  const app = createChatApp({
    chatService: createChatService({
      strategies,
      conversations: memoryConversations(),
      reflectionOptions: {
        modelFactory: () => {
          modelFactoryCalls += 1;
          return model;
        },
      },
    }),
  });
  const running = await listen(app);

  try {
    const reflectedResponse = await postChat(running.url, {
      message: "Check alerts",
      reflect: true,
    });
    const reflectedBody = (await reflectedResponse.json()) as ReasoningResult;

    assert.equal(reflectedResponse.status, 200);
    assert.equal(modelFactoryCalls, 1);
    assert.equal(reflectedBody.metrics.llmCalls, 2);
    assert.ok(
      reflectedBody.trace.some(
        (event) => event.type === "critique" && event.source === "reflection",
      ),
    );

    const plainResponse = await postChat(running.url, {
      message: "Check alerts",
      reflect: false,
    });

    assert.equal(plainResponse.status, 200);
    assert.equal(modelFactoryCalls, 1);
  } finally {
    await close(running.server);
  }
});

test("POST /chat reflects the default strategy when strategy is omitted", async () => {
  const calls: Array<{ name: string; input: unknown }> = [];
  const model = new FakeListChatModel({
    responses: [
      JSON.stringify({
        approved: true,
        feedback: "The answer is supported.",
      }),
    ],
  });
  const app = createChatApp({
    chatService: createChatService({
      strategies: new Map([["react", fakeStrategy("react", calls)]]),
      conversations: memoryConversations(),
      reflectionOptions: { modelFactory: () => model },
    }),
  });
  const running = await listen(app);

  try {
    const response = await postChat(running.url, {
      message: "Check alerts",
      reflect: true,
    });

    assert.equal(response.status, 200);
    assert.equal(calls[0]?.name, "react");
  } finally {
    await close(running.server);
  }
});

test("POST /chat reports validation, strategy, and timeout errors without a late response", async () => {
  let invocations = 0;
  const strategies = new Map<string, ReasoningStrategy>([
    [
      "react",
      {
        name: "react",
        async run() {
          invocations += 1;
          return fakeResult;
        },
      },
    ],
  ]);
  const app = createChatApp({
    chatService: createChatService({ strategies, conversations: memoryConversations() }),
  });
  const running = await listen(app);

  try {
    const invalid = await postChat(running.url, { message: "   " });
    assert.equal(invalid.status, 400);
    assert.ok(Array.isArray((await invalid.json()).issues));

    const malformed = await fetch(`${running.url}/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    assert.equal(malformed.status, 400);
    assert.ok(Array.isArray((await malformed.json()).issues));

    const invalidReflect = await postChat(running.url, {
      message: "Check alerts",
      reflect: "true",
    });
    assert.equal(invalidReflect.status, 400);
    assert.ok(Array.isArray((await invalidReflect.json()).issues));

    const unknown = await postChat(running.url, {
      message: "Check alerts",
      strategy: "missing",
      reflect: true,
    });
    assert.equal(unknown.status, 422);
    assert.equal(invocations, 0);
    assert.deepEqual(await unknown.json(), {
      error: "Unknown strategy",
      strategy: "missing",
    });
    const emptyStrategy = await postChat(running.url, {
      message: "Check alerts",
      strategy: "  ",
    });
    assert.equal(emptyStrategy.status, 422);
  } finally {
    await close(running.server);
  }

  const failedApp = createChatApp({
    chatService: {
      async run() {
        throw new Error("Strategy execution failed.");
      },
    },
  });
  const failedRunning = await listen(failedApp);

  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    const failed = await postChat(failedRunning.url, { message: "Check alerts" });
    assert.equal(failed.status, 500);
    assert.deepEqual(await failed.json(), { error: "Chat processing failed" });
  } finally {
    console.error = originalConsoleError;
    await close(failedRunning.server);
  }

  const invalidOutputApp = createChatApp({
    chatService: {
      async run() {
        return {
          answer: "not a valid result",
          trace: [],
          metrics: { llmCalls: -1, latencyMs: 1 },
        };
      },
    },
  });
  const invalidOutputRunning = await listen(invalidOutputApp);
  console.error = () => {};
  try {
    const invalidOutput = await postChat(invalidOutputRunning.url, {
      message: "Check alerts",
    });
    assert.equal(invalidOutput.status, 500);
    assert.deepEqual(await invalidOutput.json(), {
      error: "Chat processing failed",
    });
  } finally {
    console.error = originalConsoleError;
    await close(invalidOutputRunning.server);
  }

  const lateApp = createChatApp({
    timeoutMs: 5,
    chatService: {
      async run() {
        await new Promise((resolve) => setTimeout(resolve, 25));
        return fakeResult;
      },
    },
  });
  const lateRunning = await listen(lateApp);

  try {
    const response = await postChat(lateRunning.url, { message: "Slow request" });
    assert.equal(response.status, 504);
    assert.deepEqual(await response.json(), { error: "Request timed out" });
    await new Promise((resolve) => setTimeout(resolve, 40));
  } finally {
    await close(lateRunning.server);
  }
});

// --- 009: persistent conversation over HTTP ----------------------------------

test("POST /chat continues a conversation when the returned conversationId is sent back", async () => {
  const calls: Array<{ name: string; input: unknown }> = [];
  const conversations = memoryConversations();
  const app = createChatApp({
    chatService: createChatService({
      strategies: new Map([["react", fakeStrategy("react", calls)]]),
      conversations,
    }),
  });
  const running = await listen(app);

  try {
    const first = await postChat(running.url, { message: "primeira" });
    const firstBody = await first.json();
    assert.equal(first.status, 200);
    assert.match(firstBody.conversationId, UUID);
    assert.equal(firstBody.metrics.historyMessages, 0);

    const second = await postChat(running.url, {
      message: "segunda",
      conversationId: firstBody.conversationId,
    });
    const secondBody = await second.json();
    assert.equal(second.status, 200);
    assert.equal(secondBody.conversationId, firstBody.conversationId);
    assert.equal(secondBody.metrics.historyMessages, 2);
    const secondInput = (calls[1]?.input as { input: string }).input;
    assert.ok(secondInput.includes("Usuário: primeira"));
    assert.ok(secondInput.endsWith("Nova mensagem do usuário:\nsegunda"));
    assert.equal((await conversations.lastMessages(firstBody.conversationId, 12)).length, 4);
  } finally {
    await close(running.server);
    conversations.close();
  }
});

test("POST /chat stores nothing for a turn that exceeds the deadline", async () => {
  const conversations = memoryConversations();
  const { id } = await conversations.create();
  let finished!: () => void;
  const strategyDone = new Promise<void>((resolve) => {
    finished = resolve;
  });
  const slow: ReasoningStrategy = {
    name: "react",
    async run() {
      await new Promise((resolve) => setTimeout(resolve, 120));
      finished();
      return fakeResult;
    },
  };
  const app = createChatApp({
    timeoutMs: 50,
    chatService: createChatService({ strategies: new Map([["react", slow]]), conversations }),
  });
  const running = await listen(app);

  try {
    const response = await postChat(running.url, { message: "lenta", conversationId: id });
    assert.equal(response.status, 504);
    await strategyDone;
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(await conversations.lastMessages(id, 12), []);
  } finally {
    await close(running.server);
    conversations.close();
  }
});

test("POST /chat rejects a malformed conversationId with 400 and an unknown one with 404", async () => {
  const calls: Array<{ name: string; input: unknown }> = [];
  const conversations = memoryConversations();
  const app = createChatApp({
    chatService: createChatService({
      strategies: new Map([["react", fakeStrategy("react", calls)]]),
      conversations,
    }),
  });
  const running = await listen(app);

  try {
    const malformed = await postChat(running.url, { message: "x", conversationId: "not-a-uuid" });
    assert.equal(malformed.status, 400);
    assert.ok(Array.isArray((await malformed.json()).issues));

    const unknownId = globalThis.crypto.randomUUID();
    const unknown = await postChat(running.url, { message: "x", conversationId: unknownId });
    assert.equal(unknown.status, 404);
    assert.deepEqual(await unknown.json(), { error: "Conversation not found", conversationId: unknownId });
    assert.equal(calls.length, 0);
    assert.equal(await conversations.exists(unknownId), false);
  } finally {
    await close(running.server);
    conversations.close();
  }
});

// --- 010: semantic memory over HTTP ---------------------------------------------------------

test("POST /chat validates userId and reports recalledMemories for a user with memories", async () => {
  const calls: Array<{ name: string; input: unknown }> = [];
  const conversations = memoryConversations();
  const memories = new SqliteMemoryStore(
    ":memory:",
    createTableEmbedder({ "qual o meu nome?": angleVector(0), "Meu nome é Igor": angleVector(angleFor(0.8)) }),
  );
  const app = createChatApp({
    chatService: createChatService({
      strategies: new Map([["react", fakeStrategy("react", calls)]]),
      conversations,
      memories,
    }),
  });
  const running = await listen(app);

  try {
    for (const userId of ["", "   ", "x".repeat(129)]) {
      const invalid = await postChat(running.url, { message: "qual o meu nome?", userId });
      assert.equal(invalid.status, 400, `userId ${JSON.stringify(userId).slice(0, 20)}`);
      assert.ok(Array.isArray((await invalid.json()).issues));
    }
    assert.equal(calls.length, 0);

    await memories.remember("igor", "Meu nome é Igor");
    const response = await postChat(running.url, { message: "qual o meu nome?", userId: "igor" });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.metrics.recalledMemories, 1);
    assert.ok((calls[0]?.input as { input: string }).input.includes("Meu nome é Igor"));

    const anonymous = await postChat(running.url, { message: "qual o meu nome?" });
    assert.equal((await anonymous.json()).metrics.recalledMemories, 0);
  } finally {
    await close(running.server);
    conversations.close();
    memories.close();
  }
});

// --- 012: context token metrics -------------------------------------------------------------

function strategyWithMetrics(metrics: ReasoningResult["metrics"]): ReasoningStrategy {
  return {
    name: "react",
    async run() {
      return { ...fakeResult, trace: [...fakeResult.trace], metrics: { ...metrics } };
    },
  };
}

test("POST /chat returns the real promptTokens and accepts null", async () => {
  for (const promptTokens of [42, null]) {
    const conversations = memoryConversations();
    const app = createChatApp({
      chatService: createChatService({
        strategies: new Map([["react", strategyWithMetrics({ llmCalls: 1, latencyMs: 5, promptTokens })]]),
        conversations,
      }),
    });
    const running = await listen(app);
    try {
      const response = await postChat(running.url, { message: "Check alerts" });
      const body = await response.json();
      assert.equal(response.status, 200);
      assert.equal(body.metrics.promptTokens, promptTokens);
      assert.equal(body.metrics.llmCalls, 1);
    } finally {
      await close(running.server);
      conversations.close();
    }
  }
});

test("POST /chat error responses carry no metrics", async () => {
  const conversations = memoryConversations();
  const app = createChatApp({
    chatService: createChatService({
      strategies: new Map([["react", strategyWithMetrics({ llmCalls: 1, latencyMs: 5, promptTokens: 42 })]]),
      conversations,
    }),
  });
  const running = await listen(app);
  try {
    const invalid = await postChat(running.url, { message: "" });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).metrics, undefined);

    const unknown = await postChat(running.url, {
      message: "oi",
      conversationId: "00000000-0000-4000-8000-000000000000",
    });
    assert.equal(unknown.status, 404);
    assert.equal((await unknown.json()).metrics, undefined);
  } finally {
    await close(running.server);
    conversations.close();
  }
});

const validBreakdown = {
  method: "chars/4",
  instructions: 72,
  tools: 905,
  memories: 31,
  summary: 158,
  history: 214,
  message: 12,
  total: 1392,
} as const;

const validTrim = {
  historyMessagesDropped: 0,
  memoriesDropped: 0,
  summaryTruncated: false,
} as const;

function serviceReturning(contextBreakdown: unknown) {
  return {
    async run() {
      return {
        conversationId: "00000000-0000-4000-8000-000000000001",
        answer: "ok",
        trace: [],
        metrics: {
          llmCalls: 1,
          latencyMs: 1,
          historyMessages: 0,
          recalledMemories: 0,
          modelUsed: null,
          promptTokens: 1873,
          contextBreakdown,
          contextTrim: validTrim,
        },
      };
    },
  };
}

test("POST /chat validates and returns the contextBreakdown", async () => {
  const running = await listen(createChatApp({ chatService: serviceReturning(validBreakdown) }));
  try {
    const response = await postChat(running.url, { message: "Check alerts" });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(body.metrics.contextBreakdown, validBreakdown);
    assert.equal(body.metrics.promptTokens, 1873);
  } finally {
    await close(running.server);
  }
});

test("POST /chat answers 500 for an invalid contextBreakdown", async () => {
  const { method: _method, ...withoutMethod } = validBreakdown;
  const invalidBreakdowns = [
    { ...validBreakdown, tools: -1 },
    { ...validBreakdown, history: 1.5 },
    withoutMethod,
  ];
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    for (const contextBreakdown of invalidBreakdowns) {
      const running = await listen(createChatApp({ chatService: serviceReturning(contextBreakdown) }));
      try {
        const response = await postChat(running.url, { message: "Check alerts" });
        assert.equal(response.status, 500, JSON.stringify(contextBreakdown));
        assert.deepEqual(await response.json(), { error: "Chat processing failed" });
      } finally {
        await close(running.server);
      }
    }
  } finally {
    console.error = originalConsoleError;
  }
});

// --- 014: contextTrim -----------------------------------------------------------------------------

function serviceReturningTrim(contextTrim: unknown) {
  return {
    async run() {
      return {
        conversationId: "00000000-0000-4000-8000-000000000001",
        answer: "ok",
        trace: [],
        metrics: {
          llmCalls: 1,
          latencyMs: 1,
          historyMessages: 0,
          recalledMemories: 0,
          modelUsed: null,
          promptTokens: 10,
          contextBreakdown: validBreakdown,
          contextTrim,
        },
      };
    },
  };
}

test("POST /chat validates and returns contextTrim", async () => {
  const trim = { historyMessagesDropped: 3, memoriesDropped: 1, summaryTruncated: true };
  const running = await listen(createChatApp({ chatService: serviceReturningTrim(trim) }));
  try {
    const response = await postChat(running.url, { message: "Check alerts" });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(body.metrics.contextTrim, trim);
  } finally {
    await close(running.server);
  }
});

test("POST /chat answers 500 for a malformed contextTrim", async () => {
  const invalidTrims = [
    { historyMessagesDropped: -1, memoriesDropped: 0, summaryTruncated: false },
    { historyMessagesDropped: 0, memoriesDropped: 1 },
    { historyMessagesDropped: 0, memoriesDropped: 99, summaryTruncated: false },
  ];
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    for (const trim of invalidTrims) {
      const running = await listen(createChatApp({ chatService: serviceReturningTrim(trim) }));
      try {
        const response = await postChat(running.url, { message: "Check alerts" });
        assert.equal(response.status, 500, JSON.stringify(trim));
        assert.deepEqual(await response.json(), { error: "Chat processing failed" });
      } finally {
        await close(running.server);
      }
    }
  } finally {
    console.error = originalConsoleError;
  }
});

// --- 013: summarize event and unbounded historyMessages -----------------------------------------

function serviceReturningTrace(trace: unknown, historyMessages = 0) {
  return {
    async run() {
      return {
        conversationId: "00000000-0000-4000-8000-000000000001",
        answer: "ok",
        trace,
        metrics: {
          llmCalls: 2,
          latencyMs: 1,
          historyMessages,
          recalledMemories: 0,
          modelUsed: null,
          promptTokens: 100,
          contextBreakdown: validBreakdown,
          contextTrim: validTrim,
        },
      };
    },
  };
}

const validSummarizeEvent = {
  type: "summarize",
  node: "context",
  coveredMessages: 16,
  summarizedMessages: 8,
  content: "Decisões: congelar deploys; Pendências: confirmar provedor.",
} as const;

const validRouteEvent = {
  type: "route",
  node: "router",
  route: "react",
  reason: "Single lookup.",
  override: false,
} as const;

test("POST /chat returns a summarize event and accepts a history above the window", async () => {
  const running = await listen(
    createChatApp({
      chatService: serviceReturningTrace(
        [validSummarizeEvent, validRouteEvent, { type: "answer", node: "react", content: "ok" }],
        15,
      ),
    }),
  );
  try {
    const response = await postChat(running.url, { message: "Check alerts" });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(body.trace[0], validSummarizeEvent);
    assert.equal(body.metrics.historyMessages, 15);
  } finally {
    await close(running.server);
  }
});

test("POST /chat answers 500 for a malformed summarize event", async () => {
  const invalidEvents = [
    { ...validSummarizeEvent, coveredMessages: 0 },
    { ...validSummarizeEvent, summarizedMessages: -8 },
    { ...validSummarizeEvent, content: "" },
    { type: "summarize", coveredMessages: 8 },
  ];
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    for (const event of invalidEvents) {
      const running = await listen(createChatApp({ chatService: serviceReturningTrace([event]) }));
      try {
        const response = await postChat(running.url, { message: "Check alerts" });
        assert.equal(response.status, 500, JSON.stringify(event));
        assert.deepEqual(await response.json(), { error: "Chat processing failed" });
      } finally {
        await close(running.server);
      }
    }
  } finally {
    console.error = originalConsoleError;
  }
});

// --- 015: routing and the node/route schema ----------------------------------------------------

test("POST /chat routes a request with no strategy to the router's choice", async () => {
  const calls: Array<{ name: string; input: unknown }> = [];
  const strategies = new Map<string, ReasoningStrategy>([
    ["react", fakeStrategy("react", calls)],
    ["plan-and-execute", fakeStrategy("plan-and-execute", calls)],
  ]);
  const app = createChatApp({
    chatService: createChatService({
      strategies,
      conversations: memoryConversations(),
      router: createStrategyRouter({
        modelFactory: () =>
          new FakeListChatModel({
            responses: [JSON.stringify({ route: "plan-and-execute", reason: "Multi-step." })],
          }),
      }),
    }),
  });
  const running = await listen(app);

  try {
    const response = await postChat(running.url, { message: "investigate and fix" });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(calls[0]?.name, "plan-and-execute");
    const routeEvent = body.trace.find((event: { type: string }) => event.type === "route");
    assert.deepEqual(routeEvent, {
      type: "route",
      node: "router",
      route: "plan-and-execute",
      reason: "Multi-step.",
      override: false,
    });
  } finally {
    await close(running.server);
  }
});

test("POST /chat with a named strategy marks the route event as an override", async () => {
  const calls: Array<{ name: string; input: unknown }> = [];
  const strategies = new Map<string, ReasoningStrategy>([
    ["react", fakeStrategy("react", calls)],
    ["plan-and-execute", fakeStrategy("plan-and-execute", calls)],
  ]);
  const app = createChatApp({
    chatService: createChatService({ strategies, conversations: memoryConversations() }),
  });
  const running = await listen(app);

  try {
    const response = await postChat(running.url, { message: "x", strategy: "plan-and-execute" });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(calls[0]?.name, "plan-and-execute");
    const routeEvent = body.trace.find((event: { type: string }) => event.type === "route");
    assert.equal(routeEvent.override, true);
    assert.equal(routeEvent.route, "plan-and-execute");
  } finally {
    await close(running.server);
  }
});

test("POST /chat accepts strategy reflection as a route", async () => {
  const calls: Array<{ name: string; input: unknown }> = [];
  const app = createChatApp({
    chatService: createChatService({
      strategies: new Map<string, ReasoningStrategy>([["react", fakeStrategy("react", calls)]]),
      conversations: memoryConversations(),
      reflectionOptions: {
        modelFactory: () =>
          new FakeListChatModel({ responses: [JSON.stringify({ approved: true, feedback: "" })] }),
      },
    }),
  });
  const running = await listen(app);

  try {
    const response = await postChat(running.url, { message: "x", strategy: "reflection" });
    const body = await response.json();
    assert.equal(response.status, 200);
    const routeEvent = body.trace.find((event: { type: string }) => event.type === "route");
    assert.equal(routeEvent.route, "reflection");
    assert.equal(routeEvent.override, true);
  } finally {
    await close(running.server);
  }
});

test("POST /chat answers 500 for a trace event with a missing or unknown node", async () => {
  const invalidTraces = [
    [{ type: "answer", content: "ok" }], // missing node
    [{ type: "answer", node: "planner", content: "ok" }], // unknown node
    [{ type: "route", node: "router", route: "react", reason: "", override: false }], // blank reason
    [{ type: "route", node: "router", route: "bogus", reason: "r", override: false }], // bad route
  ];
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    for (const trace of invalidTraces) {
      const running = await listen(createChatApp({ chatService: serviceReturningTrace(trace) }));
      try {
        const response = await postChat(running.url, { message: "Check alerts" });
        assert.equal(response.status, 500, JSON.stringify(trace));
      } finally {
        await close(running.server);
      }
    }
  } finally {
    console.error = originalConsoleError;
  }
});

test("POST /chat accepts a trace with the route event and every node value", async () => {
  const trace = [
    validRouteEvent,
    { type: "answer", node: "react", content: "ok" },
  ];
  const running = await listen(createChatApp({ chatService: serviceReturningTrace(trace) }));
  try {
    const response = await postChat(running.url, { message: "Check alerts" });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).trace, trace);
  } finally {
    await close(running.server);
  }
});

// --- 016: fallback events, modelUsed, and the 503 ----------------------------

function serviceWith(result: unknown) {
  return { async run() { return result as never; } };
}

function serviceThrowing(error: unknown) {
  return {
    async run(): Promise<never> {
      throw error;
    },
  };
}

const validFallbackEvent = {
  type: "fallback",
  node: "react",
  from: "primary/x",
  to: "reserve/y",
  reason: "server_error",
  attempts: 2,
  succeeded: true,
} as const;

test("POST /chat accepts a fallback event and modelUsed in the response", async () => {
  const running = await listen(
    createChatApp({
      chatService: serviceWith({
        conversationId: "00000000-0000-4000-8000-000000000001",
        answer: "ok",
        trace: [validFallbackEvent, { type: "answer", node: "react", content: "ok" }],
        metrics: {
          llmCalls: 1,
          latencyMs: 1,
          historyMessages: 0,
          recalledMemories: 0,
          modelUsed: "reserve/y",
          promptTokens: null,
          contextBreakdown: validBreakdown,
          contextTrim: validTrim,
        },
      }),
    }),
  );
  try {
    const response = await postChat(running.url, { message: "hi" });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(body.trace[0], validFallbackEvent);
    assert.equal(body.metrics.modelUsed, "reserve/y");
  } finally {
    await close(running.server);
  }
});

test("POST /chat answers 500 for a malformed fallback event", async () => {
  const invalidEvents = [
    { ...validFallbackEvent, attempts: 0 },
    { ...validFallbackEvent, reason: "meltdown" },
    { ...validFallbackEvent, from: "" },
  ];
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    for (const event of invalidEvents) {
      const running = await listen(
        createChatApp({
          chatService: serviceWith({
            conversationId: "00000000-0000-4000-8000-000000000001",
            answer: "ok",
            trace: [event],
            metrics: {
              llmCalls: 1,
              latencyMs: 1,
              historyMessages: 0,
              recalledMemories: 0,
              modelUsed: null,
              promptTokens: null,
              contextBreakdown: validBreakdown,
              contextTrim: validTrim,
            },
          }),
        }),
      );
      try {
        const response = await postChat(running.url, { message: "hi" });
        assert.equal(response.status, 500, JSON.stringify(event));
      } finally {
        await close(running.server);
      }
    }
  } finally {
    console.error = originalConsoleError;
  }
});

test("POST /chat answers 503 when no model is available", async () => {
  const originalConsoleError = console.error;
  console.error = () => {};
  const cases = [
    new ModelUnavailableError(["primary/x", "reserve/y"]),
    new StructuredOutputError("router failed", 1, {
      cause: new ModelUnavailableError(["primary/x", "reserve/y"]),
    }),
    new Error("wrapper", {
      cause: new AggregateError([new ModelUnavailableError(["primary/x"])]),
    }),
  ];
  try {
    for (const error of cases) {
      const running = await listen(createChatApp({ chatService: serviceThrowing(error) }));
      try {
        const response = await postChat(running.url, { message: "hi" });
        assert.equal(response.status, 503, String(error));
        // The body carries no model ids or provider text.
        assert.deepEqual(await response.json(), { error: "Model unavailable" });
      } finally {
        await close(running.server);
      }
    }
  } finally {
    console.error = originalConsoleError;
  }
});

test("a request that times out keeps its 504 even when the model was unavailable", async () => {
  const running = await listen(
    createChatApp({
      timeoutMs: 5,
      chatService: {
        async run(): Promise<never> {
          await new Promise((resolve) => setTimeout(resolve, 25));
          throw new ModelUnavailableError(["primary/x"]);
        },
      },
    }),
  );
  try {
    const response = await postChat(running.url, { message: "hi" });
    assert.equal(response.status, 504);
    assert.deepEqual(await response.json(), { error: "Request timed out" });
    await new Promise((resolve) => setTimeout(resolve, 40));
  } finally {
    await close(running.server);
  }
});

test("other domain errors keep their status, not 503", async () => {
  const originalConsoleError = console.error;
  console.error = () => {};
  const expectations: Array<[unknown, number]> = [
    [new UnknownStrategyError("missing"), 422],
    [new ConversationNotFoundError("00000000-0000-4000-8000-000000000001"), 404],
    [new Error("boom"), 500],
  ];
  try {
    for (const [error, status] of expectations) {
      const running = await listen(createChatApp({ chatService: serviceThrowing(error) }));
      try {
        const response = await postChat(running.url, { message: "hi" });
        assert.equal(response.status, status, String(error));
      } finally {
        await close(running.server);
      }
    }
  } finally {
    console.error = originalConsoleError;
  }
});

test("findModelUnavailable handles a self-referencing cause without looping", () => {
  const cyclic: { cause?: unknown } = {};
  cyclic.cause = cyclic;
  assert.equal(findModelUnavailable(cyclic), undefined);

  const wrapped = new Error("outer", { cause: new ModelUnavailableError(["primary/x"]) });
  assert.ok(findModelUnavailable(wrapped) instanceof ModelUnavailableError);
});
