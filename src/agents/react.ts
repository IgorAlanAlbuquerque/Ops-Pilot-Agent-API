import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { BaseMessage } from "@langchain/core/messages";
import { GraphRecursionError } from "@langchain/langgraph";
import { createReactAgent } from "@langchain/langgraph/prebuilt";
import { InMemoryOpsStore } from "../models/in-memory-ops-store.ts";
import type { OpsStore } from "../models/ops-store.ts";
import { createModel } from "./model.ts";
import type { FetchLike } from "../services/provider-status.ts";
import { createOpsTools } from "./tools.ts";
import { primarySeed } from "../services/seed-data.ts";
import {
  countAiMessages,
  lastText,
  toTrace,
} from "./trace.ts";
import { STRUCTURED_ANSWER_STYLE } from "./answer-style.ts";
import { estimateTokens, estimateToolDefinitions, FirstCallUsageRecorder } from "../context/tokens.ts";
import {
  reasoningInputSchema,
  type ReasoningResult,
  type ReasoningStrategy,
} from "./types.ts";

export interface ReactStrategyDependencies {
  store: OpsStore;
  modelFactory?: () => BaseChatModel;
  /** Network access for check_provider_status; defaults to the global fetch. */
  fetch?: FetchLike;
}

export function createReactStrategy(
  dependencies: ReactStrategyDependencies,
): ReasoningStrategy {
  return {
    name: "react",
    async run(input, context) {
      const {
        input: request,
        maxIterations,
        responseStyle,
      } = reasoningInputSchema.parse(input);
      const startedAt = Date.now();
      const model = (dependencies.modelFactory ?? createModel)();
      let executedToolCalls = 0;
      const tools = [
        ...Object.values(
          createOpsTools(dependencies.store, {
            fetch: dependencies.fetch,
            beforeToolCall: () => {
              if (executedToolCalls >= maxIterations) {
                blockedToolCall = true;
                return false;
              }
              executedToolCalls += 1;
              return true;
            },
          }),
        ),
        // Generic per-run tools (e.g. bound to the requesting user); the recursion limit still caps the loop.
        ...(context?.extraTools ?? []),
      ];
      const agent = createReactAgent({
        llm: model,
        tools,
        ...(responseStyle === "structured"
          ? { prompt: STRUCTURED_ANSWER_STYLE }
          : {}),
      });
      let lastMessages: BaseMessage[] = [];
      let reachedGraphLimit = false;
      let blockedToolCall = false;
      const recursionLimit = Math.min(12, maxIterations * 2 + 1);
      // Real prompt tokens of the first model call only (feature 012, clarification Q1 → B).
      const usage = new FirstCallUsageRecorder();

      try {
        const stream = await agent.stream(
          { messages: [{ role: "user", content: request }] },
          { recursionLimit, streamMode: "values", callbacks: [usage] },
        );
        for await (const state of stream) {
          lastMessages = state.messages;
        }
      } catch (error) {
        if (error instanceof GraphRecursionError) {
          reachedGraphLimit = true;
        } else {
          throw error;
        }
      }

      const trace = toTrace(lastMessages);
      const finalText = lastText(lastMessages);
      let answer = finalText;
      const limitReached =
        reachedGraphLimit ||
        blockedToolCall ||
        (!finalText && executedToolCalls >= maxIterations);
      if (limitReached) {
        answer = `Iteration limit reached after ${executedToolCalls} tool operation(s). ${finalText}`.trim();
      }
      if (!answer) {
        throw new Error("The reasoning model did not return a final answer.");
      }
      if (trace.at(-1)?.type !== "answer") {
        trace.push({ type: "answer", content: answer });
      }

      const result: ReasoningResult = {
        answer,
        trace,
        metrics: {
          llmCalls: countAiMessages(lastMessages),
          latencyMs: Date.now() - startedAt,
          promptTokens: usage.promptTokens,
          // The fixed parts of the first call: the system prompt and every tool definition offered.
          firstCallEstimate: {
            instructions: responseStyle === "structured" ? estimateTokens(STRUCTURED_ANSWER_STYLE) : 0,
            tools: estimateToolDefinitions(tools),
          },
        },
      };
      return result;
    },
  };
}

export const reactStrategy: ReasoningStrategy = {
  name: "react",
  async run(input, context) {
    return createReactStrategy({ store: new InMemoryOpsStore(primarySeed) }).run(input, context);
  },
};
