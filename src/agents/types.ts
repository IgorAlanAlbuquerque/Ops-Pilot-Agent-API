import type { StructuredToolInterface } from "@langchain/core/tools";
import { z } from "zod";

export type OperationalToolName =
  | "list_alerts"
  | "list_incidents"
  | "open_incident"
  | "resolve_incident"
  | "consult_runbook"
  | "check_provider_status";

export type PlanStep = string;

export const responseStyleSchema = z.enum(["plain", "structured"]).default("plain");

export const reasoningInputSchema = z.object({
  input: z.string().trim().min(1),
  maxIterations: z.number().int().positive(),
  responseStyle: responseStyleSchema,
});

export type ReasoningInput = z.input<typeof reasoningInputSchema>;
export type ResponseStyle = z.infer<typeof responseStyleSchema>;

export interface ThoughtTraceEvent {
  type: "thought";
  content: string;
}

export interface ActionTraceEvent {
  type: "action";
  tool: OperationalToolName | string;
  args: Record<string, unknown>;
}

export interface ObservationTraceEvent {
  type: "observation";
  content: string;
}

export interface PlanTraceEvent {
  type: "plan";
  steps: PlanStep[];
}

export interface CritiqueTraceEvent {
  type: "critique";
  source: "replanner";
  content: string;
  decision: "follow" | "adjust" | "end";
  remainingSteps: PlanStep[];
}

export interface ReflectionCritiqueTraceEvent {
  type: "critique";
  source: "reflection";
  content: string;
  approved: boolean;
  feedback: string;
  reflection: number;
}

export interface AnswerTraceEvent {
  type: "answer";
  content: string;
  approved?: boolean;
}

export type TraceEvent =
  | ThoughtTraceEvent
  | ActionTraceEvent
  | ObservationTraceEvent
  | PlanTraceEvent
  | CritiqueTraceEvent
  | ReflectionCritiqueTraceEvent
  | AnswerTraceEvent;

export type ReasoningTraceEvent = TraceEvent;

export interface ReasoningMetrics {
  llmCalls: number;
  latencyMs: number;
  /** Real prompt tokens of the run's first model call; null when the provider reported none. */
  promptTokens?: number | null;
  /** chars/4 estimate of the first call's fixed parts (feature 012). */
  firstCallEstimate?: { instructions: number; tools: number };
}

export interface ReasoningResult {
  answer: string;
  trace: ReasoningTraceEvent[];
  metrics: ReasoningMetrics;
}

/**
 * Per-run extras passed alongside the input. Kept separate from `ReasoningInput`, which is
 * Zod-parsed (unknown keys stripped) and must stay serializable.
 */
export interface ReasoningRunContext {
  /** Additional tools offered for this run only (e.g. tools bound to the requesting user). */
  extraTools?: readonly StructuredToolInterface[];
}

export interface ReasoningStrategy {
  name: string;
  run(input: ReasoningInput, context?: ReasoningRunContext): Promise<ReasoningResult>;
}
