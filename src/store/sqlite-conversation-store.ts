import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { z } from "zod";
import {
  conversationMessageInputSchema,
  conversationSummaryInputSchema,
  type ConversationMessage,
  type ConversationMessageInput,
  type ConversationRecord,
  type ConversationRole,
  type ConversationStore,
  type ConversationSummary,
  type ConversationSummaryInput,
} from "../models/conversation-store.ts";

const limitSchema = z.number().int().positive();
const afterMessageIdSchema = z.number().int().nonnegative();

function toMessage(row: MessageRow): ConversationMessage {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    role: row.role,
    content: row.content,
    createdAt: new Date(row.created_at),
  };
}

interface MessageRow {
  id: number;
  conversation_id: string;
  role: ConversationRole;
  content: string;
  created_at: string;
}

interface SummaryRow {
  conversation_id: string;
  content: string;
  covered_count: number;
  covered_until_message_id: number;
  updated_at: string;
}

export class SqliteConversationStore implements ConversationStore {
  private readonly db: DatabaseSync;
  private readonly insertConversation: StatementSync;
  private readonly findConversation: StatementSync;
  private readonly insertMessage: StatementSync;
  private readonly lastMessagesStatement: StatementSync;
  private readonly findSummary: StatementSync;
  private readonly messagesAfterStatement: StatementSync;
  private readonly upsertSummary: StatementSync;

  constructor(path = process.env.OPSPILOT_DB ?? "data/opspilot.db") {
    if (path !== ":memory:") {
      const absolutePath = resolve(path);
      mkdirSync(dirname(absolutePath), { recursive: true });
      this.db = new DatabaseSync(absolutePath);
    } else {
      this.db = new DatabaseSync(":memory:");
    }

    this.db.exec("PRAGMA foreign_keys = ON");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user','assistant')),
        content TEXT NOT NULL CHECK (length(content) > 0),
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS messages_conversation_id_idx ON messages(conversation_id, id);
      CREATE TABLE IF NOT EXISTS conversation_summaries (
        conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
        content TEXT NOT NULL CHECK (length(content) > 0),
        covered_count INTEGER NOT NULL CHECK (covered_count > 0),
        covered_until_message_id INTEGER NOT NULL CHECK (covered_until_message_id > 0),
        updated_at TEXT NOT NULL
      );
    `);

    this.insertConversation = this.db.prepare(
      "INSERT INTO conversations (id, created_at) VALUES (?, ?)",
    );
    this.findConversation = this.db.prepare("SELECT id FROM conversations WHERE id = ? LIMIT 1");
    this.insertMessage = this.db.prepare(
      "INSERT INTO messages (conversation_id, role, content, created_at) VALUES (?, ?, ?, ?)",
    );
    this.lastMessagesStatement = this.db.prepare(`
      SELECT id, conversation_id, role, content, created_at
      FROM messages
      WHERE conversation_id = ?
      ORDER BY id DESC
      LIMIT ?
    `);
    this.findSummary = this.db.prepare(`
      SELECT conversation_id, content, covered_count, covered_until_message_id, updated_at
      FROM conversation_summaries
      WHERE conversation_id = ?
    `);
    this.messagesAfterStatement = this.db.prepare(`
      SELECT id, conversation_id, role, content, created_at
      FROM messages
      WHERE conversation_id = ? AND id > ?
      ORDER BY id ASC
    `);
    // Guarded upsert: a summary never moves backward (feature 013, FR-011). The WHERE on the
    // conflict clause makes a smaller or equal covered_count a no-op, reported as `changes === 0`.
    this.upsertSummary = this.db.prepare(`
      INSERT INTO conversation_summaries
        (conversation_id, content, covered_count, covered_until_message_id, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(conversation_id) DO UPDATE SET
        content = excluded.content,
        covered_count = excluded.covered_count,
        covered_until_message_id = excluded.covered_until_message_id,
        updated_at = excluded.updated_at
      WHERE excluded.covered_count > conversation_summaries.covered_count
    `);
  }

  async create(): Promise<ConversationRecord> {
    const id = globalThis.crypto.randomUUID();
    const createdAt = new Date();
    this.insertConversation.run(id, createdAt.toISOString());
    return { id, createdAt };
  }

  async exists(id: string): Promise<boolean> {
    return this.findConversation.get(id) !== undefined;
  }

  async append(id: string, ...messages: ConversationMessageInput[]): Promise<void> {
    // Validate everything before BEGIN so an invalid message never leaves a partial exchange.
    const valid = messages.map((message) => conversationMessageInputSchema.parse(message));
    const timestamp = new Date().toISOString();
    this.db.exec("BEGIN");
    try {
      for (const message of valid) {
        this.insertMessage.run(id, message.role, message.content, timestamp);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  async lastMessages(id: string, limit: number): Promise<ConversationMessage[]> {
    const boundedLimit = limitSchema.parse(limit);
    const rows = this.lastMessagesStatement.all(id, boundedLimit) as unknown as MessageRow[];
    return rows.reverse().map((row) => toMessage(row));
  }

  async summary(id: string): Promise<ConversationSummary | null> {
    const row = this.findSummary.get(id) as unknown as SummaryRow | undefined;
    if (row === undefined) {
      return null;
    }
    return {
      conversationId: row.conversation_id,
      content: row.content,
      coveredCount: row.covered_count,
      coveredUntilMessageId: row.covered_until_message_id,
      updatedAt: new Date(row.updated_at),
    };
  }

  async messagesAfter(id: string, afterMessageId: number): Promise<ConversationMessage[]> {
    const cursor = afterMessageIdSchema.parse(afterMessageId);
    const rows = this.messagesAfterStatement.all(id, cursor) as unknown as MessageRow[];
    return rows.map((row) => toMessage(row));
  }

  async saveSummary(id: string, input: ConversationSummaryInput): Promise<boolean> {
    // Validate before writing, so an over-budget or malformed summary never reaches the table.
    const valid = conversationSummaryInputSchema.parse(input);
    const result = this.upsertSummary.run(
      id,
      valid.content,
      valid.coveredCount,
      valid.coveredUntilMessageId,
      new Date().toISOString(),
    );
    return result.changes > 0;
  }

  close(): void {
    this.db.close();
  }
}
