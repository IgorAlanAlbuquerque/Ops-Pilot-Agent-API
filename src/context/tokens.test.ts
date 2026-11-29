import assert from "node:assert/strict";
import test from "node:test";
import { AIMessage } from "@langchain/core/messages";
import type { LLMResult } from "@langchain/core/outputs";
import { tool } from "@langchain/core/tools";
import { convertToOpenAITool } from "@langchain/core/utils/function_calling";
import { z } from "zod";
import {
  buildContextBreakdown,
  estimateTokens,
  estimateToolDefinitions,
  FirstCallUsageRecorder,
  readPromptTokens,
} from "./tokens.ts";

function resultWithUsage(inputTokens: unknown): LLMResult {
  const message = new AIMessage({ content: "ok" });
  if (inputTokens !== undefined) {
    message.usage_metadata = {
      input_tokens: inputTokens as number,
      output_tokens: 1,
      total_tokens: 1,
    };
  }
  return { generations: [[{ text: "ok", message } as never]] };
}

test("estimateTokens is floor(code points / 4)", () => {
  assert.equal(estimateTokens(""), 0);
  assert.equal(estimateTokens("abc"), 0);
  assert.equal(estimateTokens("abcd"), 1);
  assert.equal(estimateTokens("abcdefghi"), 2);
});

test("estimateTokens counts characters, not bytes or UTF-16 units", () => {
  // 12 code points, 15 UTF-8 bytes.
  assert.equal(estimateTokens("decisão ação"), 3);
  // 4 code points, 8 UTF-16 units.
  assert.equal(estimateTokens("🔥🔥🔥🔥"), 1);
});

test("readPromptTokens reads usage_metadata.input_tokens", () => {
  assert.equal(readPromptTokens(resultWithUsage(111)), 111);
  assert.equal(readPromptTokens(resultWithUsage(0)), 0);
});

test("readPromptTokens falls back to the legacy llmOutput.tokenUsage.promptTokens", () => {
  const output = resultWithUsage(undefined);
  output.llmOutput = { tokenUsage: { promptTokens: 77, completionTokens: 3 } };
  assert.equal(readPromptTokens(output), 77);
});

test("readPromptTokens returns null for missing or invalid usage", () => {
  assert.equal(readPromptTokens(resultWithUsage(undefined)), null);
  assert.equal(readPromptTokens(resultWithUsage(-1)), null);
  assert.equal(readPromptTokens(resultWithUsage(1.5)), null);
  assert.equal(readPromptTokens(resultWithUsage(Number.NaN)), null);
  assert.equal(readPromptTokens(resultWithUsage("12")), null);
  assert.equal(readPromptTokens({ generations: [] }), null);
  assert.equal(readPromptTokens({ generations: [[]] }), null);
});

test("FirstCallUsageRecorder keeps only the first completed call", async () => {
  const recorder = new FirstCallUsageRecorder();
  assert.equal(recorder.awaitHandlers, true);
  assert.equal(recorder.promptTokens, null);

  await recorder.handleLLMEnd(resultWithUsage(111));
  await recorder.handleLLMEnd(resultWithUsage(222));
  assert.equal(recorder.promptTokens, 111);
});

test("a first call without usage stays null even when later calls report it", async () => {
  const recorder = new FirstCallUsageRecorder();
  await recorder.handleLLMEnd(resultWithUsage(undefined));
  await recorder.handleLLMEnd(resultWithUsage(222));
  assert.equal(recorder.promptTokens, null);
});

test("a recorder handler error never throws and leaves the value null", async () => {
  const recorder = new FirstCallUsageRecorder();
  const broken = {
    get generations(): never {
      throw new Error("boom");
    },
  } as unknown as LLMResult;
  await assert.doesNotReject(async () => recorder.handleLLMEnd(broken));
  assert.equal(recorder.promptTokens, null);
  // The failed first call still counts as the first one.
  await recorder.handleLLMEnd(resultWithUsage(222));
  assert.equal(recorder.promptTokens, null);
});

test("estimateToolDefinitions sums the estimate of each OpenAI tool definition", () => {
  const ping = tool(async () => "pong", {
    name: "ping",
    description: "Ping the service.",
    schema: z.object({ service: z.string().describe("Service name") }),
  });
  const echo = tool(async ({ text }) => text, {
    name: "echo",
    description: "Echo a text.",
    schema: z.object({ text: z.string() }),
  });
  const expected =
    estimateTokens(JSON.stringify(convertToOpenAITool(ping))) +
    estimateTokens(JSON.stringify(convertToOpenAITool(echo)));

  assert.equal(estimateToolDefinitions([]), 0);
  assert.equal(estimateToolDefinitions([ping, echo]), expected);
  assert.ok(expected > 0);
});

test("buildContextBreakdown labels the estimate and totals the entries", () => {
  const parts = { instructions: 10, tools: 20, memories: 3, history: 40, message: 5 };
  const breakdown = buildContextBreakdown(parts);
  assert.deepEqual(breakdown, { method: "chars/4", ...parts, total: 78 });
  assert.deepEqual(buildContextBreakdown(parts), breakdown);
});
