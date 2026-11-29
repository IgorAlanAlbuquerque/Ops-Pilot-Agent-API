import assert from "node:assert/strict";
import test from "node:test";
import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { AIMessage, AIMessageChunk, type BaseMessage } from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";
import {
  FakeListChatModel,
  FakeStreamingChatModel,
} from "@langchain/core/utils/testing";
import { tool } from "@langchain/core/tools";
import { z } from "zod";
import { InMemoryOpsStore } from "../models/in-memory-ops-store.ts";
import { primarySeed } from "../services/seed-data.ts";
import { estimateTokens, estimateToolDefinitions } from "../context/tokens.ts";
import { STRUCTURED_ANSWER_STYLE } from "./answer-style.ts";
import { createPlanAndExecuteStrategy, planSchema, plannerInstructionsFor } from "./plan-and-execute.ts";
import { createOpsTools } from "./tools.ts";
import { createReactStrategy } from "./react.ts";
import { invokeStructuredOutput } from "./structured-output.ts";

const listCall = JSON.stringify({
  tool: "list_alerts",
  args: { status: "all" },
});

const openCall = JSON.stringify({
  tool: "open_incident",
  args: { title: "Payment latency", service: "payments", severity: "high" },
});

function replan(
  decision: "follow" | "adjust" | "end",
  remainingSteps: string[] = [],
  answer = "",
) {
  return JSON.stringify({ decision, remainingSteps, answer });
}

class CapturingFakeChatModel extends FakeListChatModel {
  constructor(
    params: ConstructorParameters<typeof FakeListChatModel>[0],
    readonly prompts: string[] = [],
  ) {
    super(params);
  }

  override bindTools(
    tools: Parameters<FakeListChatModel["bindTools"]>[0],
  ): ReturnType<FakeListChatModel["bindTools"]> {
    void tools;
    const bound = new CapturingFakeChatModel(
      { responses: this.responses },
      this.prompts,
    );
    bound.i = this.i;
    return bound;
  }

  override _streamResponseChunks(
    ...args: Parameters<FakeListChatModel["_streamResponseChunks"]>
  ): ReturnType<FakeListChatModel["_streamResponseChunks"]> {
    const [messages] = args;
    this.prompts.push(
      JSON.stringify(messages.map((message) => message.content)) ?? "",
    );
    return super._streamResponseChunks(...args);
  }

  override _generate(
    ...args: Parameters<FakeListChatModel["_generate"]>
  ): ReturnType<FakeListChatModel["_generate"]> {
    const [messages] = args;
    this.prompts.push(
      JSON.stringify(messages.map((message) => message.content)) ?? "",
    );
    return super._generate(...args);
  }
}

test("ReAct runs with an injected model and reports answer and model calls", async () => {
  const model = new FakeListChatModel({ responses: ["There are three firing alerts."] });
  const strategy = createReactStrategy({
    store: new InMemoryOpsStore(primarySeed),
    modelFactory: () => model,
  });

  const result = await strategy.run({ input: "How many alerts are firing?", maxIterations: 1 });

  assert.equal(result.answer, "There are three firing alerts.");
  assert.equal(result.metrics.llmCalls, 1);
  assert.ok(result.metrics.latencyMs >= 0);
  assert.equal(result.trace.at(-1)?.type, "answer");
});

test("ReAct adds answer organization guidance only for structured responses", async () => {
  const structuredModel = new CapturingFakeChatModel({
    responses: ["There are three firing alerts."],
  });
  const structuredResult = await createReactStrategy({
    store: new InMemoryOpsStore(primarySeed),
    modelFactory: () => structuredModel,
  }).run({
    input: "Summarize firing alerts.",
    maxIterations: 1,
    responseStyle: "structured",
  });

  const plainModel = new CapturingFakeChatModel({
    responses: ["There are three firing alerts."],
  });
  await createReactStrategy({
    store: new InMemoryOpsStore(primarySeed),
    modelFactory: () => plainModel,
  }).run({ input: "Summarize firing alerts.", maxIterations: 1 });

  assert.equal(structuredResult.answer, "There are three firing alerts.");
  assert.match(structuredModel.prompts.join("\n"), /main conclusion/i);
  assert.doesNotMatch(plainModel.prompts.join("\n"), /main conclusion/i);
});

test("Plan-and-Execute adds answer organization guidance only to its final response", async () => {
  const model = new CapturingFakeChatModel({
    responses: [
      JSON.stringify({ steps: ["List firing alerts."] }),
      listCall,
      replan("end", [], "There are three firing alerts."),
    ],
  });
  const result = await createPlanAndExecuteStrategy({
    store: new InMemoryOpsStore(primarySeed),
    modelFactory: () => model,
  }).run({
    input: "Summarize firing alerts.",
    maxIterations: 2,
    responseStyle: "structured",
  });

  assert.equal(result.answer, "There are three firing alerts.");
  assert.doesNotMatch(model.prompts[0] ?? "", /main conclusion/i);
  assert.doesNotMatch(model.prompts[1] ?? "", /main conclusion/i);
  assert.match(model.prompts[2] ?? "", /main conclusion/i);
});

test("ReAct iteration limit prevents excess operational tool calls", async () => {
  const model = new FakeStreamingChatModel({
    chunks: [
      new AIMessageChunk({
        content: "",
        tool_calls: [
          {
            name: "open_incident",
            args: { title: "Repeated issue", service: "payments", severity: "high" },
            id: "call-open",
          },
        ],
      }),
    ],
  });
  const store = new InMemoryOpsStore(primarySeed);
  const strategy = createReactStrategy({
    store,
    modelFactory: () => model,
  });

  const result = await strategy.run({ input: "Open an incident.", maxIterations: 1 });

  assert.equal((await store.listIncidents()).length, 1);
  assert.ok(result.answer.toLowerCase().includes("limit"));
  assert.ok(result.metrics.llmCalls <= 2);
});

test("Plan-and-Execute follows steps and ends when the replanner chooses end", async () => {
  const model = new FakeListChatModel({
    responses: [
      JSON.stringify({ steps: ["Check existing alerts.", "Open a Payments incident."] }),
      listCall,
      replan("follow", ["Open a Payments incident."]),
      openCall,
      replan("end", [], "The incident is open and the alert state was checked."),
    ],
  });
  const store = new InMemoryOpsStore(primarySeed);
  const strategy = createPlanAndExecuteStrategy({
    store,
    modelFactory: () => model,
  });

  const result = await strategy.run({ input: "Investigate payment latency.", maxIterations: 8 });

  assert.equal((await store.listIncidents()).length, 1);
  assert.equal(result.trace.filter((event) => event.type === "action").length, 2);
  assert.equal(result.metrics.llmCalls, 5);
  assert.equal(result.answer, "The incident is open and the alert state was checked.");
  assert.deepEqual(
    result.trace
      .filter((event) => event.type === "critique" && event.source === "replanner")
      .map((event) => event.decision),
    ["follow", "end"],
  );
});

test("Plan-and-Execute lets the replanner adjust the remaining plan", async () => {
  const model = new FakeListChatModel({
    responses: [
      JSON.stringify({ steps: ["Check alerts before acting."] }),
      listCall,
      replan("adjust", ["Create an incident for Payments."]),
      openCall,
      replan("end", [], "Created the incident after checking alerts."),
    ],
  });
  const store = new InMemoryOpsStore(primarySeed);
  const strategy = createPlanAndExecuteStrategy({
    store,
    modelFactory: () => model,
  });

  const result = await strategy.run({ input: "Check payment alerts and create an incident.", maxIterations: 8 });

  assert.equal((await store.listIncidents()).length, 1);
  assert.equal(result.trace.filter((event) => event.type === "action").length, 2);
  assert.equal(result.metrics.llmCalls, 5);
  const critiques = result.trace.filter(
    (event) => event.type === "critique" && event.source === "replanner",
  );
  assert.equal(critiques[0]?.decision, "adjust");
  assert.equal(critiques[0]?.remainingSteps[0], "Create an incident for Payments.");
});

test("Plan-and-Execute stops after the configured iteration limit", async () => {
  const model = new FakeListChatModel({
    responses: [
      JSON.stringify({ steps: ["First step.", "Second step."] }),
      listCall,
      replan("follow", ["Second step."]),
    ],
  });
  const store = new InMemoryOpsStore(primarySeed);
  const strategy = createPlanAndExecuteStrategy({
    store,
    modelFactory: () => model,
  });

  const result = await strategy.run({ input: "Check alerts.", maxIterations: 1 });

  assert.equal(result.trace.filter((event) => event.type === "action").length, 1);
  assert.equal(result.metrics.llmCalls, 3);
  assert.match(result.answer, /iteration limit/i);
});

test("Plan-and-Execute retries an empty structured response once and counts both calls", async () => {
  const model = new FakeListChatModel({
    responses: ["", JSON.stringify({ steps: [] })],
  });
  const strategy = createPlanAndExecuteStrategy({
    store: new InMemoryOpsStore(primarySeed),
    modelFactory: () => model,
  });

  const result = await strategy.run({ input: "No action needed.", maxIterations: 8 });

  assert.equal(result.metrics.llmCalls, 2);
  assert.deepEqual(result.trace[0], { type: "plan", steps: [] });
  assert.equal(result.answer, "No operational steps were needed.");
});

test("Plan-and-Execute skips replanner calls when disabled", async () => {
  const model = new FakeListChatModel({
    responses: [
      JSON.stringify({ steps: ["Check firing alerts.", "Check resolved alerts."] }),
      listCall,
      JSON.stringify({ tool: "list_alerts", args: { status: "resolved" } }),
    ],
  });
  const strategy = createPlanAndExecuteStrategy({
    store: new InMemoryOpsStore(primarySeed),
    modelFactory: () => model,
    enableReplanner: false,
  });

  const result = await strategy.run({
    input: "Check firing and resolved alerts.",
    maxIterations: 4,
  });

  assert.equal(result.metrics.llmCalls, 3);
  assert.equal(result.trace.filter((event) => event.type === "critique").length, 0);
  assert.equal(result.trace.filter((event) => event.type === "action").length, 2);
});

test("shared structured output retries JSON mode and counts both model calls", async () => {
  const model = new FakeListChatModel({
    responses: ["", JSON.stringify({ value: "recovered" })],
  });
  const schema = z.object({ value: z.string() });

  const result = await invokeStructuredOutput(
    model,
    schema,
    [{ role: "user", content: "Return a value." }],
    "Reflection critic",
  );

  assert.deepEqual(result.output, { value: "recovered" });
  assert.equal(result.llmCalls, 2);
});

test("shared structured output reports its stage when both formats fail", async () => {
  const model = new FakeListChatModel({ responses: ["", ""] });
  const schema = z.object({ value: z.string() });

  await assert.rejects(
    invokeStructuredOutput(
      model,
      schema,
      [{ role: "user", content: "Return a value." }],
      "Reflection critic",
    ),
    /Reflection critic.*structured output/i,
  );
});

test("Plan-and-Execute identifies the failed stage after both structured formats fail", async () => {
  const model = new FakeListChatModel({
    responses: [
      JSON.stringify({ steps: ["Open an incident for Payments."] }),
      "",
      "",
    ],
  });
  const store = new InMemoryOpsStore(primarySeed);
  const strategy = createPlanAndExecuteStrategy({
    store,
    modelFactory: () => model,
  });

  await assert.rejects(
    strategy.run({ input: "Open an incident.", maxIterations: 8 }),
    /executor.*structured output/i,
  );
  assert.deepEqual(await store.listIncidents(), []);
});

test("Plan-and-Execute rejects sev2 instead of mapping it to an accepted severity", async () => {
  const model = new FakeListChatModel({
    responses: [
      JSON.stringify({ steps: ["Open a Catalog incident with sev2 severity."] }),
      JSON.stringify({
        tool: "open_incident",
        args: {
          title: "Catalog alert",
          service: "catalog",
          severity: "high",
        },
      }),
      replan("end", [], "Incident opened."),
    ],
  });
  const store = new InMemoryOpsStore(primarySeed);
  const strategy = createPlanAndExecuteStrategy({
    store,
    modelFactory: () => model,
  });

  await assert.rejects(
    strategy.run({
      input: "Open an incident for Catalog with sev2 severity.",
      maxIterations: 8,
    }),
    /sev2.*unsupported/i,
  );
  assert.deepEqual(await store.listIncidents(), []);
});

test("Plan-and-Execute never executes more than eight steps total", async () => {
  const steps = Array.from({ length: 8 }, (_, index) => `Check alerts, step ${index + 1}.`);
  const responses = [JSON.stringify({ steps })];
  for (let index = 0; index < steps.length; index += 1) {
    responses.push(listCall);
    responses.push(
      index === steps.length - 1
        ? replan("adjust", ["A ninth step must not execute."])
        : replan("follow"),
    );
  }
  const model = new FakeListChatModel({ responses });
  const strategy = createPlanAndExecuteStrategy({
    store: new InMemoryOpsStore(primarySeed),
    modelFactory: () => model,
  });

  const result = await strategy.run({ input: "Inspect firing alerts.", maxIterations: 20 });

  assert.equal(result.trace.filter((event) => event.type === "action").length, 8);
  assert.equal(result.metrics.llmCalls, 17);
  assert.match(result.answer, /eight-step limit/i);
});

class ToolNameCapturingModel extends FakeListChatModel {
  constructor(
    params: ConstructorParameters<typeof FakeListChatModel>[0],
    readonly boundToolNames: string[] = [],
  ) {
    super(params);
  }

  override bindTools(
    tools: Parameters<FakeListChatModel["bindTools"]>[0],
  ): ReturnType<FakeListChatModel["bindTools"]> {
    for (const candidate of tools) {
      if (candidate && typeof candidate === "object" && "name" in candidate) {
        this.boundToolNames.push(String(candidate.name));
      }
    }
    return super.bindTools(tools);
  }
}

test("ReAct binds check_provider_status alongside the existing operational tools", async () => {
  const model = new ToolNameCapturingModel({ responses: ["No external check needed."] });
  const strategy = createReactStrategy({
    store: new InMemoryOpsStore(primarySeed),
    modelFactory: () => model,
  });

  await strategy.run({ input: "Is anything wrong?", maxIterations: 2 });

  assert.deepEqual([...new Set(model.boundToolNames)].sort(), [
    "check_provider_status",
    "consult_runbook",
    "list_alerts",
    "list_incidents",
    "open_incident",
    "resolve_incident",
  ]);
});

test("Plan-and-Execute executes check_provider_status through an injected fetch", async () => {
  const requested: string[] = [];
  const model = new FakeListChatModel({
    responses: [
      JSON.stringify({ steps: ["Check Cloudflare status."] }),
      JSON.stringify({ tool: "check_provider_status", args: { provider: "cloudflare" } }),
    ],
  });
  const strategy = createPlanAndExecuteStrategy({
    store: new InMemoryOpsStore(primarySeed),
    modelFactory: () => model,
    enableReplanner: false,
    fetch: async (url) => {
      requested.push(url);
      return new Response(
        JSON.stringify({ status: { indicator: "minor", description: "Partially Degraded Service" } }),
        { status: 200 },
      );
    },
  });

  const result = await strategy.run({
    input: "Is the checkout problem ours or Cloudflare's?",
    maxIterations: 2,
  });

  assert.deepEqual(
    result.trace.find((event) => event.type === "action"),
    { type: "action", tool: "check_provider_status", args: { provider: "cloudflare" } },
  );
  assert.ok(
    result.trace.some(
      (event) =>
        event.type === "observation" &&
        event.content === "cloudflare: minor — Partially Degraded Service",
    ),
  );
  assert.deepEqual(requested, ["https://www.cloudflarestatus.com/api/v2/status.json"]);
});

// --- 010: generic per-run extra tools ---------------------------------------------------------

function echoExtraTool() {
  return tool(async ({ value }: { value: string }) => `echo:${value}`, {
    name: "echo_extra",
    description: "Echoes the given value (test-only extra tool).",
    schema: z.object({ value: z.string() }),
  });
}

test("ReAct binds per-run extra tools alongside the operational tools", async () => {
  const model = new ToolNameCapturingModel({ responses: ["No tool needed."] });
  const strategy = createReactStrategy({ store: new InMemoryOpsStore(primarySeed), modelFactory: () => model });

  await strategy.run({ input: "hello", maxIterations: 2 }, { extraTools: [echoExtraTool()] });

  const names = new Set(model.boundToolNames);
  assert.ok(names.has("echo_extra"));
  for (const base of ["list_alerts", "list_incidents", "open_incident", "resolve_incident", "consult_runbook", "check_provider_status"]) {
    assert.ok(names.has(base), base);
  }
});

test("Plan-and-Execute executes a per-run extra tool by name", async () => {
  const model = new FakeListChatModel({
    responses: [
      JSON.stringify({ steps: ["Use echo."] }),
      JSON.stringify({ tool: "echo_extra", args: { value: "x" } }),
    ],
  });
  const strategy = createPlanAndExecuteStrategy({
    store: new InMemoryOpsStore(primarySeed),
    modelFactory: () => model,
    enableReplanner: false,
  });

  const result = await strategy.run({ input: "echo x", maxIterations: 2 }, { extraTools: [echoExtraTool()] });

  assert.deepEqual(result.trace.find((event) => event.type === "action"), {
    type: "action",
    tool: "echo_extra",
    args: { value: "x" },
  });
  assert.ok(result.trace.some((event) => event.type === "observation" && event.content === "echo:x"));
});

test("Plan-and-Execute keeps its tool set closed when no extra tools are given", async () => {
  const model = new FakeListChatModel({
    responses: [
      JSON.stringify({ steps: ["Use echo."] }),
      JSON.stringify({ tool: "echo_extra", args: { value: "x" } }),
      JSON.stringify({ tool: "echo_extra", args: { value: "x" } }),
      JSON.stringify({ tool: "echo_extra", args: { value: "x" } }),
    ],
  });
  const strategy = createPlanAndExecuteStrategy({
    store: new InMemoryOpsStore(primarySeed),
    modelFactory: () => model,
    enableReplanner: false,
  });

  await assert.rejects(strategy.run({ input: "echo x", maxIterations: 2 }));
});

// --- 012: real prompt usage of the first model call -------------------------------------------

function usage(inputTokens: number) {
  return { input_tokens: inputTokens, output_tokens: 1, total_tokens: inputTokens + 1 };
}

/** Replays queued AIMessages (with tool calls and usage) through the normal _generate path. */
class ScriptedUsageModel extends BaseChatModel {
  constructor(private readonly queue: AIMessage[]) {
    super({});
  }

  _llmType(): string {
    return "scripted-usage";
  }

  override bindTools(): this {
    return this;
  }

  async _generate(_messages: BaseMessage[]): Promise<ChatResult> {
    const message = this.queue.shift();
    if (!message) {
      throw new Error("ScriptedUsageModel ran out of responses.");
    }
    return { generations: [{ text: String(message.content), message }] };
  }
}

/** FakeListChatModel whose n-th call reports the n-th usage (undefined = no usage). */
class UsageFakeListChatModel extends FakeListChatModel {
  constructor(
    params: ConstructorParameters<typeof FakeListChatModel>[0],
    private readonly usages: (number | undefined)[],
  ) {
    super(params);
  }

  override async _generate(
    ...args: Parameters<FakeListChatModel["_generate"]>
  ): Promise<ChatResult> {
    const result = await super._generate(...args);
    const inputTokens = this.usages.shift();
    const message = result.generations[0]?.message as AIMessage | undefined;
    if (message && inputTokens !== undefined) {
      message.usage_metadata = usage(inputTokens);
    }
    return result;
  }
}

test("ReAct reports the prompt tokens of its first model call only", async () => {
  const model = new ScriptedUsageModel([
    new AIMessage({
      content: "",
      tool_calls: [{ id: "call-1", name: "list_alerts", args: { status: "all" } }],
      usage_metadata: usage(111),
    }),
    new AIMessage({ content: "Three alerts are firing.", usage_metadata: usage(222) }),
  ]);
  const strategy = createReactStrategy({ store: new InMemoryOpsStore(primarySeed), modelFactory: () => model });

  const result = await strategy.run({ input: "Which alerts are firing?", maxIterations: 3 });

  assert.equal(result.metrics.promptTokens, 111);
  assert.equal(result.metrics.llmCalls, 2);
});

test("ReAct reports null prompt tokens when the provider reports no usage", async () => {
  const model = new ScriptedUsageModel([new AIMessage({ content: "Nothing to do." })]);
  const strategy = createReactStrategy({ store: new InMemoryOpsStore(primarySeed), modelFactory: () => model });

  const result = await strategy.run({ input: "hello", maxIterations: 2 });

  assert.equal(result.metrics.promptTokens, null);
  assert.equal(result.metrics.llmCalls, 1);
});

test("ReAct stays null when only a later call reports usage", async () => {
  const model = new ScriptedUsageModel([
    new AIMessage({
      content: "",
      tool_calls: [{ id: "call-1", name: "list_alerts", args: { status: "all" } }],
    }),
    new AIMessage({ content: "Done.", usage_metadata: usage(222) }),
  ]);
  const strategy = createReactStrategy({ store: new InMemoryOpsStore(primarySeed), modelFactory: () => model });

  const result = await strategy.run({ input: "Which alerts are firing?", maxIterations: 3 });

  assert.equal(result.metrics.promptTokens, null);
});

test("Plan-and-Execute reports the planner's prompt tokens, not the executor's or replanner's", async () => {
  const model = new UsageFakeListChatModel(
    {
      responses: [
        JSON.stringify({ steps: ["Check existing alerts."] }),
        listCall,
        replan("end", [], "Alerts were checked."),
      ],
    },
    [50, 60, 70],
  );
  const strategy = createPlanAndExecuteStrategy({
    store: new InMemoryOpsStore(primarySeed),
    modelFactory: () => model,
  });

  const result = await strategy.run({ input: "Check alerts.", maxIterations: 4 });

  assert.equal(result.metrics.promptTokens, 50);
  assert.equal(result.metrics.llmCalls, 3);
});

test("Plan-and-Execute reports null when the planner call has no usage", async () => {
  const model = new UsageFakeListChatModel(
    {
      responses: [
        JSON.stringify({ steps: ["Check existing alerts."] }),
        listCall,
        replan("end", [], "Alerts were checked."),
      ],
    },
    [undefined, 60, 70],
  );
  const strategy = createPlanAndExecuteStrategy({
    store: new InMemoryOpsStore(primarySeed),
    modelFactory: () => model,
  });

  const result = await strategy.run({ input: "Check alerts.", maxIterations: 4 });

  assert.equal(result.metrics.promptTokens, null);
});

// --- 012: chars/4 estimate of the first call's fixed parts ------------------------------------

test("ReAct estimates its structured-style instructions and every tool definition it offers", async () => {
  const store = new InMemoryOpsStore(primarySeed);
  const baseTools = Object.values(createOpsTools(store));

  const plain = await createReactStrategy({
    store,
    modelFactory: () => new FakeListChatModel({ responses: ["ok"] }),
  }).run({ input: "hello", maxIterations: 2, responseStyle: "structured" });
  assert.deepEqual(plain.metrics.firstCallEstimate, {
    instructions: estimateTokens(STRUCTURED_ANSWER_STYLE),
    tools: estimateToolDefinitions(baseTools),
  });

  const extra = echoExtraTool();
  const withExtra = await createReactStrategy({
    store,
    modelFactory: () => new FakeListChatModel({ responses: ["ok"] }),
  }).run({ input: "hello", maxIterations: 2 }, { extraTools: [extra] });
  assert.equal(withExtra.metrics.firstCallEstimate?.instructions, 0);
  assert.equal(withExtra.metrics.firstCallEstimate?.tools, estimateToolDefinitions([...baseTools, extra]));
  assert.ok(estimateToolDefinitions([...baseTools, extra]) > estimateToolDefinitions(baseTools));
});

test("Plan-and-Execute estimates the planner's instructions and its plan schema", async () => {
  const planOnly = () =>
    new FakeListChatModel({ responses: [JSON.stringify({ steps: [] }), replan("end", [], "Nothing to do.")] });
  const strategy = createPlanAndExecuteStrategy({
    store: new InMemoryOpsStore(primarySeed),
    modelFactory: planOnly,
  });
  const schemaEstimate = estimateTokens(JSON.stringify(z.toJSONSchema(planSchema)));

  const result = await strategy.run({ input: "Check alerts.", maxIterations: 2 });
  assert.deepEqual(result.metrics.firstCallEstimate, {
    instructions: estimateTokens(plannerInstructionsFor([])),
    tools: schemaEstimate,
  });

  const withExtra = await createPlanAndExecuteStrategy({
    store: new InMemoryOpsStore(primarySeed),
    modelFactory: planOnly,
  }).run({ input: "Check alerts.", maxIterations: 2 }, { extraTools: [echoExtraTool()] });
  assert.deepEqual(withExtra.metrics.firstCallEstimate, {
    instructions: estimateTokens(plannerInstructionsFor(["echo_extra"])),
    tools: schemaEstimate,
  });
  assert.ok(plannerInstructionsFor(["echo_extra"]).includes("echo_extra"));
});
