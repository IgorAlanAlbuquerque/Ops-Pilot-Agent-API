import { z } from "zod";
import type { GraphNodeName, RouteName } from "../agents/types.ts";

const logLevelSchema = z.enum(["info", "warn", "error"]);
const logEventNameSchema = z.enum([
  "chat.request.completed",
  "chat.request.failed",
  "chat.request.persist_failed",
]);
const errorTypeSchema = z.enum([
  "MalformedJsonError",
  "ValidationError",
  "UnknownStrategyError",
  "ConversationNotFoundError",
  "RequestTimeoutError",
  "ModelUnavailableError",
  "ChatProcessingError",
  "RequestPersistenceError",
]);
const logEventSchema = z.object({
  event: logEventNameSchema,
  requestId: z.uuid().optional(),
  node: z.enum([
    "context",
    "router",
    "react",
    "plan-and-execute",
    "team",
    "reflection",
    "response",
  ]).optional(),
  type: z.enum(["done", "failed"]).optional(),
  route: z.enum(["react", "plan-and-execute", "team", "reflection"]).optional(),
  tokens: z.number().int().nonnegative().nullable().optional(),
  statusCode: z.number().int().min(100).max(599).optional(),
  durationMs: z.number().nonnegative().optional(),
  errorType: errorTypeSchema.optional(),
});

export type OperationalLogEvent = {
  event: string;
  requestId?: string;
  node?: GraphNodeName;
  type?: string;
  route?: RouteName;
  tokens?: number | null;
  statusCode?: number;
  durationMs?: number;
  errorType?: string;
};

interface LoggerOptions {
  write?: (line: string) => void;
  now?: () => Date;
}

export interface Logger {
  info(event: OperationalLogEvent): void;
  warn(event: OperationalLogEvent): void;
  error(event: OperationalLogEvent): void;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const write = options.write ?? ((line: string) => process.stderr.write(line));
  const now = options.now ?? (() => new Date());

  function emit(level: z.infer<typeof logLevelSchema>, input: OperationalLogEvent): void {
    const event = logEventSchema.parse(input);
    const entry = {
      timestamp: now().toISOString(),
      level,
      event: event.event,
      ...(event.requestId === undefined ? {} : { requestId: event.requestId }),
      ...(event.node === undefined ? {} : { node: event.node }),
      ...(event.type === undefined ? {} : { type: event.type }),
      ...(event.route === undefined ? {} : { route: event.route }),
      ...(event.tokens === undefined ? {} : { tokens: event.tokens }),
      ...(event.statusCode === undefined ? {} : { statusCode: event.statusCode }),
      ...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
      ...(event.errorType === undefined ? {} : { errorType: event.errorType }),
    };
    write(`${JSON.stringify(entry)}\n`);
  }

  return {
    info: (event) => emit("info", event),
    warn: (event) => emit("warn", event),
    error: (event) => emit("error", event),
  };
}

export const log = createLogger();
