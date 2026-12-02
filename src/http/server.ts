import express from "express";
import type { ErrorRequestHandler, Express } from "express";
import { z } from "zod";
import { RECALL_LIMIT, userIdSchema } from "../memory/memory-store.ts";
import { log, type Logger } from "../obs/logger.ts";
import {
  requestRecordSchema,
  requestTraceEventSchema,
  type RequestStore,
} from "../models/request-store.ts";
import {
  requestStateResponseSchema,
  sinceDurationSchema,
} from "../models/request-state.ts";
import {
  ConversationNotFoundError,
  ModelUnavailableError,
  UnknownStrategyError,
  type ChatRequest,
  type ChatRunOptions,
} from "../services/chat.ts";
import { createRequestStateService } from "../services/request-state.ts";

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
  "team",
  "reflection",
  "response",
]);

const traceEventSchema = z.union([
  z.object({ type: z.literal("thought"), node: nodeSchema, content: z.string() }),
  z.object({
    type: z.literal("handoff"),
    node: z.literal("team"),
    from: z.literal("supervisor"),
    to: z.enum(["analista", "planejador", "executor", "done"]),
    brief: z.string().trim().min(1),
  }).strict(),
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
    route: z.enum(["react", "plan-and-execute", "team", "reflection"]),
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
  requestStore: RequestStore;
  logger?: Logger;
  timeoutMs?: number;
  now?: () => Date;
}

const DEFAULT_TIMEOUT_MS = 180_000;

class RequestTimeoutError extends Error {
  constructor() {
    super("Request timed out");
    this.name = "RequestTimeoutError";
  }
}

interface ChatRequestContext {
  id: string;
  startedAt: string;
  startedAtMs: number;
}

interface ChatRecordDetails {
  request?: ChatRequest;
  result?: z.infer<typeof chatResultSchema>;
}

interface ErrorResponse {
  statusCode: number;
  body: Record<string, unknown>;
  errorType: string;
}

function isMalformedJson(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "type" in error &&
    error.type === "entity.parse.failed"
  );
}

function responseForChatError(error: unknown): ErrorResponse {
  if (isMalformedJson(error)) {
    return {
      statusCode: 400,
      body: {
        issues: [{ code: "invalid_json", path: [], message: "Malformed JSON body" }],
      },
      errorType: "MalformedJsonError",
    };
  }
  if (error instanceof UnknownStrategyError) {
    return {
      statusCode: 422,
      body: { error: "Unknown strategy", strategy: error.strategy },
      errorType: "UnknownStrategyError",
    };
  }
  if (error instanceof ConversationNotFoundError) {
    return {
      statusCode: 404,
      body: { error: "Conversation not found", conversationId: error.conversationId },
      errorType: "ConversationNotFoundError",
    };
  }
  if (error instanceof RequestTimeoutError) {
    return {
      statusCode: 504,
      body: { error: "Request timed out" },
      errorType: "RequestTimeoutError",
    };
  }
  if (findModelUnavailable(error)) {
    return {
      statusCode: 503,
      body: { error: "Model unavailable" },
      errorType: "ModelUnavailableError",
    };
  }
  return {
    statusCode: 500,
    body: { error: "Chat processing failed" },
    errorType: "ChatProcessingError",
  };
}

function routeFromResult(result: z.infer<typeof chatResultSchema> | undefined) {
  return result?.trace.find((event) => event.type === "route")?.route ?? null;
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
  const logger = options.logger ?? log;
  const requestStateService = createRequestStateService({
    requestStore: options.requestStore,
    now: options.now ?? (() => new Date()),
  });
  const corsOrigins = new Set(
    (process.env.OPSPILOT_CORS_ORIGINS ?? "")
      .split(",")
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0),
  );
  app.use((request, response, next) => {
    const origin = request.headers.origin;
    if (typeof origin === "string" && corsOrigins.has(origin)) {
      response.setHeader("Access-Control-Allow-Origin", origin);
      response.setHeader("Vary", "Origin");
      response.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
      response.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization,X-Request-Id");
    }
    if (request.method === "OPTIONS") {
      response.status(204).end();
      return;
    }
    next();
  });
  app.use((request, response, next) => {
    if (
      request.method === "POST" &&
      (request.path === "/chat" || request.path === "/opspilot/chat")
    ) {
      const startedAt = new Date();
      const context: ChatRequestContext = {
        id: globalThis.crypto.randomUUID(),
        startedAt: startedAt.toISOString(),
        startedAtMs: performance.now(),
      };
      response.locals.chatRequestContext = context;
      response.setHeader("X-request-Id", context.id);
    }
    next();
  });
  app.use(express.json());
  const chatHandler = async (request: express.Request, response: express.Response, next: express.NextFunction): Promise<void> => {
    const context = response.locals.chatRequestContext as ChatRequestContext;
    const parsed = chatRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      await sendChatResponse(response, context, 400, { issues: parsed.error.issues }, {}, "ValidationError");
      return;
    }

    try {
      const result = chatResultSchema.parse(
        await runWithDeadline(
          (signal) => options.chatService.run(parsed.data, { signal }),
          timeoutMs,
        ),
      );
      await sendChatResponse(response, context, 200, {
        conversationId: result.conversationId,
        answer: result.answer,
        trace: result.trace,
        metrics: result.metrics,
      }, { request: parsed.data, result });
    } catch (error) {
      const mapped = responseForChatError(error);
      await sendChatResponse(
        response,
        context,
        mapped.statusCode,
        mapped.body,
        { request: parsed.data },
        mapped.errorType,
      );
    }
  };
  app.post("/chat", chatHandler);
  app.post("/opspilot/chat", chatHandler);
  app.get("/requests/:id", async (request, response, next) => {
    const parsedId = z.uuid().safeParse(request.params.id);
    if (!parsedId.success) {
      response.status(400).json({ issues: parsedId.error.issues });
      return;
    }
    try {
      const stored = await options.requestStore.get(parsedId.data);
      if (stored === null) {
        response.status(404).json({ error: "Request not found" });
        return;
      }
      const result = z
        .object({ request: requestRecordSchema, trace: z.array(requestTraceEventSchema) })
        .parse(stored);
      response.status(200).json(result);
    } catch (error) {
      next(error);
    }
  });
  app.get("/state", async (request, response, next) => {
    const parsedSince = sinceDurationSchema.safeParse(request.query.since ?? "24h");
    if (!parsedSince.success) {
      response.status(400).json({ issues: parsedSince.error.issues });
      return;
    }

    try {
      const result = requestStateResponseSchema.parse(
        await requestStateService.get(parsedSince.data),
      );
      response.status(200).json(result);
    } catch (error) {
      next(error);
    }
  });

  async function sendChatResponse(
    response: Parameters<ErrorRequestHandler>[2],
    context: ChatRequestContext,
    statusCode: number,
    body: Record<string, unknown>,
    details: ChatRecordDetails = {},
    errorType?: string,
  ): Promise<void> {
    const { request: chatRequest, result } = details;
    const route = routeFromResult(result);
    const metrics = result?.metrics;
    const record = requestRecordSchema.parse({
      id: context.id,
      userId: chatRequest?.userId ?? null,
      route,
      modelUsed: metrics?.modelUsed ?? null,
      promptTokens: metrics?.promptTokens ?? null,
      latencyMs: metrics?.latencyMs ?? null,
      status: statusCode >= 200 && statusCode < 300 ? "ok" : "error",
      statusCode,
      durationMs: Math.max(0, performance.now() - context.startedAtMs),
      startedAt: context.startedAt,
      completedAt: new Date(Math.max(Date.now(), Date.parse(context.startedAt))).toISOString(),
      metrics: metrics === undefined ? null : { ...metrics },
    });

    try {
      await options.requestStore.save(record, result?.trace ?? []);
    } catch {
      logger.error({
        event: "chat.request.persist_failed",
        requestId: context.id,
        node: "response",
        type: "failed",
        statusCode: 500,
        errorType: "RequestPersistenceError",
      });
      response.status(500).json({ error: "Chat processing failed", requestId: context.id });
      return;
    }

    if (errorType === undefined) {
      logger.info({
        event: "chat.request.completed",
        requestId: context.id,
        node: "response",
        type: "done",
        route: record.route ?? undefined,
        tokens: record.promptTokens,
        statusCode,
        durationMs: record.durationMs,
      });
    } else {
      logger.error({
        event: "chat.request.failed",
        requestId: context.id,
        node: "response",
        type: "failed",
        statusCode,
        durationMs: record.durationMs,
        errorType,
      });
    }
    response.status(statusCode).json({ ...body, requestId: context.id });
  }

  const errorHandler: ErrorRequestHandler = (error, _request, response, next) => {
    if (response.headersSent) {
      next(error);
      return;
    }
    const context = response.locals.chatRequestContext as ChatRequestContext | undefined;
    if (!context) {
      const mapped = responseForChatError(error);
      response.status(mapped.statusCode).json(mapped.body);
      return;
    }
    const mapped = responseForChatError(error);
    void sendChatResponse(response, context, mapped.statusCode, mapped.body, {}, mapped.errorType).catch(
      next,
    );
  };
  app.use(errorHandler);
  return app;
}
