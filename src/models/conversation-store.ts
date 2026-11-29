import { z } from "zod";
import { estimateTokens } from "../context/tokens.ts";

/** Budget of the persisted conversation summary, in estimated tokens (feature 013, FR-005). */
export const SUMMARY_TOKEN_BUDGET = 150;

export const conversationRoleSchema = z.enum(["user", "assistant"]);
export type ConversationRole = z.infer<typeof conversationRoleSchema>;

export const conversationMessageInputSchema = z.object({
  role: conversationRoleSchema,
  content: z.string().trim().min(1),
});
export type ConversationMessageInput = z.input<typeof conversationMessageInputSchema>;

export interface ConversationRecord {
  id: string;
  createdAt: Date;
}

export interface ConversationMessage {
  id: number;
  conversationId: string;
  role: ConversationRole;
  content: string;
  createdAt: Date;
}

/** The one current summary of a conversation (feature 013). */
export interface ConversationSummary {
  conversationId: string;
  content: string;
  /** How many of the conversation's oldest messages the summary covers. */
  coveredCount: number;
  /** The id of the newest covered message: the cursor for the unsummarized messages. */
  coveredUntilMessageId: number;
  updatedAt: Date;
}

export const conversationSummaryInputSchema = z.object({
  content: z
    .string()
    .trim()
    .min(1)
    .refine((value) => estimateTokens(value) <= SUMMARY_TOKEN_BUDGET, {
      message: `Summary must not exceed ${SUMMARY_TOKEN_BUDGET} estimated tokens.`,
    }),
  coveredCount: z.number().int().positive(),
  coveredUntilMessageId: z.number().int().positive(),
});
export type ConversationSummaryInput = z.input<typeof conversationSummaryInputSchema>;

export interface ConversationStore {
  /** Creates an empty conversation with a server-generated UUID. */
  create(): Promise<ConversationRecord>;
  /** True when the conversation exists; never creates one. */
  exists(id: string): Promise<boolean>;
  /** Validates every message, then appends all of them atomically, in argument order. */
  append(id: string, ...messages: ConversationMessageInput[]): Promise<void>;
  /** Up to `limit` most recent messages, oldest first; `[]` for an unknown conversation. */
  lastMessages(id: string, limit: number): Promise<ConversationMessage[]>;
  /** The current summary; `null` for an unknown conversation or one with no summary yet. */
  summary(id: string): Promise<ConversationSummary | null>;
  /** Messages with `id > afterMessageId`, oldest first; `[]` for an unknown conversation. */
  messagesAfter(id: string, afterMessageId: number): Promise<ConversationMessage[]>;
  /**
   * Validates, then upserts. Returns `false` and changes nothing when the stored summary already
   * covers as many messages or more, so a summary never moves backward (FR-011).
   */
  saveSummary(id: string, input: ConversationSummaryInput): Promise<boolean>;
  close(): void;
}
