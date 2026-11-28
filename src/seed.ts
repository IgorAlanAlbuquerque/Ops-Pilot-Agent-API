import { SqliteOpsStore } from "./store/sqlite-ops-store.ts";
import { primarySeed } from "./services/seed-data.ts";

const store = new SqliteOpsStore();
try {
  await store.seed(primarySeed);
  const services = await store.listServices();
  const alerts = await store.listAlerts("all");
  const incidents = await store.listIncidents("all");
  const runbooks = await Promise.all(
    ["Checkout", "Payments", "Authentication"].map((service) =>
      store.getRunbook(service),
    ),
  );
  const firingAlerts = alerts.filter((alert) => alert.status === "firing").length;
  const resolvedAlerts = alerts.filter((alert) => alert.status === "resolved").length;

  if (
    services.length !== 5 ||
    alerts.length !== 6 ||
    firingAlerts !== 3 ||
    resolvedAlerts !== 3 ||
    runbooks.some((runbook) => runbook === null)
  ) {
    throw new Error("Primary JSON seed verification failed.");
  }
  console.log(
    `Primary seed loaded: ${services.length} services, ${alerts.length} alerts (${firingAlerts} firing, ${resolvedAlerts} resolved), ${incidents.length} incidents, ${runbooks.length} runbooks.`,
  );
} finally {
  store.close();
}
