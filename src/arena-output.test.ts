import assert from "node:assert/strict";
import test from "node:test";
import { formatArenaReport, type ArenaRunResult } from "./arena.ts";

test("arena report renders complete results and trace events in order", () => {
  const actionArgs = {
    status: "firing",
    filters: { severity: ["critical", "high"] },
  };
  const run: ArenaRunResult = {
    strategy: "react",
    result: {
      answer: "There are two critical alerts firing.",
      trace: [
        { type: "thought", content: "Inspect firing alerts." },
        { type: "plan", steps: ["List the firing alerts.", "Count critical alerts."] },
        { type: "action", tool: "list_alerts", args: actionArgs },
        { type: "observation", content: "Two critical alerts are firing." },
        {
          type: "critique",
          source: "replanner",
          content: "The remaining work is complete.",
          decision: "end",
          remainingSteps: [],
        },
        {
          type: "critique",
          source: "reflection",
          content: "The answer needs a concise conclusion.",
          approved: false,
          feedback: "State the count before the severity.",
          reflection: 1,
        },
        { type: "answer", content: "There are two critical alerts firing." },
      ],
      metrics: { llmCalls: 4, latencyMs: 42 },
    },
  };

  const output = formatArenaReport([run]);

  assert.match(output, /Resultados da Arena/);
  assert.match(output, /=== Estratégia: react ===/);
  assert.match(output, /Resposta\nThere are two critical alerts firing\./);
  assert.match(output, /Chamadas de LLM: 4/);
  assert.match(output, /Latência: 42 ms/);
  assert.match(output, /Argumentos: \{\n\s+"status": "firing",\n\s+"filters": \{\n\s+"severity": \[/);
  assert.match(output, /"critical",\n\s+"high"/);
  assert.match(output, /State the count before the severity\./);
  assert.match(output, /Etapas restantes:/);

  const labels = [
    "[Pensamento]",
    "[Plano]",
    "[Ação]",
    "[Observação]",
    "[Crítica]",
    "[Crítica]",
    "[Resposta]",
  ];
  const positions = labels.map((label) => output.indexOf(label));
  assert.ok(positions.every((position) => position >= 0));
  assert.deepEqual(positions, [...positions].sort((left, right) => left - right));
});

test("arena report separates strategies and explicitly renders an empty trace", () => {
  const output = formatArenaReport([
    {
      strategy: "react",
      result: {
        answer: "First answer",
        trace: [],
        metrics: { llmCalls: 1, latencyMs: 2 },
      },
    },
    {
      strategy: "plan-and-execute",
      result: {
        answer: "Second answer",
        trace: [],
        metrics: { llmCalls: 3, latencyMs: 8 },
      },
    },
  ]);

  assert.match(output, /=== Estratégia: react ===/);
  assert.match(output, /=== Estratégia: plan-and-execute ===/);
  assert.match(output, /Nenhum evento de trace registrado\./);
  assert.ok(output.indexOf("=== Estratégia: react ===") < output.indexOf("=== Estratégia: plan-and-execute ==="));
  assert.equal((output.match(/Nenhum evento de trace registrado\./g) ?? []).length, 2);
});
