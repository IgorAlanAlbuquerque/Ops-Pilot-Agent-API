import { tool } from "@langchain/core/tools";
import { z } from "zod";
import type { OpsStore } from "../models/ops-store.ts";
import { createIncidentOperations } from "../services/incident-operations.ts";
import {
  createProviderStatusChecker,
  providerSchema,
  type FetchLike,
} from "../services/provider-status.ts";
import type { OperationalToolName } from "./types.ts";

export const listAlertsInputSchema = z.object({
  status: z.enum(["firing", "resolved", "all"])
    .describe("Estado do alerta: firing, resolved ou all; padrão firing.")
    .default("firing"),
});

export const listIncidentsInputSchema = z.object({
  status: z.enum(["open", "resolved", "all"])
    .describe("Estado do incidente: open, resolved ou all; padrão open.")
    .default("open"),
});

export const openIncidentInputSchema = z.object({
  title: z.string().trim().min(1).describe("Título curto e específico do incidente."),
  service: z.string().trim().min(1).describe("Nome ou ID do serviço existente afetado."),
  severity: z.enum(["low", "medium", "high", "critical"])
    .describe("Severidade fechada: low, medium, high ou critical."),
});

export const resolveIncidentInputSchema = z.object({
  id: z.string().trim().min(1).describe("ID de um incidente existente que será resolvido."),
  summary: z.string().trim().min(1).optional()
    .describe("Resumo opcional da resolução e das ações tomadas."),
});

export const consultRunbookInputSchema = z.object({
  service: z.string().trim().min(1)
    .describe("Nome ou ID do serviço cujo runbook deve ser consultado."),
});

export const checkProviderStatusInputSchema = z.object({
  provider: providerSchema
    .describe(
      "Provedor externo cuja status page pública será consultada: github ou cloudflare; padrão github.",
    )
    .default("github"),
});

export interface OpsToolOptions {
  beforeToolCall?: (toolName: string, args: unknown) => boolean;
  /** Network access for check_provider_status; defaults to the global fetch. Injected in tests and benchmarks. */
  fetch?: FetchLike;
}

export function createOpsTools(store: OpsStore, options: OpsToolOptions = {}) {
  const operations = createIncidentOperations(store);
  const providerStatus = createProviderStatusChecker({ fetch: options.fetch });

  const listAlerts = tool(
    async ({ status }) => {
      if (options.beforeToolCall?.("list_alerts", { status }) === false) {
        return JSON.stringify({ error: "Iteration limit reached; operation not executed." });
      }
      return JSON.stringify(await operations.listAlerts(status));
    },
    {
      name: "list_alerts",
      description:
        "Propósito: consultar alertas. Use antes de abrir ou resolver incidentes para obter evidências. Campo status aceita firing, resolved ou all e usa firing por padrão. Resultado: lista filtrada de alertas. Operação somente leitura.",
      schema: listAlertsInputSchema,
    },
  );

  const listIncidents = tool(
    async ({ status }) => {
      if (options.beforeToolCall?.("list_incidents", { status }) === false) {
        return JSON.stringify({ error: "Iteration limit reached; operation not executed." });
      }
      return JSON.stringify(await store.listIncidents(status));
    },
    {
      name: "list_incidents",
      description:
        "Propósito: consultar incidentes registrados. Use para verificar incidentes ativos ou resolvidos antes de recomendar ações. Campo status aceita open, resolved ou all e usa open por padrão. Resultado: lista filtrada de incidentes. Operação somente leitura.",
      schema: listIncidentsInputSchema,
    },
  );

  const openIncident = tool(
    async ({ title, service, severity }) => {
      const args = { title, service, severity };
      if (options.beforeToolCall?.("open_incident", args) === false) {
        return JSON.stringify({ error: "Iteration limit reached; operation not executed." });
      }
      return JSON.stringify(await operations.openIncident(args));
    },
    {
      name: "open_incident",
      description:
        "Propósito: abrir um incidente operacional. Use somente com evidência de problema ativo e serviço existente. Campos: title (título específico), service (nome/ID existente), severity (low, medium, high ou critical). Resultado: incidente open criado. Operação com efeito colateral.",
      schema: openIncidentInputSchema,
    },
  );

  const resolveIncident = tool(
    async ({ id, summary }) => {
      const args = { id, summary };
      if (options.beforeToolCall?.("resolve_incident", args) === false) {
        return JSON.stringify({ error: "Iteration limit reached; operation not executed." });
      }
      return JSON.stringify(await operations.resolveIncident(id, summary));
    },
    {
      name: "resolve_incident",
      description:
        "Propósito: resolver um incidente aberto. Use depois de confirmar mitigação ou encerramento. Campo id identifica o incidente; summary é opcional. Resultado: incidente resolved com timestamp e resumo. Operação com efeito colateral.",
      schema: resolveIncidentInputSchema,
    },
  );

  const consultRunbook = tool(
    async ({ service }) => {
      if (options.beforeToolCall?.("consult_runbook", { service }) === false) {
        return JSON.stringify({ error: "Iteration limit reached; operation not executed." });
      }
      const runbook = await store.getRunbook(service);
      return JSON.stringify(runbook ?? { found: false, service, error: "Runbook not found." });
    },
    {
      name: "consult_runbook",
      description:
        "Propósito: consultar instruções padronizadas. Use antes de recomendar mitigação para um serviço com runbook. Campo service aceita nome ou ID. Resultado: runbook ou found=false explícito. Operação somente leitura.",
      schema: consultRunbookInputSchema,
    },
  );

  const checkProviderStatus = tool(
    async ({ provider }) => {
      if (options.beforeToolCall?.("check_provider_status", { provider }) === false) {
        return JSON.stringify({ error: "Iteration limit reached; operation not executed." });
      }
      return providerStatus.check(provider);
    },
    {
      name: "check_provider_status",
      description:
        "Propósito: consultar a status page pública de um provedor externo. Use quando houver suspeita de problema externo, para responder se o problema é nosso ou do provedor, ou quando uma dependência parecer fora do ar. Campo provider aceita github ou cloudflare e usa github por padrão. Resultado: uma linha com indicador e descrição do status, ou uma linha de erro legível se a status page não responder. Operação somente leitura.",
      schema: checkProviderStatusInputSchema,
    },
  );

  return {
    listAlerts,
    listIncidents,
    openIncident,
    resolveIncident,
    consultRunbook,
    checkProviderStatus,
  };
}

export async function invokeOpsTool(
  tools: ReturnType<typeof createOpsTools>,
  toolName: OperationalToolName,
  args: Record<string, unknown>,
): Promise<string> {
  switch (toolName) {
    case "list_alerts":
      return tools.listAlerts.invoke(listAlertsInputSchema.parse(args));
    case "list_incidents":
      return tools.listIncidents.invoke(listIncidentsInputSchema.parse(args));
    case "open_incident":
      return tools.openIncident.invoke(openIncidentInputSchema.parse(args));
    case "resolve_incident":
      return tools.resolveIncident.invoke(resolveIncidentInputSchema.parse(args));
    case "consult_runbook":
      return tools.consultRunbook.invoke(consultRunbookInputSchema.parse(args));
    case "check_provider_status":
      return tools.checkProviderStatus.invoke(checkProviderStatusInputSchema.parse(args));
  }
}
