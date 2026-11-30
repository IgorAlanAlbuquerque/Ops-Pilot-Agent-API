import express from "express";
import type { ErrorRequestHandler, Express } from "express";
import { z } from "zod";
import { RECALL_LIMIT, userIdSchema } from "../memory/memory-store.ts";
import {
  ConversationNotFoundError,
  ModelUnavailableError,
  UnknownStrategyError,
  type ChatRequest,
  type ChatRunOptions,
} from "../services/chat.ts";

const chatRequestSchema = z.object({
  message: z.string().trim().min(1),
  // Optional override (feature 015): no default. Omitted → the router chooses; a blank value trims
  // to "" and reaches the service, which rejects it with 422 as an unknown strategy.
  strategy: z.string().trim().optional(),
  reflect: z.boolean().default(false),
  conversationId: z.uuid().optional(),
  userId: userIdSchema.optional(),
});

// Every `/chat` trace event names the graph node that produced it (feature 015).
const nodeSchema = z.enum([
  "context",
  "router",
  "react",
  "plan-and-execute",
  "reflection",
  "response",
]);

const traceEventSchema = z.union([
  z.object({ type: z.literal("thought"), node: nodeSchema, content: z.string() }),
  z.object({
    type: z.literal("action"),
    node: nodeSchema,
    tool: z.string(),
    args: z.record(z.string(), z.unknown()),
  }),
  z.object({ type: z.literal("observation"), node: nodeSchema, content: z.string() }),
  z.object({ type: z.literal("plan"), node: nodeSchema, steps: z.array(z.string()) }),
  z.object({
    type: z.literal("critique"),
    node: nodeSchema,
    source: z.literal("replanner"),
    content: z.string(),
    decision: z.enum(["follow", "adjust", "end"]),
    remainingSteps: z.array(z.string()),
  }),
  z.object({
    type: z.literal("critique"),
    node: nodeSchema,
    source: z.literal("reflection"),
    content: z.string(),
    approved: z.boolean(),
    feedback: z.string(),
    reflection: z.number().int().positive(),
  }),
  z.object({
    type: z.literal("answer"),
    node: nodeSchema,
    content: z.string(),
    approved: z.boolean().optional(),
  }),
  // Chat-level event: the turn folded a batch of older messages into the summary (feature 013).
  z.object({
    type: z.literal("summarize"),
    node: nodeSchema,
    coveredMessages: z.number().int().positive(),
    summarizedMessages: z.number().int().positive(),
    content: z.string().min(1),
  }),
  // Chat-level event: the router (or an override) chose the strategy for this turn (feature 015).
  z.object({
    type: z.literal("route"),
    node: nodeSchema,
    route: z.enum(["react", "plan-and-execute", "reflection"]),
    reason: z.string().min(1).max(281),
    override: z.boolean(),
  }),
  // Chat-level event: the reserve model took over a call in this node's step (feature 016).
  z.object({
    type: z.literal("fallback"),
    node: nodeSchema,
    from: z.string().min(1),
    to: z.string().min(1),
    reason: z.enum(["timeout", "rate_limit", "server_error", "request_rejected", "network"]),
    attempts: z.number().int().min(1).max(3),
    succeeded: z.boolean(),
  }),
]);

const chatResultSchema = z.object({
  conversationId: z.uuid(),
  answer: z.string(),
  trace: z.array(traceEventSchema),
  metrics: z.object({
    // Every model call of the turn: the strategy's, the summarizer's and the router's (feature 015).
    llmCalls: z.number().int().nonnegative(),
    latencyMs: z.number().nonnegative(),
    /**
     * The messages sent word for word: the recent window plus any that left it and wait for their
     * batch to be summarized, so it has no fixed cap (feature 013).
     */
    historyMessages: z.number().int().nonnegative(),
    recalledMemories: z.number().int().min(0).max(RECALL_LIMIT),
    /** The configured id of the model that answered, or null (feature 016). */
    modelUsed: z.string().min(1).nullable(),
    /** Real count from the provider for the turn's first model call (feature 012). */
    promptTokens: z.number().int().nonnegative().nullable(),
    /** chars/4 estimate by source; `method` labels it as an estimate (feature 012). */
    contextBreakdown: z.object({
      method: z.literal("chars/4"),
      instructions: z.number().int().nonnegative(),
      tools: z.number().int().nonnegative(),
      memories: z.number().int().nonnegative(),
      summary: z.number().int().nonnegative(),
      history: z.number().int().nonnegative(),
      message: z.number().int().nonnegative(),
      total: z.number().int().nonnegative(),
    }),
    /** What the per-section context limits cut on this turn (feature 014). */
    contextTrim: z.object({
      historyMessagesDropped: z.number().int().nonnegative(),
      memoriesDropped: z.number().int().min(0).max(RECALL_LIMIT),
      summaryTruncated: z.boolean(),
    }),
  }),
});

export interface ChatAppOptions {
  chatService: {
    run(request: ChatRequest, options?: ChatRunOptions): Promise<unknown>;
  };
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 180_000;

class RequestTimeoutError extends Error {
  constructor() {
    super("Request timed out");
    this.name = "RequestTimeoutError";
  }
}

function isMalformedJson(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "type" in error &&
    error.type === "entity.parse.failed"
  );
}

/**
 * Finds a `ModelUnavailableError` anywhere in an error's `cause` chain or in an `AggregateError`'s
 * `errors` (feature 016). A strategy may wrap the exhaustion — for example `invokeStructuredOutput`
 * rethrows it as a `StructuredOutputError` with the original as `cause`. The walk is cycle-safe and
 * bounded in depth, so a self-referencing `cause` cannot loop.
 */
export function findModelUnavailable(
  error: unknown,
  seen: Set<unknown> = new Set(),
  depth = 0,
): ModelUnavailableError | undefined {
  if (error === null || typeof error !== "object" || depth > 8 || seen.has(error)) {
    return undefined;
  }
  seen.add(error);
  if (error instanceof ModelUnavailableError) {
    return error;
  }
  if (error instanceof AggregateError) {
    for (const inner of error.errors) {
      const found = findModelUnavailable(inner, seen, depth + 1);
      if (found) {
        return found;
      }
    }
  }
  if ("cause" in error) {
    return findModelUnavailable((error as { cause: unknown }).cause, seen, depth + 1);
  }
  return undefined;
}

/**
 * Races `operation` against the deadline. When the deadline fires, the signal handed to the
 * operation is aborted so late work (for example storing a conversation turn) can be skipped.
 */
function runWithDeadline<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const controller = new AbortController();
  const execution = Promise.resolve().then(() => operation(controller.signal));
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort(new RequestTimeoutError());
      reject(new RequestTimeoutError());
    }, timeoutMs);
  });
  return Promise.race([execution, deadline]).finally(() => {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  });
}

export function createChatApp(options: ChatAppOptions): Express {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error("timeoutMs must be a positive finite number.");
  }

  const app = express();
  app.use(express.json());
  app.post("/chat", async (request, response, next) => {
    const parsed = chatRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ issues: parsed.error.issues });
      return;
    }

    try {
      const result = chatResultSchema.parse(
        await runWithDeadline(
          (signal) => options.chatService.run(parsed.data, { signal }),
          timeoutMs,
        ),
      );
      response.status(200).json({
        conversationId: result.conversationId,
        answer: result.answer,
        trace: result.trace,
        metrics: result.metrics,
      });
    } catch (error) {
      next(error);
    }
  });
  const errorHandler: ErrorRequestHandler = (error, _request, response, next) => {
    if (response.headersSent) {
      next(error);
      return;
    }
    if (isMalformedJson(error)) {
      response.status(400).json({
        issues: [
          {
            code: "invalid_json",
            path: [],
            message: "Malformed JSON body",
          },
        ],
      });
      return;
    }
    if (error instanceof UnknownStrategyError) {
      response.status(422).json({
        error: "Unknown strategy",
        strategy: error.strategy,
      });
      return;
    }
    if (error instanceof ConversationNotFoundError) {
      response.status(404).json({
        error: "Conversation not found",
        conversationId: error.conversationId,
      });
      return;
    }
    if (error instanceof RequestTimeoutError) {
      response.status(504).json({ error: "Request timed out" });
      return;
    }
    // No model could answer (feature 016). Checked after the timeout, so a turn that ran out of time
    // keeps its 504. The body carries no model ids or provider text; those go only to the log.
    const unavailable = findModelUnavailable(error);
    if (unavailable) {
      console.error("Chat request failed: no model available.", {
        models: unavailable.models,
        error: error instanceof Error ? error.name : typeof error,
      });
      response.status(503).json({ error: "Model unavailable" });
      return;
    }

    console.error("Chat request failed.", error);
    response.status(500).json({ error: "Chat processing failed" });
  };
  app.use(errorHandler);
  return app;
}
