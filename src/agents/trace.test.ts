import assert from "node:assert/strict";
import test from "node:test";
import { AIMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";
import { countAiMessages, lastText, toTrace } from "./trace.ts";

test("ReAct messages become ordered observable trace events", () => {
  const messages = [
    new HumanMessage("Show all alerts."),
    new AIMessage({
      content: "I will inspect the alert state.",
      tool_calls: [
        {
          name: "list_alerts",
          args: { status: "all" },
          id: "call-1",
        },
      ],
    }),
    new ToolMessage({
      content: '[{"id":"alert-api-5xx"}]',
      tool_call_id: "call-1",
    }),
    new AIMessage("There are six alerts."),
  ];

  const trace = toTrace(messages);

  assert.deepEqual(
    trace.map((event) => event.type),
    ["thought", "action", "observation", "answer"],
  );
  assert.deepEqual(trace[1], {
    type: "action",
    tool: "list_alerts",
    args: { status: "all" },
  });
  assert.equal(lastText(messages), "There are six alerts.");
  assert.equal(countAiMessages(messages), 2);
});
