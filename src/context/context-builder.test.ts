import assert from "node:assert/strict";
import test from "node:test";
import { composeInputWithHistory } from "../agents/conversation-history.ts";
import { composeInputWithMemories } from "../agents/memory-context.ts";
import {
  composeInputWithSummary,
  formatSummaryBlock,
} from "../agents/conversation-summary.ts";
import { formatHistoryBlock } from "../agents/conversation-history.ts";
import { formatMemoriesBlock } from "../agents/memory-context.ts";
import type { ConversationMessage } from "../models/conversation-store.ts";
import type { RecalledMemory } from "../memory/memory-store.ts";
import { estimateTokens } from "./tokens.ts";
import {
  buildContext,
  CONTEXT_BUDGET_ENV,
  DEFAULT_CONTEXT_BUDGETS,
  fitHistory,
  fitMemories,
  fitSummary,
  readContextBudgets,
  type ContextBudgets,
} from "./context-builder.ts";

function message(id: number, role: ConversationMessage["role"], content: string): ConversationMessage {
  return { id, conversationId: "c", role, content, createdAt: new Date(0) };
}

function recalled(id: string, fact: string, score: number): RecalledMemory {
  return { memory: { id, userId: "u", fact, createdAt: new Date(0) }, score };
}

const HUGE: ContextBudgets = { summary: 10_000, window: 10_000, memories: 10_000 };

// --- US1: buildContext bounds and invariants -----------------------------------------------------

test("with large limits the prompt is the exact pre-feature composition and nothing is cut", () => {
  const history = [message(1, "user", "Q1"), message(2, "assistant", "A1")];
  const memories = [recalled("m1", "F1", 0.9), recalled("m2", "F2", 0.7)];
  const summary = "Decisões: congelar deploys.";
  const built = buildContext({ message: "MSG", summary, history, memories }, HUGE);

  const expected = composeInputWithMemories(
    composeInputWithSummary(composeInputWithHistory("MSG", history), summary),
    memories,
  );
  assert.equal(built.prompt, expected);
  assert.deepEqual(built.history, history);
  assert.deepEqual(built.memories, memories);
  assert.equal(built.summary, summary);
  assert.deepEqual(built.trim, {
    historyMessagesDropped: 0,
    memoriesDropped: 0,
    summaryTruncated: false,
  });
});

test("with every section empty the prompt is the raw message and only message is estimated", () => {
  const built = buildContext({ message: "só a mensagem", summary: null, history: [], memories: [] }, HUGE);
  assert.equal(built.prompt, "só a mensagem");
  assert.equal(built.estimates.memories, 0);
  assert.equal(built.estimates.summary, 0);
  assert.equal(built.estimates.history, 0);
  assert.equal(built.estimates.message, estimateTokens("só a mensagem"));
});

test("each budgeted block estimate stays within its limit and matches its format block", () => {
  const history = Array.from({ length: 10 }, (_, i) => message(i + 1, i % 2 === 0 ? "user" : "assistant", `mensagem de conversa número ${i + 1} com texto`));
  const memories = [recalled("m1", "fato um razoavelmente longo", 0.9), recalled("m2", "fato dois também longo", 0.8), recalled("m3", "fato três mais longo ainda", 0.7)];
  const summary = "Decisões: muitas; ".repeat(40);
  const budgets: ContextBudgets = { summary: 25, window: 40, memories: 20 };
  const built = buildContext({ message: "pergunta final", summary, history, memories }, budgets);

  assert.ok(built.estimates.summary <= 25);
  assert.ok(built.estimates.history <= 40);
  assert.ok(built.estimates.memories <= 20);
  assert.equal(built.estimates.memories, estimateTokens(formatMemoriesBlock(built.memories)));
  assert.equal(built.estimates.summary, estimateTokens(formatSummaryBlock(built.summary)));
  assert.equal(built.estimates.history, estimateTokens(formatHistoryBlock(built.history)));
});

test("a very long message is never cut, whatever the limits", () => {
  const longMessage = "palavra ".repeat(1000).trim();
  for (const budgets of [{ summary: 0, window: 0, memories: 0 }, { summary: 1, window: 1, memories: 1 }]) {
    const built = buildContext(
      { message: longMessage, summary: "um resumo qualquer", history: [message(1, "user", "oi")], memories: [recalled("m1", "f", 0.9)] },
      budgets,
    );
    assert.ok(built.prompt.endsWith(longMessage));
    assert.equal(built.estimates.message, estimateTokens(longMessage));
  }
});

test("cutting one section leaves the other sections exactly as a build where only its limit is low", () => {
  const history = Array.from({ length: 8 }, (_, i) => message(i + 1, i % 2 === 0 ? "user" : "assistant", `mensagem ${i + 1} com algum conteúdo`));
  const memories = [recalled("m1", "fato A", 0.9), recalled("m2", "fato B", 0.6), recalled("m3", "fato C", 0.3)];
  const summary = "Resumo ".repeat(50);
  const sections = { message: "fim", summary, history, memories };

  const low: ContextBudgets = { summary: 20, window: 30, memories: 15 };
  const onlyWindowLow = buildContext(sections, { ...low, summary: 10_000, memories: 10_000 });
  const full = buildContext(sections, low);
  // The history cut is the same whether or not summary and memories are also cut (FR-008).
  assert.deepEqual(full.history, onlyWindowLow.history);
});

test("buildContext is deterministic and never mutates its inputs", () => {
  const history = [message(1, "user", "Q1"), message(2, "assistant", "A1"), message(3, "user", "Q2")];
  const memories = [recalled("m1", "F1", 0.9), recalled("m2", "F2", 0.4)];
  const sections = { message: "x", summary: "s", history, memories };
  const budgets: ContextBudgets = { summary: 5, window: 12, memories: 8 };

  const first = buildContext(sections, budgets);
  const second = buildContext(sections, budgets);
  assert.deepEqual(first, second);
  assert.equal(history.length, 3);
  assert.equal(memories.length, 2);
});

// --- US2: fitHistory cuts the oldest first, with no gaps ----------------------------------------

test("fitHistory keeps the newest unbroken run and drops the oldest first", () => {
  const six = Array.from({ length: 6 }, (_, i) => message(i + 1, i % 2 === 0 ? "user" : "assistant", `mensagem de tamanho fixo número ${i + 1}`));
  const lastThree = six.slice(3);
  const budget = estimateTokens(formatHistoryBlock(lastThree));
  assert.deepEqual(fitHistory(six, budget), lastThree);
});

test("fitHistory stops at the first message that does not fit, leaving no gap", () => {
  const msgs = [
    message(1, "user", "curta"),
    message(2, "assistant", "curta"),
    message(3, "user", "curta"),
    message(4, "assistant", "ENORME ".repeat(80)),
    message(5, "user", "penúltima curta"),
    message(6, "assistant", "última curta"),
  ];
  const lastTwo = msgs.slice(4);
  const budget = estimateTokens(formatHistoryBlock(lastTwo));
  // The large message 4 does not fit, so the walk stops there; the small 1–3 are never reached.
  assert.deepEqual(fitHistory(msgs, budget), lastTwo);
});

test("fitHistory returns [] when the newest message alone does not fit, and buildContext adds no header", () => {
  const msgs = [message(1, "user", "primeira"), message(2, "assistant", "uma resposta bem longa " .repeat(20))];
  assert.deepEqual(fitHistory(msgs, 1), []);
  const built = buildContext({ message: "nova", summary: null, history: msgs, memories: [] }, { summary: 0, window: 1, memories: 0 });
  assert.equal(built.history.length, 0);
  assert.equal(built.estimates.history, 0);
  assert.ok(!built.prompt.includes("Histórico recente"));
});

test("fitHistory with a budget of 0 keeps nothing and never shortens a message", () => {
  const msgs = [message(1, "user", "abc"), message(2, "assistant", "def")];
  assert.deepEqual(fitHistory(msgs, 0), []);
  const kept = fitHistory(msgs, estimateTokens(formatHistoryBlock(msgs)));
  assert.deepEqual(kept.map((m) => m.content), ["abc", "def"]);
});

// --- US2: fitMemories cuts the lowest score first -----------------------------------------------

test("fitMemories drops the lowest score first and keeps recall order", () => {
  const mem = [recalled("m1", "fato de tamanho fixo um", 0.9), recalled("m2", "fato de tamanho fixo doi", 0.5), recalled("m3", "fato de tamanho fixo tre", 0.7)];
  const budgetTwo = estimateTokens(formatMemoriesBlock([mem[0]!, mem[2]!]));
  const keptTwo = fitMemories(mem, budgetTwo);
  assert.deepEqual(keptTwo.map((m) => m.score), [0.9, 0.7]);

  const budgetOne = estimateTokens(formatMemoriesBlock([mem[0]!]));
  assert.deepEqual(fitMemories(mem, budgetOne).map((m) => m.score), [0.9]);
});

test("fitMemories breaks score ties by dropping the later recalled memory first", () => {
  const mem = [recalled("m1", "fato igualzinho A", 0.6), recalled("m2", "fato igualzinho B", 0.6)];
  const budgetOne = estimateTokens(formatMemoriesBlock([mem[0]!]));
  const kept = fitMemories(mem, budgetOne);
  assert.equal(kept.length, 1);
  assert.equal(kept[0]!.memory.fact, "fato igualzinho A");
});

test("fitMemories removes by score, not by size (no knapsack)", () => {
  // The small low-score memory is dropped first even though keeping it would fit; the large
  // high-score one then does not fit either, so nothing survives.
  const mem = [recalled("m1", "x", 0.3), recalled("m2", "fato enorme ".repeat(30), 0.9)];
  const budget = estimateTokens(formatMemoriesBlock([mem[0]!]));
  assert.deepEqual(fitMemories(mem, budget), []);
});

test("fitMemories keeps facts verbatim and drops everything under a budget below the header", () => {
  const mem = [recalled("m1", "fato preservado exatamente", 0.9)];
  assert.deepEqual(fitMemories(mem, estimateTokens(formatMemoriesBlock(mem)))[0]!.memory.fact, "fato preservado exatamente");
  assert.deepEqual(fitMemories(mem, 0), []);
  assert.deepEqual(fitMemories(mem, 1), []);
});

test("no dropped memory scores higher than a kept one, across a table of budgets", () => {
  const mem = [recalled("m1", "fato um", 0.2), recalled("m2", "fato dois", 0.9), recalled("m3", "fato tres", 0.55)];
  for (let budget = 0; budget <= estimateTokens(formatMemoriesBlock(mem)) + 2; budget += 1) {
    const kept = fitMemories(mem, budget);
    const keptIds = new Set(kept.map((m) => m.memory.id));
    const dropped = mem.filter((m) => !keptIds.has(m.memory.id));
    for (const k of kept) {
      for (const d of dropped) {
        assert.ok(k.score >= d.score, `budget ${budget}: kept ${k.score} < dropped ${d.score}`);
      }
    }
  }
});

// --- US2: fitSummary shortens, never touches the stored text ------------------------------------

test("fitSummary returns a fitting summary unchanged", () => {
  const summary = "Decisões: congelar deploys; Pendências: confirmar provedor.";
  assert.equal(fitSummary(summary, 10_000), summary);
});

test("fitSummary shortens an over-budget summary to fit, as a prefix of the original", () => {
  const summary = "decisão importante número ".repeat(40).trim();
  const result = fitSummary(summary, 40);
  assert.ok(result !== null && result !== summary);
  assert.ok(estimateTokens(formatSummaryBlock(result)) <= 40);
  const core = result!.slice(0, -1); // drop the trailing ellipsis
  assert.ok(summary.startsWith(core));
});

test("fitSummary leaves the summary out when even the header does not fit, or the budget is 0", () => {
  const summary = "Resumo com bastante conteúdo relevante para o plantão.";
  assert.equal(fitSummary(summary, 5), null);
  assert.equal(fitSummary(summary, 0), null);
});

test("fitSummary treats null and empty as no summary", () => {
  assert.equal(fitSummary(null, 100), null);
  assert.equal(fitSummary("", 100), null);
});

test("fitSummary always keeps the block within the budget, for every budget 0..60", () => {
  const summary = "palavra ".repeat(100).trim();
  for (let budget = 0; budget <= 60; budget += 1) {
    const result = fitSummary(summary, budget);
    assert.ok(estimateTokens(formatSummaryBlock(result ?? "")) <= budget, `budget ${budget}`);
  }
});

// --- US3: readContextBudgets --------------------------------------------------------------------

test("readContextBudgets returns the defaults for an empty environment, with no warnings", () => {
  const warnings: string[] = [];
  const budgets = readContextBudgets({}, (m) => warnings.push(m));
  assert.deepEqual(budgets, DEFAULT_CONTEXT_BUDGETS);
  assert.equal(warnings.length, 0);
});

test("readContextBudgets applies a valid override and keeps the other defaults", () => {
  const warnings: string[] = [];
  const budgets = readContextBudgets({ CONTEXT_BUDGET_WINDOW: "500" }, (m) => warnings.push(m));
  assert.deepEqual(budgets, { summary: 200, window: 500, memories: 300 });
  assert.equal(warnings.length, 0);
});

test("readContextBudgets trims whitespace, accepts 0, and treats blank as missing", () => {
  const warnings: string[] = [];
  assert.equal(readContextBudgets({ CONTEXT_BUDGET_SUMMARY: " 80 " }, (m) => warnings.push(m)).summary, 80);
  assert.equal(readContextBudgets({ CONTEXT_BUDGET_MEMORIES: "0" }, (m) => warnings.push(m)).memories, 0);
  assert.equal(readContextBudgets({ CONTEXT_BUDGET_WINDOW: "" }, (m) => warnings.push(m)).window, 1200);
  assert.equal(readContextBudgets({ CONTEXT_BUDGET_WINDOW: "   " }, (m) => warnings.push(m)).window, 1200);
  assert.equal(warnings.length, 0);
});

test("readContextBudgets falls back with one warning per invalid value, naming the setting", () => {
  for (const bad of ["-1", "1.5", "12abc", "1e3", "abc", "99999999999999999999"]) {
    const warnings: string[] = [];
    const budgets = readContextBudgets({ CONTEXT_BUDGET_WINDOW: bad }, (m) => warnings.push(m));
    assert.equal(budgets.window, 1200, `value ${bad}`);
    assert.equal(warnings.length, 1, `value ${bad}`);
    assert.ok(warnings[0]!.includes(CONTEXT_BUDGET_ENV.window));
    assert.ok(warnings[0]!.includes("1200"));
    assert.ok(!warnings[0]!.includes(bad), `warning must not echo the value ${bad}`);
  }
});

test("readContextBudgets reports one warning for each invalid setting and never throws", () => {
  const warnings: string[] = [];
  const budgets = readContextBudgets(
    { CONTEXT_BUDGET_SUMMARY: "x", CONTEXT_BUDGET_WINDOW: "-5", CONTEXT_BUDGET_MEMORIES: "2.2" },
    (m) => warnings.push(m),
  );
  assert.deepEqual(budgets, DEFAULT_CONTEXT_BUDGETS);
  assert.equal(warnings.length, 3);
});
