import assert from "node:assert/strict";
import test from "node:test";
import type { RequestStateRecord } from "../models/request-state.ts";
import { aggregateRequestGroups, aggregateRequestState } from "./request-state.ts";

function record(overrides: Partial<RequestStateRecord> = {}): RequestStateRecord {
  return {
    route: "react",
    modelUsed: "provider/model:free",
    promptTokens: 10,
    status: "ok",
    durationMs: 10,
    startedAt: "2026-12-02T10:00:00.000Z",
    ...overrides,
  };
}

test("aggregates counts, recorded prompt tokens, unknown costs, and nearest-rank durations", () => {
  const result = aggregateRequestState([
    record(),
    record({
      route: "plan-and-execute",
      modelUsed: "provider/model-paid",
      promptTokens: 23,
      status: "error",
      durationMs: 20,
    }),
    record({
      route: null,
      modelUsed: null,
      promptTokens: null,
      status: "error",
      durationMs: 40,
    }),
  ]);

  assert.deepEqual(result, {
    total: 3,
    errors: 2,
    promptTokens: 33,
    requestsWithPromptTokens: 2,
    cost: null,
    p50DurationMs: 20,
    p95DurationMs: 40,
  });
});

test("returns zero cost for empty or all-free data and null percentiles when empty", () => {
  assert.deepEqual(aggregateRequestState([]), {
    total: 0,
    errors: 0,
    promptTokens: 0,
    requestsWithPromptTokens: 0,
    cost: 0,
    p50DurationMs: null,
    p95DurationMs: null,
  });

  assert.deepEqual(aggregateRequestState([record({ promptTokens: null, durationMs: 15 })]), {
    total: 1,
    errors: 0,
    promptTokens: 0,
    requestsWithPromptTokens: 0,
    cost: 0,
    p50DurationMs: 15,
    p95DurationMs: 15,
  });
});

test("groups route and model aggregates with known keys sorted and unknown keys last", () => {
  const groups = aggregateRequestGroups([
    record({ durationMs: 100 }),
    record({ promptTokens: null, status: "error", durationMs: 300 }),
    record({
      route: "plan-and-execute",
      modelUsed: "provider/paid",
      promptTokens: 20,
      durationMs: 50,
    }),
    record({
      route: null,
      modelUsed: null,
      promptTokens: null,
      status: "error",
      durationMs: 400,
    }),
  ]);

  assert.deepEqual(groups.byRoute, [
    {
      route: "plan-and-execute",
      total: 1,
      errors: 0,
      promptTokens: 20,
      requestsWithPromptTokens: 1,
      cost: null,
      p50DurationMs: 50,
      p95DurationMs: 50,
    },
    {
      route: "react",
      total: 2,
      errors: 1,
      promptTokens: 10,
      requestsWithPromptTokens: 1,
      cost: 0,
      p50DurationMs: 100,
      p95DurationMs: 300,
    },
    {
      route: null,
      total: 1,
      errors: 1,
      promptTokens: 0,
      requestsWithPromptTokens: 0,
      cost: null,
      p50DurationMs: 400,
      p95DurationMs: 400,
    },
  ]);
  assert.deepEqual(groups.byModel, [
    {
      model: "provider/model:free",
      total: 2,
      errors: 1,
      promptTokens: 10,
      requestsWithPromptTokens: 1,
      cost: 0,
      p50DurationMs: 100,
      p95DurationMs: 300,
    },
    {
      model: "provider/paid",
      total: 1,
      errors: 0,
      promptTokens: 20,
      requestsWithPromptTokens: 1,
      cost: null,
      p50DurationMs: 50,
      p95DurationMs: 50,
    },
    {
      model: null,
      total: 1,
      errors: 1,
      promptTokens: 0,
      requestsWithPromptTokens: 0,
      cost: null,
      p50DurationMs: 400,
      p95DurationMs: 400,
    },
  ]);
});
