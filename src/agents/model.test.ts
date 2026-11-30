import assert from "node:assert/strict";
import test from "node:test";
import { tool } from "@langchain/core/tools";
import { stampRetryable } from "@langchain/core/errors";
import { z } from "zod";
import {
  createModel,
  fallbackReasonOf,
  isTransientModelError,
  ModelUnavailableError,
  readModelConfig,
} from "./model.ts";
import { ModelCallLog, runWithModelCallLog } from "./model-call-log.ts";

// --- readModelConfig -------------------------------------------------------

test("readModelConfig keeps the exact required-variable errors", () => {
  assert.throws(
    () => readModelConfig({ OPENROUTER_MODEL: "m" }),
    /^Error: OPENROUTER_API_KEY is required to create the reasoning model\.$/,
  );
  assert.throws(
    () => readModelConfig({ OPENROUTER_API_KEY: "k" }),
    /^Error: OPENROUTER_MODEL is required to create the reasoning model\.$/,
  );
  // A blank value is treated as missing.
  assert.throws(
    () => readModelConfig({ OPENROUTER_API_KEY: "   ", OPENROUTER_MODEL: "m" }),
    /OPENROUTER_API_KEY is required/,
  );
});

test("readModelConfig trims values and resolves the reserve", () => {
  assert.deepEqual(
    readModelConfig({
      OPENROUTER_API_KEY: " k ",
      OPENROUTER_MODEL: " primary ",
      OPENROUTER_MODEL_FALLBACK: " reserve ",
    }),
    { apiKey: "k", primary: "primary", reserve: "reserve" },
  );
});

test("readModelConfig drops a missing, blank, or same-as-primary reserve", () => {
  const base = { OPENROUTER_API_KEY: "k", OPENROUTER_MODEL: "primary" };
  assert.equal(readModelConfig(base).reserve, undefined);
  assert.equal(readModelConfig({ ...base, OPENROUTER_MODEL_FALLBACK: "   " }).reserve, undefined);
  assert.equal(
    readModelConfig({ ...base, OPENROUTER_MODEL_FALLBACK: "primary" }).reserve,
    undefined,
  );
  assert.equal(
    readModelConfig({ ...base, OPENROUTER_MODEL_FALLBACK: "reserve" }).reserve,
    "reserve",
  );
});

// --- isTransientModelError -------------------------------------------------

function withStatus(status: number): Error {
  return Object.assign(new Error(`status ${status}`), { status });
}

test("isTransientModelError classifies by abort, retryable flag, then status", () => {
  const abort = new Error("aborted");
  abort.name = "AbortError";
  assert.equal(isTransientModelError(abort), false);

  // The stamped retryable flag wins over the status.
  assert.equal(isTransientModelError(stampRetryable(withStatus(500), false)), false);
  assert.equal(isTransientModelError(stampRetryable(withStatus(400), true)), true);

  for (const status of [408, 429, 500, 503]) {
    assert.equal(isTransientModelError(withStatus(status)), true, `status ${status}`);
  }
  for (const status of [400, 401, 402, 404]) {
    assert.equal(isTransientModelError(withStatus(status)), false, `status ${status}`);
  }
  // No status at all: a network or connection failure is worth a retry.
  assert.equal(isTransientModelError(new Error("socket hang up")), true);
});

// --- scripted fetch, exercising the real ChatOpenAI stack ------------------

interface ScriptedResponse {
  status: number;
  /** A 200 message object, or a builder that reads the request to shape the reply. */
  message?: Record<string, unknown>;
  build?: (requestBody: Record<string, unknown>) => Record<string, unknown>;
}

function ok(message: Record<string, unknown>): ScriptedResponse {
  return { status: 200, message };
}

function errorStatus(status: number): ScriptedResponse {
  return { status };
}

function textReply(content: string): Record<string, unknown> {
  return { role: "assistant", content };
}

/**
 * A fake `fetch` that answers each request from the per-model queue in `script`. It records the
 * parsed body (including `model`) of every request. There is no network.
 */
function scriptedFetch(script: Record<string, ScriptedResponse[]>): {
  fetch: typeof fetch;
  requests: { model: string; body: Record<string, unknown> }[];
} {
  const queues: Record<string, ScriptedResponse[]> = {};
  for (const key of Object.keys(script)) {
    queues[key] = [...script[key]!];
  }
  const requests: { model: string; body: Record<string, unknown> }[] = [];

  const fakeFetch = async (_url: unknown, init: unknown): Promise<Response> => {
    const body = JSON.parse((init as { body: string }).body) as Record<string, unknown>;
    const model = String(body.model);
    requests.push({ model, body });

    const next = queues[model]?.shift();
    const headers = { "content-type": "application/json" };
    if (!next) {
      return new Response(JSON.stringify({ error: { message: "no scripted response" } }), {
        status: 500,
        headers,
      });
    }
    if (next.status !== 200) {
      return new Response(
        JSON.stringify({ error: { message: `scripted ${next.status}`, code: next.status } }),
        { status: next.status, headers },
      );
    }
    const message = next.build ? next.build(body) : next.message!;
    const completion = {
      id: "chatcmpl-test",
      object: "chat.completion",
      created: 0,
      model,
      choices: [
        {
          index: 0,
          message,
          finish_reason: "tool_calls" in message ? "tool_calls" : "stop",
        },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    };
    return new Response(JSON.stringify(completion), { status: 200, headers });
  };

  return { fetch: fakeFetch as unknown as typeof fetch, requests };
}

const BOTH_MODELS = {
  OPENROUTER_API_KEY: "test",
  OPENROUTER_MODEL: "primary/x",
  OPENROUTER_MODEL_FALLBACK: "reserve/y",
};

test("a healthy primary answers on the first call, with no reserve request", async () => {
  const { fetch, requests } = scriptedFetch({ "primary/x": [ok(textReply("from primary"))] });
  const model = createModel({ env: BOTH_MODELS, fetch });

  const answer = await model.invoke("hi");

  assert.equal(answer.text, "from primary");
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.model, "primary/x");
});

test("a transient primary failure is retried on the primary, with no failover", async () => {
  const { fetch, requests } = scriptedFetch({
    "primary/x": [errorStatus(500), ok(textReply("recovered"))],
  });
  const model = createModel({ env: BOTH_MODELS, fetch });

  const answer = await model.invoke("hi");

  assert.equal(answer.text, "recovered");
  assert.equal(requests.length, 2);
  assert.deepEqual(
    requests.map((request) => request.model),
    ["primary/x", "primary/x"],
  );
});

test("a non-transient primary failure fails over at once, with no retry", async () => {
  const { fetch, requests } = scriptedFetch({
    "primary/x": [errorStatus(401)],
    "reserve/y": [ok(textReply("from reserve"))],
  });
  const model = createModel({ env: BOTH_MODELS, fetch });

  const answer = await model.invoke("hi");

  assert.equal(answer.text, "from reserve");
  assert.deepEqual(
    requests.map((request) => request.model),
    ["primary/x", "reserve/y"],
  );
});

test("the reserve answers when the primary is exhausted", async () => {
  const { fetch, requests } = scriptedFetch({
    "primary/x": [errorStatus(404)],
    "reserve/y": [ok(textReply("from reserve"))],
  });
  const model = createModel({ env: BOTH_MODELS, fetch });

  const answer = await model.invoke("hi");

  assert.equal(answer.text, "from reserve");
  assert.equal(requests.at(-1)!.model, "reserve/y");
});

test("both models failing raises ModelUnavailableError with the ids tried", async () => {
  const { fetch } = scriptedFetch({
    "primary/x": [errorStatus(404)],
    "reserve/y": [errorStatus(404)],
  });
  const model = createModel({ env: BOTH_MODELS, fetch });

  await assert.rejects(model.invoke("hi"), (error: unknown) => {
    assert.ok(error instanceof ModelUnavailableError);
    assert.deepEqual(error.models, ["primary/x", "reserve/y"]);
    assert.ok(error.cause !== undefined);
    return true;
  });
});

test("with no reserve, an exhausted primary raises ModelUnavailableError with one id", async () => {
  const { fetch, requests } = scriptedFetch({ "primary/x": [errorStatus(404)] });
  const model = createModel({
    env: { OPENROUTER_API_KEY: "test", OPENROUTER_MODEL: "primary/x" },
    fetch,
  });

  await assert.rejects(model.invoke("hi"), (error: unknown) => {
    assert.ok(error instanceof ModelUnavailableError);
    assert.deepEqual(error.models, ["primary/x"]);
    return true;
  });
  assert.deepEqual(
    requests.map((request) => request.model),
    ["primary/x"],
  );
});

test("an aborted call rejects with the abort error, not ModelUnavailableError", async () => {
  const { fetch, requests } = scriptedFetch({
    "primary/x": [ok(textReply("unused"))],
    "reserve/y": [ok(textReply("unused"))],
  });
  const model = createModel({ env: BOTH_MODELS, fetch });

  await assert.rejects(
    model.invoke("hi", { signal: AbortSignal.abort() }),
    (error: unknown) => {
      assert.ok(!(error instanceof ModelUnavailableError));
      return true;
    },
  );
  assert.ok(!requests.some((request) => request.model === "reserve/y"));
});

test("bindTools works through the subclass and fails over to the reserve", async () => {
  const weatherTool = tool(async () => "sunny", {
    name: "get_weather",
    description: "Get the weather",
    schema: z.object({ city: z.string() }),
  });
  const { fetch, requests } = scriptedFetch({
    "primary/x": [errorStatus(404)],
    "reserve/y": [
      ok({
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "get_weather", arguments: JSON.stringify({ city: "Recife" }) },
          },
        ],
      }),
    ],
  });
  const model = createModel({ env: BOTH_MODELS, fetch }).bindTools([weatherTool]);

  const answer = await model.invoke("weather?");

  assert.equal(answer.tool_calls?.[0]?.name, "get_weather");
  const reserveRequest = requests.find((request) => request.model === "reserve/y");
  assert.ok(Array.isArray(reserveRequest?.body.tools));
});

test("withStructuredOutput (functionCalling and jsonMode) works through the subclass", async () => {
  const schema = z.object({ value: z.string() });

  // functionCalling: the reply names the tool that ChatOpenAI asked for.
  const fc = scriptedFetch({
    "primary/x": [errorStatus(404)],
    "reserve/y": [
      {
        status: 200,
        build: (requestBody) => {
          const tools = requestBody.tools as { function: { name: string } }[];
          return {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: {
                  name: tools[0]!.function.name,
                  arguments: JSON.stringify({ value: "ok" }),
                },
              },
            ],
          };
        },
      },
    ],
  });
  const fcModel = createModel({ env: BOTH_MODELS, fetch: fc.fetch }).withStructuredOutput(schema, {
    method: "functionCalling",
  });
  assert.deepEqual(await fcModel.invoke("x"), { value: "ok" });

  // jsonMode: the reply content is the JSON object itself.
  const jm = scriptedFetch({
    "primary/x": [errorStatus(404)],
    "reserve/y": [ok(textReply(JSON.stringify({ value: "ok" })))],
  });
  const jmModel = createModel({ env: BOTH_MODELS, fetch: jm.fetch }).withStructuredOutput(schema, {
    method: "jsonMode",
  });
  assert.deepEqual(await jmModel.invoke("x"), { value: "ok" });
});

test("a parse failure does NOT trigger a failover", async () => {
  const schema = z.object({ value: z.string() });
  const { fetch, requests } = scriptedFetch({
    // The primary returns 200 with content that is not valid JSON for the schema.
    "primary/x": [ok(textReply("this is not json"))],
    "reserve/y": [ok(textReply(JSON.stringify({ value: "ok" })))],
  });
  const model = createModel({ env: BOTH_MODELS, fetch }).withStructuredOutput(schema, {
    method: "jsonMode",
  });

  await assert.rejects(model.invoke("x"), (error: unknown) => {
    assert.ok(!(error instanceof ModelUnavailableError));
    return true;
  });
  // The reserve was never asked: a badly formatted reply is not a model outage.
  assert.ok(!requests.some((request) => request.model === "reserve/y"));
});

// --- fallbackReasonOf ------------------------------------------------------

test("fallbackReasonOf maps errors to a fixed category", () => {
  const timeout = new Error("slow");
  timeout.name = "TimeoutError";
  assert.equal(fallbackReasonOf(timeout), "timeout");
  assert.equal(fallbackReasonOf(withStatus(408)), "timeout");

  assert.equal(fallbackReasonOf(withStatus(429)), "rate_limit");
  const quota = new Error("no credits");
  quota.name = "InsufficientQuotaError";
  assert.equal(fallbackReasonOf(quota), "rate_limit");

  assert.equal(fallbackReasonOf(withStatus(500)), "server_error");
  assert.equal(fallbackReasonOf(withStatus(503)), "server_error");

  assert.equal(fallbackReasonOf(withStatus(400)), "request_rejected");
  assert.equal(fallbackReasonOf(withStatus(401)), "request_rejected");
  assert.equal(fallbackReasonOf(withStatus(404)), "request_rejected");

  assert.equal(fallbackReasonOf(new Error("socket hang up")), "network");
});

// --- recording into the current ModelCallLog -------------------------------

test("a healthy primary records a served primary and no fallback", async () => {
  const { fetch } = scriptedFetch({ "primary/x": [ok(textReply("ok"))] });
  const model = createModel({ env: BOTH_MODELS, fetch });
  const log = new ModelCallLog();

  await runWithModelCallLog(log, () => model.invoke("hi"));

  assert.deepEqual(log.fallbacks, []);
  assert.deepEqual(log.served, ["primary/x"]);
});

test("a non-transient failover records attempts 1 and a served reserve", async () => {
  const { fetch } = scriptedFetch({
    "primary/x": [errorStatus(401)],
    "reserve/y": [ok(textReply("from reserve"))],
  });
  const model = createModel({ env: BOTH_MODELS, fetch });
  const log = new ModelCallLog();

  await runWithModelCallLog(log, () => model.invoke("hi"));

  assert.deepEqual(log.fallbacks, [
    { from: "primary/x", to: "reserve/y", reason: "request_rejected", attempts: 1, succeeded: true },
  ]);
  assert.deepEqual(log.served, ["reserve/y"]);
});

test("a reserve that also fails records succeeded:false and serves nothing", async () => {
  const { fetch } = scriptedFetch({
    "primary/x": [errorStatus(404)],
    "reserve/y": [errorStatus(404)],
  });
  const model = createModel({ env: BOTH_MODELS, fetch });
  const log = new ModelCallLog();

  await runWithModelCallLog(log, async () => {
    await assert.rejects(model.invoke("hi"), ModelUnavailableError);
  });

  assert.equal(log.fallbacks.length, 1);
  assert.equal(log.fallbacks[0]!.succeeded, false);
  assert.deepEqual(log.served, []);
});

test("an aborted call records nothing", async () => {
  const { fetch } = scriptedFetch({
    "primary/x": [ok(textReply("unused"))],
    "reserve/y": [ok(textReply("unused"))],
  });
  const model = createModel({ env: BOTH_MODELS, fetch });
  const log = new ModelCallLog();

  await runWithModelCallLog(log, async () => {
    await assert.rejects(model.invoke("hi", { signal: AbortSignal.abort() }));
  });

  assert.deepEqual(log.fallbacks, []);
  assert.deepEqual(log.served, []);
});

test("model calls outside a log never throw", async () => {
  const { fetch } = scriptedFetch({
    "primary/x": [errorStatus(404)],
    "reserve/y": [ok(textReply("from reserve"))],
  });
  const model = createModel({ env: BOTH_MODELS, fetch });
  const answer = await model.invoke("hi");
  assert.equal(answer.text, "from reserve");
});
