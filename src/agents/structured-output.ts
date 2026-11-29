import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { BaseLanguageModelInput } from "@langchain/core/language_models/base";
import { OutputParserException } from "@langchain/core/output_parsers";
import type { Runnable } from "@langchain/core/runnables";
import { z } from "zod";

type StructuredOutputMethod = "functionCalling" | "jsonMode";

export type StructuredOutputStage =
  | "Plan-and-Execute planner"
  | "Plan-and-Execute executor"
  | "Plan-and-Execute replanner"
  | "Reflection critic"
  | "Learning reflector";

function structuredOutput<T extends Record<string, unknown>>(
  model: BaseChatModel,
  schema: z.ZodType<T>,
  method: StructuredOutputMethod,
): Runnable<BaseLanguageModelInput, T> {
  const createRunnable = model.withStructuredOutput.bind(model) as (
    outputSchema: z.ZodType<T>,
    config: { method: StructuredOutputMethod },
  ) => Runnable<BaseLanguageModelInput, T>;
  return createRunnable(schema, { method });
}

function isStructuredOutputParseError(error: unknown): boolean {
  if (
    error instanceof OutputParserException ||
    error instanceof SyntaxError ||
    error instanceof z.ZodError
  ) {
    return true;
  }
  return (
    error instanceof Error &&
    /failed to parse|no (?:structured output|tool calls?|tool call).*found/i.test(
      error.message,
    )
  );
}

export async function invokeStructuredOutput<
  T extends Record<string, unknown>,
>(
  model: BaseChatModel,
  schema: z.ZodType<T>,
  input: BaseLanguageModelInput,
  stage: StructuredOutputStage,
): Promise<{ output: T; llmCalls: number }> {
  try {
    return {
      output: await structuredOutput(model, schema, "functionCalling").invoke(input),
      llmCalls: 1,
    };
  } catch (primaryError) {
    if (!isStructuredOutputParseError(primaryError)) {
      throw new Error(`${stage} structured-output call failed.`, {
        cause: primaryError,
      });
    }

    try {
      return {
        output: await structuredOutput(model, schema, "jsonMode").invoke(input),
        llmCalls: 2,
      };
    } catch (fallbackError) {
      throw new Error(
        `${stage} could not produce valid structured output after function-calling and JSON-mode attempts.`,
        { cause: new AggregateError([primaryError, fallbackError]) },
      );
    }
  }
}
