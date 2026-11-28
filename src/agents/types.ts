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
}

export interface ReasoningResult {
  answer: string;
  trace: ReasoningTraceEvent[];
  metrics: ReasoningMetrics;
}

export interface ReasoningStrategy {
  name: string;
  run(input: ReasoningInput): Promise<ReasoningResult>;
}
