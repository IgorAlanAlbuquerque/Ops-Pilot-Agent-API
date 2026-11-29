import assert from "node:assert/strict";
import test from "node:test";
import type { BaseMessage } from "@langchain/core/messages";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import type { ConversationMessage } from "../models/conversation-store.ts";
import { createHistorySummarizer, formatSummarizePrompt } from "./history-summarizer.ts";

/** FakeListChatModel that records every prompt it receives. */
class CapturingModel extends FakeListChatModel {
  readonly prompts: BaseMessage[][] = [];

  constructor(params: ConstructorParameters<typeof FakeListChatModel>[0]) {
    super(params);
  }

  override async _generate(
    messages: BaseMessage[],
    ...args: Parameters<FakeListChatModel["_generate"]> extends [unknown, ...infer Rest] ? Rest : never
  ) {
    this.prompts.push(messages);
    return super._generate(messages, ...args);
  }
}

function batch(): ConversationMessage[] {
  return [
    { id: 1, conversationId: "c1", role: "user", content: "congelar deploys?", createdAt: new Date(0) },
    { id: 2, conversationId: "c1", role: "assistant", content: "deploys congelados", createdAt: new Date(0) },
  ];
}

test("formatSummarizePrompt carries the previous summary and the batch, oldest first", () => {
  const withPrevious = formatSummarizePrompt({ previous: "Fatos: INC-42 aberto.", messages: batch() });
  assert.ok(withPrevious.includes("Fatos: INC-42 aberto."));
  assert.ok(withPrevious.includes("Usuário: congelar deploys?"));
  assert.ok(withPrevious.includes("Assistente: deploys congelados"));
  assert.ok(
    withPrevious.indexOf("congelar deploys?") < withPrevious.indexOf("deploys congelados"),
    "oldest first",
  );
  assert.ok(withPrevious.indexOf("INC-42") < withPrevious.indexOf("congelar deploys?"));

  assert.ok(formatSummarizePrompt({ previous: null, messages: batch() }).includes("(nenhum)"));
});

test("the summarizer makes one call with a system and a user message and returns its text", async () => {
  const model = new CapturingModel({ responses: ["  Decisões: congelar deploys.  "] });
  const summarizer = createHistorySummarizer({ modelFactory: () => model });

  const summary = await summarizer.summarize({ previous: null, messages: batch() });

  assert.equal(summary, "Decisões: congelar deploys.");
  assert.equal(model.prompts.length, 1);
  const [prompt] = model.prompts;
  assert.equal(prompt?.length, 2);
  assert.equal(prompt?.[0]?.getType(), "system");
  assert.equal(prompt?.[1]?.getType(), "human");
  assert.equal(prompt?.[1]?.content, formatSummarizePrompt({ previous: null, messages: batch() }));
  // The system prompt states the merge rule, the budget and the credential rule.
  const system = String(prompt?.[0]?.content);
  assert.ok(system.includes("MESCLE"));
  assert.ok(system.includes("600"));
  assert.ok(system.toLowerCase().includes("credenciais"));
});

test("the model is created once across calls", async () => {
  let created = 0;
  const summarizer = createHistorySummarizer({
    modelFactory: () => {
      created += 1;
      return new FakeListChatModel({ responses: ["resumo 1", "resumo 2"] });
    },
  });

  await summarizer.summarize({ previous: null, messages: batch() });
  await summarizer.summarize({ previous: "resumo 1", messages: batch() });
  assert.equal(created, 1);
});

test("a model failure propagates so the caller can keep the previous summary", async () => {
  class FailingModel extends FakeListChatModel {
    override async _generate(): Promise<never> {
      throw new Error("provider down");
    }
  }
  const summarizer = createHistorySummarizer({
    modelFactory: () => new FailingModel({ responses: ["ignored"] }),
  });
  await assert.rejects(summarizer.summarize({ previous: null, messages: batch() }), /provider down/);
});
