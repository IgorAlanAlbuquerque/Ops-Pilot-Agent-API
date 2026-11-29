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
  truncateToTokens,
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
  const parts = { instructions: 10, tools: 20, memories: 3, summary: 7, history: 40, message: 5 };
  const breakdown = buildContextBreakdown(parts);
  assert.deepEqual(breakdown, { method: "chars/4", ...parts, total: 85 });
  assert.deepEqual(buildContextBreakdown(parts), breakdown);
});

// --- 013: budget -----------------------------------------------------------------------------

test("truncateToTokens leaves a text within budget untouched apart from trimming", () => {
  assert.equal(truncateToTokens("", 150), "");
  assert.equal(truncateToTokens("   ", 150), "");
  assert.equal(truncateToTokens("  decisão mantida  ", 150), "decisão mantida");
  // Exactly at the budget.
  const exact = "a".repeat(600);
  assert.equal(estimateTokens(exact), 150);
  assert.equal(truncateToTokens(exact, 150), exact);
});

test("truncateToTokens cuts a longer text to the budget and marks it", () => {
  const long = `${"palavra ".repeat(400)}fim`;
  const cut = truncateToTokens(long, 150);
  assert.ok(estimateTokens(cut) <= 150);
  assert.ok(cut.endsWith("…"));
  // Cut at a word boundary: no partial word before the ellipsis.
  assert.ok(cut.startsWith("palavra palavra"));
  assert.ok(!cut.includes("palav…"));
});

test("truncateToTokens counts code points, not bytes or UTF-16 units", () => {
  // 10 budget tokens = 40 code points; "ação " is 5 code points, 7 UTF-8 bytes.
  const accented = "ação ".repeat(40);
  const cut = truncateToTokens(accented, 10);
  assert.ok(estimateTokens(cut) <= 10);
  assert.ok([...cut].length <= 40);

  const emoji = "🔥".repeat(100);
  const cutEmoji = truncateToTokens(emoji, 5);
  assert.ok(estimateTokens(cutEmoji) <= 5);
});

test("truncateToTokens with a budget of 0 or less is empty", () => {
  assert.equal(truncateToTokens("qualquer texto", 0), "");
  assert.equal(truncateToTokens("qualquer texto", -3), "");
});

test("truncateToTokens cuts without a word boundary when there is none", () => {
  const cut = truncateToTokens("a".repeat(1000), 10);
  assert.ok(estimateTokens(cut) <= 10);
  assert.equal(cut, `${"a".repeat(39)}…`);
});
