import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { z } from "zod";
import { createModel } from "./model.ts";
import { invokeStructuredOutput } from "./structured-output.ts";
import { lastText } from "./trace.ts";
import { STRUCTURED_ANSWER_STYLE } from "./answer-style.ts";
import { reasoningInputSchema } from "./types.ts";
import type {
  ReasoningResult,
  ReasoningStrategy,
  ReasoningTraceEvent,
} from "./types.ts";

const reflectionOptionsSchema = z.object({
  maxReflections: z.number().int().nonnegative().default(2),
});

const criticSchema = z
  .object({
    approved: z.boolean().describe("Whether the answer is supported by evidence."),
    feedback: z
      .string()
      .trim()
      .describe("If rejected, provide specific and actionable corrections."),
  })
  .superRefine((decision, context) => {
    if (!decision.approved && decision.feedback.length === 0) {
      context.addIssue({
        code: "custom",
        message: "Rejected answers require actionable feedback.",
        path: ["feedback"],
      });
    }
  });

type CriticDecision = z.infer<typeof criticSchema>;

export interface ReflectionOptions {
  maxReflections?: number;
  modelFactory?: () => BaseChatModel;
}

const CRITIC_PROMPT = [
  "You are an operational answer critic.",
  "Evaluate the candidate only against the supplied trace observations.",
  "Previous critique events are feedback, not factual evidence.",
  "Do not use outside knowledge or infer facts that the observations do not support.",
  "If observations are absent or insufficient, reject unsupported claims and give specific, actionable feedback.",
  "Approve only when the operational claims in the answer are supported by the observations.",
].join(" ");

const REGENERATION_PROMPT = [
  "Revise the operator-facing answer using only the supplied request and trace observations.",
  "Apply the critic feedback, but do not add facts that the observations do not support.",
  "Return only the revised answer. Do not call tools or describe hidden reasoning.",
].join(" ");

function observationsOf(trace: readonly ReasoningTraceEvent[]): string[] {
  return trace.flatMap((event) =>
    event.type === "observation" ? [event.content] : [],
  );
}

type CritiqueSummary =
  | { source: "reflection"; approved: boolean; feedback: string }
  | { source: "replanner"; decision: "follow" | "adjust" | "end"; content: string };

function critiquesOf(trace: readonly ReasoningTraceEvent[]): CritiqueSummary[] {
  const summaries: CritiqueSummary[] = [];
  for (const event of trace) {
    if (event.type !== "critique") {
      continue;
    }
    if (event.source === "reflection") {
      summaries.push({
        source: event.source,
        approved: event.approved,
        feedback: event.feedback,
      });
      continue;
    }
    summaries.push({
      source: event.source,
      decision: event.decision,
      content: event.content,
    });
  }
  return summaries;
}

function markFinalAnswer(
  trace: ReasoningTraceEvent[],
  answer: string,
  approved: boolean,
): void {
  for (let index = trace.length - 1; index >= 0; index -= 1) {
    const event = trace[index];
    if (event?.type === "answer") {
      trace[index] = { ...event, content: answer, approved };
      return;
    }
  }
  trace.push({ type: "answer", content: answer, approved });
}

function optionsError(error: z.ZodError): Error {
  const details = error.issues
    .map((issue) => `${issue.path.join(".") || "options"}: ${issue.message}`)
    .join("; ");
  return new Error(`Invalid Reflection options: ${details}`, { cause: error });
}

function validateOptions(options: ReflectionOptions | undefined): {
  maxReflections: number;
  modelFactory: () => BaseChatModel;
} {
  const parsed = reflectionOptionsSchema.safeParse({
    maxReflections: options?.maxReflections,
  });
  if (!parsed.success) {
    throw optionsError(parsed.error);
  }
  return {
    maxReflections: parsed.data.maxReflections,
    modelFactory: options?.modelFactory ?? createModel,
  };
}

function finalResult(
  base: ReasoningResult,
  answer: string,
  trace: ReasoningTraceEvent[],
  additionalLlmCalls: number,
  startedAt: number,
): ReasoningResult {
  return {
    answer,
    trace,
    metrics: {
      // Keeps the base run's promptTokens and firstCallEstimate: the critic and regeneration
      // calls come after the first call, so they only add to llmCalls (feature 012, FR-003).
      ...base.metrics,
      llmCalls: base.metrics.llmCalls + additionalLlmCalls,
      latencyMs: Date.now() - startedAt,
    },
  };
}

export function withReflection(
  strategy: ReasoningStrategy,
  options?: ReflectionOptions,
): ReasoningStrategy {
  const { maxReflections, modelFactory } = validateOptions(options);

  return {
    name: `reflect:${strategy.name}`,
    async run(input, context) {
      const request = reasoningInputSchema.parse(input);
      const startedAt = Date.now();
      const base = await strategy.run(request, context);
      if (maxReflections === 0) {
        return {
          ...base,
          metrics: {
            ...base.metrics,
            latencyMs: Date.now() - startedAt,
          },
        };
      }

      const model = modelFactory();
      const trace = [...base.trace];
      let answer = base.answer;
      let additionalLlmCalls = 0;

      for (let reflection = 1; reflection <= maxReflections; reflection += 1) {
        const criticResult = await invokeStructuredOutput<CriticDecision>(
          model,
          criticSchema,
          [
            { role: "system", content: CRITIC_PROMPT },
            {
              role: "user",
              content: JSON.stringify({
                request: request.input,
                observations: observationsOf(trace),
                previousCritiques: critiquesOf(trace),
                answer,
              }),
            },
          ],
          "Reflection critic",
        );
        additionalLlmCalls += criticResult.llmCalls;
        const validatedDecision = criticSchema.safeParse(criticResult.output);
        if (!validatedDecision.success) {
          throw new Error(
            "Reflection critic returned invalid structured output.",
            { cause: validatedDecision.error },
          );
        }
        const decision = validatedDecision.data;
        trace.push({
          type: "critique",
          source: "reflection",
          content: decision.approved
            ? "Critic approved the answer."
            : decision.feedback,
          approved: decision.approved,
          feedback: decision.feedback,
          reflection,
        });

        if (decision.approved) {
          markFinalAnswer(trace, answer, true);
          return finalResult(
            base,
            answer,
            trace,
            additionalLlmCalls,
            startedAt,
          );
        }

        const regeneration = await model.invoke([
          {
            role: "system",
            content: [
              REGENERATION_PROMPT,
              ...(request.responseStyle === "structured"
                ? [STRUCTURED_ANSWER_STYLE]
                : []),
            ].join(" "),
          },
          {
            role: "user",
            content: JSON.stringify({
              request: request.input,
              observations: observationsOf(trace),
              previousCritiques: critiquesOf(trace),
              previousAnswer: answer,
              feedback: decision.feedback,
            }),
          },
        ]);
        additionalLlmCalls += 1;
        answer = lastText([regeneration]);
        if (!answer) {
          throw new Error("Reflection regeneration returned an empty answer.");
        }
        trace.push({ type: "answer", content: answer, approved: false });
      }

      return finalResult(
        base,
        answer,
        trace,
        additionalLlmCalls,
        startedAt,
      );
    },
  };
}
