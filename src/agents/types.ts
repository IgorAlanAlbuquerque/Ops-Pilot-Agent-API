import type { StructuredToolInterface } from "@langchain/core/tools";
import { z } from "zod";
import type { FallbackReason } from "./model.ts";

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

export interface HandoffTraceEvent {
  type: "handoff";
  from: "supervisor";
  to: "analista" | "planejador" | "executor" | "done";
  brief: string;
}

export type TraceEvent =
  | ThoughtTraceEvent
  | ActionTraceEvent
  | ObservationTraceEvent
  | PlanTraceEvent
  | CritiqueTraceEvent
  | ReflectionCritiqueTraceEvent
  | AnswerTraceEvent
  | HandoffTraceEvent;

export type ReasoningTraceEvent = TraceEvent;

/**
 * Chat-level event (feature 013): the turn folded a batch of older messages into the conversation
 * summary. Strategies never emit it, so it stays out of `TraceEvent`/`ReasoningTraceEvent` and the
 * arena's formatter, the bench and the MCP server need no change.
 */
export interface SummarizeTraceEvent {
  type: "summarize";
  /** The summary's new covered_count: how many of the oldest messages it now covers. */
  coveredMessages: number;
  /** The size of the batch folded in on this turn. */
  summarizedMessages: number;
  /** The stored summary text. */
  content: string;
}

/**
 * The strategy nodes of the production graph. The base strategy routes are `react`,
 * `plan-and-execute`, and `team`; `reflection` wraps a react or plan-and-execute strategy.
 */
export type RouteName = "react" | "plan-and-execute" | "team" | "reflection";

/** The step of the production graph that produced a trace event (feature 015). */
export type GraphNodeName = "context" | "router" | RouteName | "response";

/**
 * Chat-level event (feature 015): the router chose the strategy for this turn. Exactly one per
 * `/chat` turn, after any `summarize` event and before the strategy's events. It is not a strategy
 * event, so it stays out of `ReasoningTraceEvent` and the arena/bench/MCP are unaffected.
 */
export interface RouteTraceEvent {
  type: "route";
  route: RouteName;
  /** A short justification; the router's, or a fixed override/fallback reason. */
  reason: string;
  /** True when the client chose the route (`strategy`/`reflect`); false for the router/fallback. */
  override: boolean;
}

/**
 * Chat-level event (feature 016): the reserve model took over one model call. The graph places it
 * at the start of the segment of the node whose call failed over. Strategies never emit it, so it
 * stays out of `ReasoningTraceEvent` and the arena/bench/MCP are unaffected.
 */
export interface FallbackTraceEvent {
  type: "fallback";
  /** The configured id of the model that failed, and of the reserve that took over. */
  from: string;
  to: string;
  reason: FallbackReason;
  /** Primary attempts made before the failover. */
  attempts: number;
  /** Whether the reserve produced an answer. */
  succeeded: boolean;
}

/**
 * A chat-level trace event with the `node` of the step that produced it (feature 015). `/chat`
 * returns these; strategies keep emitting bare `ReasoningTraceEvent`s, which the graph tags.
 */
export type ChatTraceEvent = (
  | ReasoningTraceEvent
  | SummarizeTraceEvent
  | RouteTraceEvent
  | FallbackTraceEvent
) & { node: GraphNodeName };

/**
 * The resolved choice of strategy for one turn (feature 015): from a client override, the router,
 * or the fallback. `llmCalls` counts the router's attempted model calls (0 on an override).
 */
export interface RouteDecision {
  route: RouteName;
  reason: string;
  override: boolean;
  /** The base strategy reflection wraps; set only when `route === "reflection"`. */
  reflectionBase?: "react" | "plan-and-execute" | "team";
  llmCalls: number;
}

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
