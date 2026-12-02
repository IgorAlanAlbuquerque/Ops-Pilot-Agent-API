import { z } from "zod";
import type { ChatTraceEvent, GraphNodeName, RouteName } from "../agents/types.ts";
import type { RequestStateRecord } from "./request-state.ts";

export const requestStatusSchema = z.enum(["ok", "error"]);
export type RequestStatus = z.infer<typeof requestStatusSchema>;

const routeSchema = z.enum(["react", "plan-and-execute", "team", "reflection"]);
const graphNodeSchema = z.enum([
  "context",
  "router",
  "react",
  "plan-and-execute",
  "team",
  "reflection",
  "response",
]);
const handoffPayloadSchema = z.object({
  type: z.literal("handoff"),
  node: z.literal("team"),
  from: z.literal("supervisor"),
  to: z.enum(["analista", "planejador", "executor", "done"]),
  brief: z.string().trim().min(1),
}).strict();

export const requestRecordSchema = z
  .object({
    id: z.uuid(),
    userId: z.string().trim().min(1).max(128).nullable(),
    route: routeSchema.nullable(),
    modelUsed: z.string().min(1).nullable(),
    promptTokens: z.number().int().nonnegative().nullable(),
    latencyMs: z.number().nonnegative().nullable(),
    status: requestStatusSchema,
    statusCode: z.number().int().min(100).max(599),
    durationMs: z.number().nonnegative(),
    startedAt: z.iso.datetime(),
    completedAt: z.iso.datetime(),
    metrics: z.record(z.string(), z.unknown()).nullable(),
  })
  .refine(
    (record) => Date.parse(record.completedAt) >= Date.parse(record.startedAt),
    { path: ["completedAt"], message: "Must not be earlier than startedAt." },
  );
export type RequestRecord = z.infer<typeof requestRecordSchema>;

export const requestTraceEventSchema = z.object({
  sequence: z.number().int().nonnegative(),
  node: graphNodeSchema,
  payload: z.record(z.string(), z.unknown()),
}).superRefine((event, ctx) => {
  if (event.payload.type === "handoff") {
    if (!handoffPayloadSchema.safeParse(event.payload).success) {
      ctx.addIssue({
        code: "custom",
        path: ["payload"],
        message: "Invalid handoff trace event.",
      });
    }
    if (event.node !== "team") {
      ctx.addIssue({
        code: "custom",
        path: ["node"],
        message: "Handoff events must use the team node.",
      });
    }
  }
});
export type RequestTraceEvent = z.infer<typeof requestTraceEventSchema>;

const storedRequestSchema = z.object({
  request: requestRecordSchema,
  trace: z.array(requestTraceEventSchema),
});
export type StoredRequest = z.infer<typeof storedRequestSchema>;

export interface RequestStore {
  save(request: RequestRecord, trace: readonly ChatTraceEvent[]): Promise<void>;
  get(id: string): Promise<StoredRequest | null>;
  listInRange(from: string, to: string): Promise<RequestStateRecord[]>;
  close(): void;
}

export type { ChatTraceEvent, GraphNodeName, RouteName };
