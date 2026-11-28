import type {
  AlertStatusFilter,
  OpenIncidentInput,
  OpsStore,
} from "../models/ops-store.ts";

export function createIncidentOperations(store: OpsStore) {
  return {
    listAlerts(status: AlertStatusFilter = "firing") {
      return store.listAlerts(status);
    },
    openIncident(input: OpenIncidentInput) {
      const title = input.title.trim();
      if (!title) {
        throw new Error("Incident title must not be empty.");
      }
      return store.openIncident({ ...input, title });
    },
    resolveIncident(id: string, summary?: string) {
      return store.resolveIncident(id, summary);
    },
  };
}
