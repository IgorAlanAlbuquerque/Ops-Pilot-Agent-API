import assert from "node:assert/strict";
import test from "node:test";
import type { BaseMessage } from "@langchain/core/messages";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import { InMemoryOpsStore } from "../models/in-memory-ops-store.ts";
import { primarySeed } from "../services/seed-data.ts";
import { createTeamStrategy } from "./team-strategy.ts";

class CapturingTeamModel extends FakeListChatModel {
  readonly prompts: string[] = [];
  readonly boundToolNames: string[] = [];

  override bindTools(tools: Parameters<FakeListChatModel["bindTools"]>[0]): this {
    for (const candidate of tools) {
      if (candidate && typeof candidate === "object" && "name" in candidate) {
        this.boundToolNames.push(String(candidate.name));
      }
    }
    return this;
  }

  override _generate(
    ...args: Parameters<FakeListChatModel["_generate"]>
  ): ReturnType<FakeListChatModel["_generate"]> {
    const [messages] = args;
    this.prompts.push(messages.map((message: BaseMessage) => String(message.content)).join("\n"));
    return super._generate(...args);
  }
}

function supervisor(next: "analista" | "planejador" | "executor" | "done", brief: string): string {
  return JSON.stringify({ next, brief });
}

test("team coordinates constrained roles on one blackboard and returns the done brief", async () => {
  const model = new CapturingTeamModel({
    responses: [
      supervisor("analista", "Collect factual evidence."),
      "Observed three firing alerts; no other claims are supported.",
      supervisor("planejador", "Plan only from observed facts."),
      JSON.stringify({ steps: ["Open a high-severity Payments incident."] }),
      supervisor("executor", "Open the incident described by the plan."),
      JSON.stringify({
        tool: "open_incident",
        args: { title: "Payment latency", service: "Payments", severity: "high" },
      }),
      supervisor("done", "A high-severity Payments incident was opened based on the findings."),
    ],
  });
  const store = new InMemoryOpsStore(primarySeed);
  const strategy = createTeamStrategy({ store, modelFactory: () => model });

  const result = await strategy.run({
    input: "Investigate payment latency.",
    maxIterations: 8,
  });

  assert.equal(result.answer, "A high-severity Payments incident was opened based on the findings.");
  assert.equal(result.metrics.llmCalls, 7);
  assert.deepEqual(
    result.trace.filter((event) => event.type === "handoff").map((event) => event.to),
    ["analista", "planejador", "executor", "done"],
  );
  assert.ok(model.prompts.some((prompt) => prompt.includes("Investigate payment latency.")));
  assert.ok(model.prompts.some((prompt) => prompt.includes("Observed three firing alerts")));
  assert.ok(model.prompts.some((prompt) => prompt.includes("Open a high-severity Payments incident.")));
  assert.ok(model.prompts.some((prompt) =>
    prompt.includes("NÃO proponha solução") &&
    prompt.includes("NÃO abra nem resolva incidentes") &&
    prompt.includes("alertas firing com data e severidade") &&
    prompt.includes("runbooks relevantes") &&
    prompt.includes("status dos provedores") &&
    prompt.includes("janelas e fatos conhecidos do time")
  ));
  assert.deepEqual([...new Set(model.boundToolNames)].sort(), [
    "check_provider_status",
    "consult_runbook",
    "list_alerts",
    "list_incidents",
  ]);
  assert.equal((await store.listIncidents("open")).length, 1);
  assert.ok(
    result.trace.some(
      (event) => event.type === "action" && event.tool === "open_incident",
    ),
  );
});

test("team propagates an invalid supervisor decision instead of returning a fallback answer", async () => {
  const model = new CapturingTeamModel({
    responses: [
      JSON.stringify({ next: "unknown-role", brief: "Do something." }),
      JSON.stringify({ next: "unknown-role", brief: "Do something." }),
    ],
  });
  const strategy = createTeamStrategy({
    store: new InMemoryOpsStore(primarySeed),
    modelFactory: () => model,
  });

  await assert.rejects(
    strategy.run({ input: "Investigate.", maxIterations: 8 }),
    /Invalid option: expected one of/,
  );
});

test("team executor rejects tools outside the incident allowlist", async () => {
  const model = new CapturingTeamModel({
    responses: [
      supervisor("executor", "Inspect the incident request."),
      JSON.stringify({ tool: "delete_service", args: { id: "payments" } }),
      JSON.stringify({ tool: "delete_service", args: { id: "payments" } }),
    ],
  });
  const strategy = createTeamStrategy({
    store: new InMemoryOpsStore(primarySeed),
    modelFactory: () => model,
  });

  await assert.rejects(
    strategy.run({ input: "Investigate.", maxIterations: 8 }),
    /Invalid option: expected one of/,
  );
});

test("team stops before a ninth role dispatch and returns an explicit limit outcome", async () => {
  const responses: string[] = [];
  for (let dispatch = 1; dispatch <= 9; dispatch += 1) {
    responses.push(supervisor("planejador", `Plan dispatch ${dispatch}.`));
    if (dispatch <= 8) {
      responses.push(JSON.stringify({ steps: [`Step ${dispatch}.`] }));
    }
  }
  const model = new CapturingTeamModel({ responses });
  const strategy = createTeamStrategy({
    store: new InMemoryOpsStore(primarySeed),
    modelFactory: () => model,
  });

  const result = await strategy.run({ input: "Plan the work.", maxIterations: 8 });

  assert.equal(result.metrics.llmCalls, 17);
  assert.equal(result.trace.filter((event) => event.type === "plan").length, 8);
  assert.equal(result.trace.filter((event) => event.type === "handoff").length, 9);
  assert.equal(result.trace.filter((event) => event.type === "handoff").at(-1)?.to, "planejador");
  assert.match(result.answer, /limit reached after eight roles/i);
  assert.ok(model.prompts.some((prompt) => prompt.includes('"dispatchCount": 0')));
  assert.ok(model.prompts.some((prompt) => prompt.includes('"dispatchCount": 8')));
});

test("team accepts done after eight role dispatches without incrementing the role count", async () => {
  const responses: string[] = [];
  for (let dispatch = 1; dispatch <= 8; dispatch += 1) {
    responses.push(supervisor("planejador", `Plan dispatch ${dispatch}.`));
    responses.push(JSON.stringify({ steps: [`Step ${dispatch}.`] }));
  }
  responses.push(supervisor("done", "The eight planned steps are complete."));
  const model = new CapturingTeamModel({ responses });
  const strategy = createTeamStrategy({
    store: new InMemoryOpsStore(primarySeed),
    modelFactory: () => model,
  });

  const result = await strategy.run({ input: "Plan the work.", maxIterations: 8 });

  assert.equal(result.metrics.llmCalls, 17);
  assert.equal(result.trace.filter((event) => event.type === "plan").length, 8);
  assert.equal(result.trace.filter((event) => event.type === "handoff").length, 9);
  assert.equal(result.trace.filter((event) => event.type === "handoff").at(-1)?.to, "done");
  assert.equal(result.answer, "The eight planned steps are complete.");
});
