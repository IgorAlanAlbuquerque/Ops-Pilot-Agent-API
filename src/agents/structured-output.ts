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
  | "Learning reflector"
  | "Strategy router"
  | "Team supervisor"
  | "Team planner"
  | "Team executor";

/**
 * A structured-output call that could not produce a valid result (feature 015). `llmCalls` is the
 * number of model calls attempted: 1 when the function-calling call failed with a non-parse error,
 * 2 when both function-calling and JSON mode were tried. Callers add it to their own `llmCalls`.
 */
export class StructuredOutputError extends Error {
  constructor(message: string, readonly llmCalls: 1 | 2, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "StructuredOutputError";
  }
}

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
  options?: { signal?: AbortSignal },
): Promise<{ output: T; llmCalls: number }> {
  const config = options?.signal ? { signal: options.signal } : undefined;
  try {
    return {
      output: await structuredOutput(model, schema, "functionCalling").invoke(input, config),
      llmCalls: 1,
    };
  } catch (primaryError) {
    // An abort is never a parse failure: rethrow it as-is, with no wrapping and no JSON-mode retry
    // (feature 015), so the caller sees the AbortError and can distinguish it from a model failure.
    if (options?.signal?.aborted) {
      throw primaryError;
    }
    if (!isStructuredOutputParseError(primaryError)) {
      throw new StructuredOutputError(`${stage} structured-output call failed.`, 1, {
        cause: primaryError,
      });
    }

    try {
      return {
        output: await structuredOutput(model, schema, "jsonMode").invoke(input, config),
        llmCalls: 2,
      };
    } catch (fallbackError) {
      if (options?.signal?.aborted) {
        throw fallbackError;
      }
      throw new StructuredOutputError(
        `${stage} could not produce valid structured output after function-calling and JSON-mode attempts.`,
        2,
        { cause: new AggregateError([primaryError, fallbackError]) },
      );
    }
  }
}
