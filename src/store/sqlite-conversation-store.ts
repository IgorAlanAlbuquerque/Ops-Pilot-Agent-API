import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { z } from "zod";
import {
  conversationMessageInputSchema,
  type ConversationMessage,
  type ConversationMessageInput,
  type ConversationRecord,
  type ConversationRole,
  type ConversationStore,
} from "../models/conversation-store.ts";

const limitSchema = z.number().int().positive();

interface MessageRow {
  id: number;
  conversation_id: string;
  role: ConversationRole;
  content: string;
  created_at: string;
}

export class SqliteConversationStore implements ConversationStore {
  private readonly db: DatabaseSync;
  private readonly insertConversation: StatementSync;
  private readonly findConversation: StatementSync;
  private readonly insertMessage: StatementSync;
  private readonly lastMessagesStatement: StatementSync;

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
    return rows.reverse().map((row) => ({
      id: row.id,
      conversationId: row.conversation_id,
      role: row.role,
      content: row.content,
      createdAt: new Date(row.created_at),
    }));
  }

  close(): void {
    this.db.close();
  }
}
