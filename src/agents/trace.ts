import { AIMessage, BaseMessage, ToolMessage } from "@langchain/core/messages";
import type { ReasoningTraceEvent } from "./types.ts";

function textFromContent(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .map((part: unknown) => {
      if (typeof part === "string") {
        return part;
      }
      if (
        typeof part === "object" &&
        part !== null &&
        "text" in part &&
        typeof part.text === "string"
      ) {
        return part.text;
      }
      return "";
    })
    .join("");
}

export function toTrace(messages: readonly BaseMessage[]): ReasoningTraceEvent[] {
  const trace: ReasoningTraceEvent[] = [];

  for (const message of messages) {
    if (message instanceof AIMessage) {
      const content = textFromContent(message.content).trim();
      const toolCalls = message.tool_calls ?? [];

      if (toolCalls.length > 0) {
        if (content) {
          trace.push({ type: "thought", content });
        }
        for (const call of toolCalls) {
          trace.push({
            type: "action",
            tool: call.name,
            args: call.args,
          });
        }
      } else if (content) {
        trace.push({ type: "answer", content });
      }
    } else if (message instanceof ToolMessage) {
      trace.push({
        type: "observation",
        content: textFromContent(message.content),
      });
    }
  }

  return trace;
}

export function lastText(messages: readonly BaseMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message instanceof AIMessage && (message.tool_calls?.length ?? 0) === 0) {
      const text = textFromContent(message.content).trim();
      if (text) {
        return text;
      }
    }
  }
  return "";
}

export function countAiMessages(messages: readonly BaseMessage[]): number {
  return messages.reduce(
    (count, message) => count + (message instanceof AIMessage ? 1 : 0),
    0,
  );
}
