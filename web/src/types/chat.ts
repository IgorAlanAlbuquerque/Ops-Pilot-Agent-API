import { z } from 'zod';

const nodeSchema = z.enum([
  'context',
  'router',
  'react',
  'plan-and-execute',
  'team',
  'reflection',
  'response',
]);

export const traceEventSchema = z
  .object({ type: z.string(), node: nodeSchema.optional() })
  .passthrough();

export const chatResponseSchema = z.object({
  conversationId: z.string(),
  answer: z.string(),
  trace: z.array(traceEventSchema).default([]),
  metrics: z
    .object({
      llmCalls: z.number().int().nonnegative(),
      latencyMs: z.number().nonnegative(),
      modelUsed: z.string().nullable().optional(),
    })
    .passthrough(),
  requestId: z.string().optional(),
});

export const pendingResponseSchema = z.object({
  pending: z.literal(true),
  prompt: z.string().optional(),
  trace: z.array(traceEventSchema).default([]),
  requestId: z.string().optional(),
});

export type ChatResponse = z.infer<typeof chatResponseSchema>;
export type PendingResponse = z.infer<typeof pendingResponseSchema>;
