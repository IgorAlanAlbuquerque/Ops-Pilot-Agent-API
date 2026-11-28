import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import type { Express } from "express";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import { createChatService } from "../services/chat.ts";
import type { ReasoningResult, ReasoningStrategy } from "../agents/types.ts";
import { createChatApp } from "./server.ts";

const fakeResult: ReasoningResult = {
  answer: "The fake strategy completed.",
  trace: [{ type: "answer", content: "The fake strategy completed." }],
  metrics: { llmCalls: 1, latencyMs: 5 },
};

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

test("POST /chat defaults to react and returns the strategy result shape", async () => {
  const calls: Array<{ name: string; input: unknown }> = [];
  const strategies = new Map<string, ReasoningStrategy>([
    ["react", fakeStrategy("react", calls)],
    ["plan-and-execute", fakeStrategy("plan-and-execute", calls)],
  ]);
  const app = createChatApp({
    chatService: createChatService({ strategies }),
  });
  const running = await listen(app);

  try {
    const response = await postChat(running.url, { message: "Check alerts" });
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.deepEqual(Object.keys(body), ["answer", "trace", "metrics"]);
    assert.deepEqual(body, fakeResult);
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
    chatService: createChatService({ strategies }),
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
    chatService: createChatService({ strategies }),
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
