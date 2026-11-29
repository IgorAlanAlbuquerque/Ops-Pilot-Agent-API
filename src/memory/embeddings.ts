import { setDefaultResultOrder } from "node:dns";
import { resolve } from "node:path";

export const EMBEDDING_MODEL = "Xenova/all-MiniLM-L6-v2";
export const EMBEDDING_DIMENSIONS = 384;

/** Produces L2-normalized vectors, so the similarity of two texts is their dot product. */
export interface Embedder {
  embed(text: string): Promise<Float32Array>;
}

type Extractor = (
  text: string,
  options: { pooling: "mean"; normalize: true },
) => Promise<{ data: ArrayLike<number> }>;

let extractorPromise: Promise<Extractor> | undefined;

async function loadExtractor(): Promise<Extractor> {
  // The Hugging Face CDN can be unreachable over IPv6 on some networks (measured in research R3).
  setDefaultResultOrder("ipv4first");
  // Dynamic import: the ~300 MB ONNX runtime loads only when an embedding is actually needed.
  const { pipeline, env } = await import("@huggingface/transformers");
  env.cacheDir = resolve(process.env.OPSPILOT_MODEL_CACHE ?? "data/models");
  const extractor = await pipeline("feature-extraction", EMBEDDING_MODEL, { dtype: "fp32" });
  return extractor as unknown as Extractor;
}

function extractor(): Promise<Extractor> {
  extractorPromise ??= loadExtractor().catch((error: unknown) => {
    extractorPromise = undefined; // allow a later call to retry (e.g. once the network is back)
    throw error;
  });
  return extractorPromise;
}

const defaultEmbedder: Embedder = {
  async embed(text) {
    const output = await (await extractor())(text, { pooling: "mean", normalize: true });
    const vector = new Float32Array(output.data);
    if (vector.length !== EMBEDDING_DIMENSIONS) {
      throw new Error(`Expected ${EMBEDDING_DIMENSIONS} dimensions, got ${vector.length}.`);
    }
    return vector;
  },
};

/** Lazy singleton: the model is loaded on the first embed() and shared by every caller. */
export function getEmbedder(): Embedder {
  return defaultEmbedder;
}
