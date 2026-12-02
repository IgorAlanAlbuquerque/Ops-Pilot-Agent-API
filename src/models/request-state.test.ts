import assert from "node:assert/strict";
import test from "node:test";
import {
  requestStateResponseSchema,
  sinceDurationSchema,
} from "./request-state.ts";

test("validates integer since durations from one minute through 30 days", () => {
  for (const since of ["1m", "24h", "30d", "720h"]) {
    assert.equal(sinceDurationSchema.safeParse(since).success, true, since);
  }

  for (const since of ["", "0m", "30s", "1.5h", "31d", "721h", "24H"]) {
    assert.equal(sinceDurationSchema.safeParse(since).success, false, since);
  }
});

test("validates request-state response aggregate constraints and null groups", () => {
  const response = {
    summary: {
      since: "24h",
      from: "2026-12-01T14:00:00.000Z",
      to: "2026-12-02T14:00:00.000Z",
      total: 1,
      errors: 0,
      promptTokens: 0,
      requestsWithPromptTokens: 0,
      cost: null,
      p50DurationMs: 42,
      p95DurationMs: 42,
    },
    byRoute: [
      {
        route: null,
        total: 1,
        errors: 0,
        promptTokens: 0,
        requestsWithPromptTokens: 0,
        cost: null,
        p50DurationMs: 42,
        p95DurationMs: 42,
      },
      {
        route: "team",
        total: 1,
        errors: 0,
        promptTokens: 17,
        requestsWithPromptTokens: 1,
        cost: null,
        p50DurationMs: 42,
        p95DurationMs: 42,
      },
    ],
    byModel: [
      {
        model: null,
        total: 1,
        errors: 0,
        promptTokens: 0,
        requestsWithPromptTokens: 0,
        cost: null,
        p50DurationMs: 42,
        p95DurationMs: 42,
      },
    ],
  };

  assert.equal(requestStateResponseSchema.safeParse(response).success, true);

  for (const invalid of [
    { ...response, summary: { ...response.summary, total: -1 } },
    { ...response, summary: { ...response.summary, promptTokens: -1 } },
    { ...response, summary: { ...response.summary, cost: -0.01 } },
    { ...response, summary: { ...response.summary, p50DurationMs: -1 } },
  ]) {
    assert.equal(requestStateResponseSchema.safeParse(invalid).success, false);
  }
});
