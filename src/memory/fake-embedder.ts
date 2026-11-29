/**
 * Deterministic embedders for tests only: no model, no network. Production code never imports this.
 */
import { EMBEDDING_DIMENSIONS, type Embedder } from "./embeddings.ts";

function normalize(values: Float32Array): Float32Array {
  const norm = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0));
  return norm === 0 ? values : values.map((value) => value / norm);
}

function fnv1a(token: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < token.length; index += 1) {
    hash ^= token.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/** Bag-of-words hash: identical wording → 1.0, no shared tokens → 0.0. */
export function createFakeEmbedder(): Embedder {
  return {
    async embed(text) {
      const vector = new Float32Array(EMBEDDING_DIMENSIONS);
      for (const token of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
        vector[fnv1a(token) % EMBEDDING_DIMENSIONS] += 1;
      }
      return normalize(vector);
    },
  };
}

/** Hand-chosen vectors per text, padded to 384 and normalized; unknown texts throw. */
export function createTableEmbedder(table: Record<string, number[]>): Embedder {
  return {
    async embed(text) {
      const values = table[text];
      if (!values) {
        throw new Error(`No table vector for "${text}".`);
      }
      const vector = new Float32Array(EMBEDDING_DIMENSIONS);
      vector.set(values.slice(0, EMBEDDING_DIMENSIONS));
      return normalize(vector);
    },
  };
}

/** Unit vector at an angle: the dot product of two of them is cos(Δangle), an exact similarity. */
export function angleVector(radians: number): number[] {
  return [Math.cos(radians), Math.sin(radians)];
}

/** Angle whose cosine is `similarity`, so angleVector(0)·angleVector(angleFor(s)) = s. */
export function angleFor(similarity: number): number {
  return Math.acos(similarity);
}
