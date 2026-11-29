import { z } from "zod";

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

export interface ConversationStore {
  /** Creates an empty conversation with a server-generated UUID. */
  create(): Promise<ConversationRecord>;
  /** True when the conversation exists; never creates one. */
  exists(id: string): Promise<boolean>;
  /** Validates every message, then appends all of them atomically, in argument order. */
  append(id: string, ...messages: ConversationMessageInput[]): Promise<void>;
  /** Up to `limit` most recent messages, oldest first; `[]` for an unknown conversation. */
  lastMessages(id: string, limit: number): Promise<ConversationMessage[]>;
  close(): void;
}
