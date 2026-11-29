import assert from "node:assert/strict";
import test from "node:test";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { OutputParserException } from "@langchain/core/output_parsers";
import { z } from "zod";
import {
  invokeStructuredOutput,
  StructuredOutputError,
} from "./structured-output.ts";

const schema = z.object({ value: z.string() });

/**
 * A minimal fake chat model whose `withStructuredOutput` returns a runnable scripted per method
 * (`functionCalling` first, `jsonMode` as fallback). Each entry is either a value to resolve or an
 * error to throw; `calls` records how many invocations happened.
 */
function fakeModel(script: {
  functionCalling: unknown;
  jsonMode?: unknown;
  onInvoke?: () => void;
}): { model: BaseChatModel; calls: () => number } {
  let calls = 0;
  const model = {
    withStructuredOutput(_schema: unknown, config: { method: string }) {
      return {
        async invoke() {
          calls += 1;
          script.onInvoke?.();
          const scripted = config.method === "functionCalling" ? script.functionCalling : script.jsonMode;
          if (scripted instanceof Error) {
            throw scripted;
          }
          return scripted;
        },
      };
    },
  };
  return { model: model as unknown as BaseChatModel, calls: () => calls };
}

test("a first-call success reports llmCalls 1", async () => {
  const { model, calls } = fakeModel({ functionCalling: { value: "ok" } });
  const result = await invokeStructuredOutput(model, schema, "x", "Strategy router");
  assert.deepEqual(result.output, { value: "ok" });
  assert.equal(result.llmCalls, 1);
  assert.equal(calls(), 1);
});

test("a parse failure then a JSON-mode success reports llmCalls 2", async () => {
  const { model, calls } = fakeModel({
    functionCalling: new OutputParserException("could not parse"),
    jsonMode: { value: "recovered" },
  });
  const result = await invokeStructuredOutput(model, schema, "x", "Strategy router");
  assert.deepEqual(result.output, { value: "recovered" });
  assert.equal(result.llmCalls, 2);
  assert.equal(calls(), 2);
});

test("a non-parse error throws StructuredOutputError with llmCalls 1 and no retry", async () => {
  const { model, calls } = fakeModel({ functionCalling: new Error("network down") });
  await assert.rejects(
    invokeStructuredOutput(model, schema, "x", "Strategy router"),
    (error: unknown) => {
      assert.ok(error instanceof StructuredOutputError);
      assert.equal(error.llmCalls, 1);
      assert.match(error.message, /structured-output call failed/);
      return true;
    },
  );
  assert.equal(calls(), 1);
});

test("a double failure throws StructuredOutputError with llmCalls 2", async () => {
  const { model, calls } = fakeModel({
    functionCalling: new OutputParserException("bad"),
    jsonMode: new OutputParserException("still bad"),
  });
  await assert.rejects(
    invokeStructuredOutput(model, schema, "x", "Strategy router"),
    (error: unknown) => {
      assert.ok(error instanceof StructuredOutputError);
      assert.equal(error.llmCalls, 2);
      assert.match(error.message, /after function-calling and JSON-mode/);
      return true;
    },
  );
  assert.equal(calls(), 2);
});

test("an aborted signal rethrows the original error without a JSON-mode attempt", async () => {
  const controller = new AbortController();
  const original = new OutputParserException("parse-looking but aborted");
  const { model, calls } = fakeModel({
    functionCalling: original,
    jsonMode: { value: "should-not-be-reached" },
    onInvoke: () => controller.abort(),
  });
  await assert.rejects(
    invokeStructuredOutput(model, schema, "x", "Strategy router", { signal: controller.signal }),
    (error: unknown) => {
      assert.equal(error, original);
      assert.ok(!(error instanceof StructuredOutputError));
      return true;
    },
  );
  assert.equal(calls(), 1);
});
