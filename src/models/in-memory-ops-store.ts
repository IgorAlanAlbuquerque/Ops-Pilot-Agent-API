import type {
  AlertRecord,
  AlertStatusFilter,
  IncidentRecord,
  IncidentStatusFilter,
  OpenIncidentInput,
  OpsStore,
  SeedIncidentRecord,
  SeedData,
  ServiceRecord,
  RunbookRecord,
} from "./ops-store.ts";
import {
  validateCanonicalSeedData,
  parseOpenIncidentInput,
  incidentStatusFilterSchema,
  alertStatusFilterSchema,
} from "./ops-store.ts";

function copyService(service: ServiceRecord): ServiceRecord {
  return {
    ...service,
    createdAt: new Date(service.createdAt),
    updatedAt: new Date(service.updatedAt),
  };
}

function copyIncident(incident: IncidentRecord): IncidentRecord {
  return {
    ...incident,
    createdAt: new Date(incident.createdAt),
    resolvedAt: incident.resolvedAt ? new Date(incident.resolvedAt) : null,
    summary: incident.summary ?? null,
  };
}

export class InMemoryOpsStore implements OpsStore {
  private readonly services = new Map<string, ServiceRecord>();
  private readonly alerts = new Map<string, SeedData["alerts"][number]>();
  private readonly incidents = new Map<string, IncidentRecord>();
  private readonly runbooks = new Map<string, RunbookRecord>();
  private incidentSequence = 0;

  constructor(seed?: SeedData) {
    if (seed) {
      this.applySeed(seed);
    }
  }

  async listServices(): Promise<ServiceRecord[]> {
    return [...this.services.values()].map(copyService);
  }

  async listAlerts(status: AlertStatusFilter = "firing"): Promise<AlertRecord[]> {
    alertStatusFilterSchema.parse(status);
    return [...this.alerts.values()]
      .filter((alert) => status === "all" || alert.status === status)
      .map((alert) => {
        const service = this.services.get(alert.serviceId);
        if (!service) {
          throw new Error(`Alert ${alert.id} references an unknown service.`);
        }
        return {
          ...alert,
          serviceName: service.name,
          createdAt: new Date(alert.createdAt),
          resolvedAt: alert.resolvedAt ? new Date(alert.resolvedAt) : null,
        };
      });
  }

  async listIncidents(status: IncidentStatusFilter = "open"): Promise<IncidentRecord[]> {
    incidentStatusFilterSchema.parse(status);
    return [...this.incidents.values()]
      .filter((incident) => status === "all" || incident.status === status)
      .map(copyIncident);
  }

  async openIncident(input: OpenIncidentInput): Promise<IncidentRecord> {
    const { title, service: serviceRef, severity } = parseOpenIncidentInput(input);
    const service = [...this.services.values()].find(
      (candidate) =>
        candidate.id === serviceRef ||
        candidate.name.toLocaleLowerCase() === serviceRef.toLocaleLowerCase(),
    );
    if (!service) {
      throw new Error(`Unknown service: ${input.service}.`);
    }

    const now = new Date();
    let id: string;
    do {
      id = `incident-${++this.incidentSequence}`;
    } while (this.incidents.has(id));

    const incident: IncidentRecord = {
      id,
      serviceId: service.id,
      serviceName: service.name,
      title,
      severity,
      status: "open",
      createdAt: now,
      resolvedAt: null,
      summary: null,
    };
    this.incidents.set(incident.id, incident);
    return copyIncident(incident);
  }

  async resolveIncident(id: string, summary?: string): Promise<IncidentRecord> {
    const incident = this.incidents.get(id);
    if (!incident) {
      throw new Error(`Unknown incident: ${id}.`);
    }
    if (incident.status === "resolved") {
      return copyIncident(incident);
    }

    const resolved: IncidentRecord = {
      ...incident,
      status: "resolved",
      resolvedAt: new Date(),
      summary: summary?.trim() || incident.summary,
    };
    this.incidents.set(id, resolved);
    return copyIncident(resolved);
  }

  async getRunbook(service: string): Promise<RunbookRecord | null> {
    const normalized = service.trim().toLocaleLowerCase();
    const candidate = [...this.services.values()].find(
      (item) =>
        item.id === service ||
        item.name.toLocaleLowerCase() === normalized,
    );
    if (!candidate) {
      return null;
    }
    return this.runbooks.get(candidate.id) ?? null;
  }

  async seed(data: SeedData): Promise<void> {
    this.applySeed(data);
  }

  private applySeed(input: SeedData): void {
    // Validation runs before any mutation, so a rejected seed leaves state untouched.
    const data = validateCanonicalSeedData(input);

    for (const service of data.services) {
      this.services.set(service.id, copyService(service));
    }
    for (const alert of data.alerts) {
      this.alerts.set(alert.id, {
        ...alert,
        createdAt: new Date(alert.createdAt),
        resolvedAt: alert.resolvedAt ? new Date(alert.resolvedAt) : null,
      });
    }
    for (const incident of data.incidents ?? []) {
      const service = this.services.get(incident.serviceId);
      if (!service) {
        throw new Error(`Seed incident ${incident.id} references an unknown service.`);
      }
      this.incidents.set(incident.id, {
        ...copySeedIncident(incident),
        serviceName: service.name,
      });
    }
    for (const runbook of data.runbooks ?? []) {
      const service = this.services.get(runbook.serviceId);
      if (!service) {
        throw new Error(`Seed runbook ${runbook.id} references an unknown service.`);
      }
      this.runbooks.set(runbook.serviceId, {
        ...runbook,
        serviceName: service.name,
      });
    }
  }

  close(): void {}
}

function copySeedIncident(incident: SeedIncidentRecord): SeedIncidentRecord {
  return {
    ...incident,
    createdAt: new Date(incident.createdAt),
    resolvedAt: incident.resolvedAt ? new Date(incident.resolvedAt) : null,
  };
}
