import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  alertStatusSchema,
  incidentStatusSchema,
  serviceTierSchema,
  severitySchema,
  type SeedData,
  validateCanonicalSeedData,
  validateSeedData,
} from "../models/ops-store.ts";

const dateSchema = z.string().datetime({ offset: true }).transform((value) => new Date(value));

const seedSchema = z.object({
  services: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().trim().min(1),
      tier: serviceTierSchema,
      createdAt: dateSchema,
      updatedAt: dateSchema,
    }),
  ),
  alerts: z.array(
    z.object({
      id: z.string().min(1),
      serviceId: z.string().min(1),
      title: z.string().trim().min(1),
      status: alertStatusSchema,
      severity: severitySchema,
      createdAt: dateSchema,
      resolvedAt: dateSchema.nullable(),
    }),
  ),
  incidents: z.array(
    z.object({
      id: z.string().min(1),
      serviceId: z.string().min(1),
      title: z.string().trim().min(1),
      severity: severitySchema,
      status: incidentStatusSchema,
      createdAt: dateSchema,
      resolvedAt: dateSchema.nullable(),
      summary: z.string().trim().nullable(),
    }),
  ).default([]),
  runbooks: z.array(
    z.object({
      id: z.string().min(1),
      serviceId: z.string().min(1),
      title: z.string().trim().min(1),
      content: z.string().trim().min(1),
      tier: serviceTierSchema,
    }),
  ).default([]),
});

export interface ParseSeedOptions {
  /** Require the Mercadinho scenario even when the file is empty. */
  canonical?: boolean;
}

/**
 * Parses a JSON seed. Closed domains, timestamps, duplicate IDs, and service references are
 * always validated; canonical counts are enforced when requested or when the seed has records.
 */
export function parseSeedData(json: string, options: ParseSeedOptions = {}): SeedData {
  let rawData: unknown;
  try {
    rawData = JSON.parse(json) as unknown;
  } catch (error) {
    throw new Error("The operational seed file contains invalid JSON.", { cause: error });
  }

  const parsed = seedSchema.safeParse(rawData);
  if (!parsed.success) {
    throw new Error(`The operational seed file is invalid: ${parsed.error.message}`);
  }
  const seed = parsed.data;
  const hasRecords = seed.services.length > 0 || seed.alerts.length > 0 || seed.runbooks.length > 0;
  try {
    return options.canonical || hasRecords
      ? validateCanonicalSeedData(seed)
      : validateSeedData(seed);
  } catch (error) {
    throw new Error(`The operational seed file is invalid: ${(error as Error).message}`, {
      cause: error,
    });
  }
}

const seedFileUrl = new URL("../data/ops-seed.json", import.meta.url);
export const primarySeed = parseSeedData(
  readFileSync(fileURLToPath(seedFileUrl), "utf8"),
  { canonical: true },
);
