import { z } from "zod";

const MAX_SINCE_MS = 30 * 24 * 60 * 60 * 1000;

export const sinceDurationSchema = z
  .string()
  .regex(/^\d+[mhd]$/)
  .refine((value) => {
    const match = /^(\d+)([mhd])$/.exec(value);
    if (!match) {
      return false;
    }

    const amount = Number(match[1]);
    const multiplier = match[2] === "m" ? 60_000 : match[2] === "h" ? 3_600_000 : 86_400_000;
    const durationMs = amount * multiplier;
    return Number.isSafeInteger(amount) && durationMs >= 60_000 && durationMs <= MAX_SINCE_MS;
  }, "Duration must be between 1 minute and 30 days.");

export type SinceDuration = z.infer<typeof sinceDurationSchema>;

export function sinceDurationToMilliseconds(since: SinceDuration): number {
  const match = /^(\d+)([mhd])$/.exec(since);
  if (!match) {
    throw new Error("Since duration was not validated.");
  }

  const amount = Number(match[1]);
  const multiplier = match[2] === "m" ? 60_000 : match[2] === "h" ? 3_600_000 : 86_400_000;
  return amount * multiplier;
}

export const requestStateRecordSchema = z.object({
  route: z.enum(["react", "plan-and-execute", "team", "reflection"]).nullable(),
  modelUsed: z.string().min(1).nullable(),
  promptTokens: z.number().int().nonnegative().nullable(),
  status: z.enum(["ok", "error"]),
  durationMs: z.number().nonnegative(),
  startedAt: z.iso.datetime(),
});
export type RequestStateRecord = z.infer<typeof requestStateRecordSchema>;

export const requestStateAggregateSchema = z.object({
  total: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  promptTokens: z.number().int().nonnegative(),
  requestsWithPromptTokens: z.number().int().nonnegative(),
  cost: z.number().nonnegative().nullable(),
  p50DurationMs: z.number().nonnegative().nullable(),
  p95DurationMs: z.number().nonnegative().nullable(),
});
export type RequestStateAggregate = z.infer<typeof requestStateAggregateSchema>;

export const requestStateSummarySchema = requestStateAggregateSchema.extend({
  since: sinceDurationSchema,
  from: z.iso.datetime(),
  to: z.iso.datetime(),
});
export type RequestStateSummary = z.infer<typeof requestStateSummarySchema>;

export const routeSummarySchema = requestStateAggregateSchema.extend({
  route: z.enum(["react", "plan-and-execute", "team", "reflection"]).nullable(),
});
export type RouteSummary = z.infer<typeof routeSummarySchema>;

export const modelSummarySchema = requestStateAggregateSchema.extend({
  model: z.string().min(1).nullable(),
});
export type ModelSummary = z.infer<typeof modelSummarySchema>;

export const requestStateResponseSchema = z.object({
  summary: requestStateSummarySchema,
  byRoute: z.array(routeSummarySchema),
  byModel: z.array(modelSummarySchema),
});
export type RequestStateResponse = z.infer<typeof requestStateResponseSchema>;
