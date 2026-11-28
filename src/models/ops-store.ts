import { z } from "zod";

export type AlertStatus = "firing" | "resolved";
export type AlertStatusFilter = AlertStatus | "all";
export type Severity = "low" | "medium" | "high" | "critical";
export type IncidentStatus = "open" | "resolved";
export type IncidentStatusFilter = IncidentStatus | "all";
export type ServiceTier = "tier1" | "tier2" | "tier3" | "tier4" | "tier5";

export const serviceTierSchema = z.enum(["tier1", "tier2", "tier3", "tier4", "tier5"]);
export const alertStatusSchema = z.enum(["firing", "resolved"]);
export const alertStatusFilterSchema = z.enum(["firing", "resolved", "all"]);
export const severitySchema = z.enum(["low", "medium", "high", "critical"]);
export const incidentStatusSchema = z.enum(["open", "resolved"]);
export const incidentStatusFilterSchema = z.enum(["open", "resolved", "all"]);

// Closed-domain record schemas shared by every OpsStore implementation and the seed loader.
// `z.date()` rejects `Invalid Date`, so bad timestamps never become valid operational data.
const idSchema = z.string().trim().min(1);
const textSchema = z.string().trim().min(1);

export const serviceRecordSchema = z.object({
  id: idSchema,
  name: textSchema,
  tier: serviceTierSchema,
  createdAt: z.date(),
  updatedAt: z.date(),
});

export const alertSeedRecordSchema = z
  .object({
    id: idSchema,
    serviceId: idSchema,
    title: textSchema,
    status: alertStatusSchema,
    severity: severitySchema,
    createdAt: z.date(),
    resolvedAt: z.date().nullable(),
  })
  .refine((alert) => (alert.status === "resolved") === (alert.resolvedAt !== null), {
    message: "Resolved alerts require resolvedAt; firing alerts must not have it.",
    path: ["resolvedAt"],
  });

export const seedIncidentRecordSchema = z
  .object({
    id: idSchema,
    serviceId: idSchema,
    title: textSchema,
    severity: severitySchema,
    status: incidentStatusSchema,
    createdAt: z.date(),
    resolvedAt: z.date().nullable(),
    summary: z.string().trim().nullable(),
  })
  .refine((incident) => (incident.status === "resolved") === (incident.resolvedAt !== null), {
    message: "Resolved incidents require resolvedAt; open incidents must not have it.",
    path: ["resolvedAt"],
  });

export const runbookSeedRecordSchema = z.object({
  id: idSchema,
  serviceId: idSchema,
  title: textSchema,
  content: textSchema,
  tier: serviceTierSchema,
});

export const openIncidentInputSchema = z.object({
  title: textSchema,
  service: textSchema,
  severity: severitySchema,
});

function addDuplicateIssues(
  ctx: z.RefinementCtx,
  collection: string,
  keys: string[],
  label: string,
): void {
  const seen = new Set<string>();
  keys.forEach((key, index) => {
    if (seen.has(key)) {
      ctx.addIssue({ code: "custom", path: [collection, index], message: `Duplicate ${label}: ${key}.` });
    }
    seen.add(key);
  });
}

export const seedDataSchema = z
  .object({
    services: z.array(serviceRecordSchema),
    alerts: z.array(alertSeedRecordSchema),
    incidents: z.array(seedIncidentRecordSchema).default([]),
    runbooks: z.array(runbookSeedRecordSchema).default([]),
  })
  .superRefine((data, ctx) => {
    addDuplicateIssues(ctx, "services", data.services.map((s) => s.id), "service ID");
    addDuplicateIssues(
      ctx,
      "services",
      data.services.map((s) => s.name.toLocaleLowerCase()),
      "service name",
    );
    addDuplicateIssues(ctx, "alerts", data.alerts.map((a) => a.id), "alert ID");
    addDuplicateIssues(ctx, "incidents", data.incidents.map((i) => i.id), "incident ID");
    addDuplicateIssues(ctx, "runbooks", data.runbooks.map((r) => r.id), "runbook ID");
    addDuplicateIssues(ctx, "runbooks", data.runbooks.map((r) => r.serviceId), "runbook service");

    const serviceIds = new Set(data.services.map((service) => service.id));
    for (const collection of ["alerts", "incidents", "runbooks"] as const) {
      data[collection].forEach((record, index) => {
        if (!serviceIds.has(record.serviceId)) {
          ctx.addIssue({
            code: "custom",
            path: [collection, index, "serviceId"],
            message: `Unknown service reference: ${record.serviceId}.`,
          });
        }
      });
    }
  });

/** Validates closed domains, timestamps, unique identifiers, and service references. */
export function validateSeedData(data: SeedData): Required<SeedData> {
  const parsed = seedDataSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error(`Invalid seed data: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

export function parseOpenIncidentInput(input: OpenIncidentInput): OpenIncidentInput {
  const parsed = openIncidentInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(`Invalid incident input: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

export const CANONICAL_RUNBOOK_SERVICES = ["checkout", "payments", "authentication"] as const;

/** Enforces the Mercadinho scenario on top of {@link validateSeedData}. */
export function validateCanonicalSeedData(data: SeedData): Required<SeedData> {
  const seed = validateSeedData(data);
  if (seed.services.length !== 5) {
    throw new Error("Canonical seed requires exactly five services.");
  }
  if (seed.alerts.length !== 6) {
    throw new Error("Canonical seed requires exactly six alerts.");
  }
  const firing = seed.alerts.filter((alert) => alert.status === "firing").length;
  const resolved = seed.alerts.filter((alert) => alert.status === "resolved").length;
  if (firing !== 3 || resolved !== 3) {
    throw new Error("Canonical seed requires three firing and three resolved alerts.");
  }
  if (seed.runbooks.length !== 3) {
    throw new Error("Canonical seed requires exactly three runbooks.");
  }
  const serviceNames = new Map(
    seed.services.map((service) => [service.id, service.name.toLocaleLowerCase()]),
  );
  const runbookServices = seed.runbooks.map((runbook) => serviceNames.get(runbook.serviceId)).sort();
  if (runbookServices.join(",") !== [...CANONICAL_RUNBOOK_SERVICES].sort().join(",")) {
    throw new Error("Canonical seed requires runbooks for Checkout, Payments, and Authentication.");
  }
  return seed;
}

export interface ServiceRecord {
  id: string;
  name: string;
  tier: ServiceTier;
  createdAt: Date;
  updatedAt: Date;
}

export interface AlertSeedRecord {
  id: string;
  serviceId: string;
  title: string;
  status: AlertStatus;
  severity: Severity;
  createdAt: Date;
  resolvedAt: Date | null;
}

export interface AlertRecord extends AlertSeedRecord {
  serviceName: string;
}

export interface IncidentRecord {
  id: string;
  serviceId: string;
  serviceName: string;
  title: string;
  severity: Severity;
  status: IncidentStatus;
  createdAt: Date;
  resolvedAt: Date | null;
  summary: string | null;
}

export type SeedIncidentRecord = Omit<IncidentRecord, "serviceName">;

export interface SeedData {
  services: ServiceRecord[];
  alerts: AlertSeedRecord[];
  incidents?: SeedIncidentRecord[];
  runbooks?: RunbookSeedRecord[];
}

export interface OpenIncidentInput {
  title: string;
  service: string;
  severity: Severity;
}

export interface RunbookRecord {
  id: string;
  serviceId: string;
  serviceName: string;
  title: string;
  content: string;
  tier: ServiceTier;
}

export type RunbookSeedRecord = Omit<RunbookRecord, "serviceName">;

export interface OpsStore {
  listServices(): Promise<ServiceRecord[]>;
  listAlerts(status?: AlertStatusFilter): Promise<AlertRecord[]>;
  listIncidents(status?: IncidentStatusFilter): Promise<IncidentRecord[]>;
  openIncident(input: OpenIncidentInput): Promise<IncidentRecord>;
  resolveIncident(id: string, summary?: string): Promise<IncidentRecord>;
  getRunbook(service: string): Promise<RunbookRecord | null>;
  seed(data: SeedData): Promise<void>;
  close(): void;
}
