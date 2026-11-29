import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { z } from "zod";
import { getEmbedder, type Embedder } from "./embeddings.ts";

/** remember() keeps the existing memory when a new fact is MORE similar than this (strict). */
export const DEDUP_THRESHOLD = 0.92;
/** recall() keeps memories scoring AT LEAST this (inclusive). */
export const RECALL_MIN_SCORE = 0.3;
/** recall() returns at most this many memories. */
export const RECALL_LIMIT = 3;
/**
 * forgetMostSimilar() removes the single best match only when it scores AT LEAST this (inclusive).
 * Measured in feature 011 (research R1): specific descriptions score 0.66–0.93 against the right
 * memory, while vague ones stay below 0.6 and so remove nothing.
 */
export const FORGET_MIN_SCORE = 0.6;

export const userIdSchema = z.string().trim().min(1).max(128);
export const factSchema = z.string().trim().min(1).max(500);

export interface MemoryRecord {
  id: string;
  userId: string;
  fact: string;
  createdAt: Date;
}

export interface RecalledMemory {
  memory: MemoryRecord;
  score: number;
}

export interface MemoryStore {
  remember(userId: string, fact: string): Promise<{ memory: MemoryRecord; created: boolean }>;
  recall(userId: string, query: string, limit?: number): Promise<RecalledMemory[]>;
  forget(userId: string, id: string): Promise<boolean>;
  /** Removes the user's single most similar memory if it scores >= FORGET_MIN_SCORE. */
  forgetMostSimilar(userId: string, description: string): Promise<MemoryRecord | null>;
  close(): void;
}

interface MemoryRow {
  id: string;
  user_id: string;
  fact: string;
  embedding: Uint8Array;
  created_at: string;
}

function toBlob(vector: Float32Array): Buffer {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
}

function fromBlob(blob: Uint8Array): Float32Array {
  // Copy into a fresh buffer: SQLite blobs are not guaranteed to be 4-byte aligned.
  return new Float32Array(new Uint8Array(blob).buffer);
}

function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let index = 0; index < a.length; index += 1) {
    sum += (a[index] ?? 0) * (b[index] ?? 0);
  }
  return sum;
}

function toRecord(row: MemoryRow): MemoryRecord {
  return { id: row.id, userId: row.user_id, fact: row.fact, createdAt: new Date(row.created_at) };
}

export class SqliteMemoryStore implements MemoryStore {
  private readonly db: DatabaseSync;
  private readonly insertMemory: StatementSync;
  private readonly selectByUser: StatementSync;
  private readonly deleteOwned: StatementSync;

  constructor(
    path = process.env.OPSPILOT_DB ?? "data/opspilot.db",
    private readonly embedder: Embedder = getEmbedder(),
  ) {
    if (path !== ":memory:") {
      const absolutePath = resolve(path);
      mkdirSync(dirname(absolutePath), { recursive: true });
      this.db = new DatabaseSync(absolutePath);
    } else {
      this.db = new DatabaseSync(":memory:");
    }

    this.db.exec("PRAGMA foreign_keys = ON");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        fact TEXT NOT NULL CHECK (length(fact) > 0),
        embedding BLOB NOT NULL CHECK (length(embedding) = 1536),
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS memories_user_id_idx ON memories(user_id);
    `);

    this.insertMemory = this.db.prepare(
      "INSERT INTO memories (id, user_id, fact, embedding, created_at) VALUES (?, ?, ?, ?, ?)",
    );
    this.selectByUser = this.db.prepare(
      "SELECT id, user_id, fact, embedding, created_at FROM memories WHERE user_id = ? ORDER BY created_at, id",
    );
    this.deleteOwned = this.db.prepare("DELETE FROM memories WHERE id = ? AND user_id = ?");
  }

  async remember(userId: string, fact: string): Promise<{ memory: MemoryRecord; created: boolean }> {
    const owner = userIdSchema.parse(userId);
    const text = factSchema.parse(fact);
    const embedding = await this.embedder.embed(text);

    // Dedup is per user: a near-identical fact (similarity strictly above the threshold) is kept once.
    for (const row of this.rows(owner)) {
      if (dot(embedding, fromBlob(row.embedding)) > DEDUP_THRESHOLD) {
        return { memory: toRecord(row), created: false };
      }
    }

    const memory: MemoryRecord = {
      id: globalThis.crypto.randomUUID(),
      userId: owner,
      fact: text,
      createdAt: new Date(),
    };
    this.insertMemory.run(memory.id, owner, text, toBlob(embedding), memory.createdAt.toISOString());
    return { memory, created: true };
  }

  async recall(userId: string, query: string, limit = RECALL_LIMIT): Promise<RecalledMemory[]> {
    const owner = userIdSchema.parse(userId);
    const queryEmbedding = await this.embedder.embed(query);
    return this.rows(owner)
      .map((row) => ({ memory: toRecord(row), score: dot(queryEmbedding, fromBlob(row.embedding)) }))
      .filter((entry) => entry.score >= RECALL_MIN_SCORE)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  async forget(userId: string, id: string): Promise<boolean> {
    const owner = userIdSchema.parse(userId);
    return Number(this.deleteOwned.run(id, owner).changes) > 0;
  }

  async forgetMostSimilar(userId: string, description: string): Promise<MemoryRecord | null> {
    const owner = userIdSchema.parse(userId);
    const text = factSchema.parse(description);
    const embedding = await this.embedder.embed(text);

    let best: { row: MemoryRow; score: number } | undefined;
    for (const row of this.rows(owner)) {
      const score = dot(embedding, fromBlob(row.embedding));
      if (!best || score > best.score) {
        best = { row, score };
      }
    }
    // Top-1 only, and only when it is clearly the same fact: never a "close enough" neighbour.
    if (!best || best.score < FORGET_MIN_SCORE) {
      return null;
    }
    this.deleteOwned.run(best.row.id, owner);
    return toRecord(best.row);
  }

  close(): void {
    this.db.close();
  }

  private rows(userId: string): MemoryRow[] {
    return this.selectByUser.all(userId) as unknown as MemoryRow[];
  }
}
