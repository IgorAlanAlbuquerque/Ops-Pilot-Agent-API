import assert from "node:assert/strict";
import test from "node:test";
import { createLogger } from "./logger.ts";

test("writes exactly one newline-delimited JSON event with safe metadata", () => {
  const lines: string[] = [];
  const logger = createLogger({
    now: () => new Date("2026-12-02T10:00:00.000Z"),
    write: (line) => lines.push(line),
  });

  logger.info({
    event: "chat.request.completed",
    requestId: "89f93751-e0c9-4c8d-b607-371150e479d4",
    node: "response",
    type: "done",
    route: "react",
    tokens: 17,
  });

  assert.equal(lines.length, 1);
  assert.ok(lines[0]?.endsWith("\n"));
  assert.deepEqual(JSON.parse(lines[0]!.trim()), {
    timestamp: "2026-12-02T10:00:00.000Z",
    level: "info",
    event: "chat.request.completed",
    requestId: "89f93751-e0c9-4c8d-b607-371150e479d4",
    node: "response",
    type: "done",
    route: "react",
    tokens: 17,
  });
});

test("does not serialize unexpected fields containing trace or error payloads", () => {
  const lines: string[] = [];
  const logger = createLogger({ write: (line) => lines.push(line) });
  const unsafe = {
    event: "chat.request.failed",
    requestId: "89f93751-e0c9-4c8d-b607-371150e479d4",
    node: "response",
    type: "failed",
    errorType: "ChatProcessingError",
    content: "private conversation",
    payload: { token: "secret" },
    error: new Error("private provider response"),
  } as const;

  logger.error(unsafe);

  assert.equal(lines.length, 1);
  assert.ok(!lines[0]?.includes("private"));
  assert.ok(!lines[0]?.includes("secret"));
  assert.deepEqual(JSON.parse(lines[0]!.trim()), {
    timestamp: JSON.parse(lines[0]!).timestamp,
    level: "error",
    event: "chat.request.failed",
    requestId: "89f93751-e0c9-4c8d-b607-371150e479d4",
    node: "response",
    type: "failed",
    errorType: "ChatProcessingError",
  });
});

test("rejects event names that are not in the operational metadata allow-list", () => {
  const logger = createLogger({ write: () => {} });
  assert.throws(() => logger.info({ event: "private user message" }));
});
