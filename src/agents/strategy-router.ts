import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { z } from "zod";
import { createModel } from "./model.ts";
import { invokeStructuredOutput, StructuredOutputError } from "./structured-output.ts";
import type { RouteName } from "./types.ts";

/** Reason recorded on the `route` event when the router failed and the default was used. */
export const ROUTER_FALLBACK_REASON = "Router failed; using the default route react.";
/** Reason recorded when no router is configured (tests, or a service built without one). */
export const NO_ROUTER_REASON = "No router configured; using the default route react.";
/** Reason recorded when the client named a strategy (`strategy` in the request). */
export const CLIENT_STRATEGY_REASON = "Strategy requested by the client.";
/** Reason recorded when the client asked for reflection (`reflect: true`). */
export const CLIENT_REFLECTION_REASON = "Reflection requested by the client.";
/** The reason body is clamped to this many characters; an ellipsis is appended when it is cut. */
export const MAX_ROUTE_REASON_CHARS = 280;

/** The written criteria shown to the router, one row per route (feature 015, research R4). */
export const ROUTE_TABLE: ReadonlyArray<{
  route: RouteName;
  useWhen: string;
  example: string;
}> = [
  {
    route: "react",
    useWhen: "A direct lookup or a single action with the operational tools.",
    example: "liste os alertas firing agora",
  },
  {
    route: "plan-and-execute",
    useWhen: "Several dependent operational steps that must be done in order.",
    example: "investigue o checkout e abra um incidente high se houver alerta crítico",
  },
  {
    route: "team",
    useWhen: "The request benefits from separate factual analysis, planning, and incident execution.",
    example: "investigue os alertas, planeje a resposta e abra um incidente se houver evidência",
  },
  {
    route: "reflection",
    useWhen: "The answer makes claims that must be checked against tool evidence before being given.",
    example: "qual a causa raiz do incidente de payments e já podemos declarar resolvido?",
  },
];

/** Pure: the router's system prompt, a paragraph plus a Markdown table of the given routes. */
export function routerInstructionsFor(routes: readonly RouteName[]): string {
  const rows = ROUTE_TABLE.filter((entry) => routes.includes(entry.route));
  const table = [
    "| Route | Use when | Example |",
    "| --- | --- | --- |",
    ...rows.map((entry) => `| ${entry.route} | ${entry.useWhen} | ${entry.example} |`),
  ].join("\n");
  return [
    "You route one operational on-call request to exactly one reasoning strategy.",
    "Pick the single best route from the table below using only the user's new message,",
    "and give a one-sentence reason. Reply with the route name exactly as written.",
    "",
    table,
  ].join("\n");
}

export interface StrategyRouter {
  /**
   * Chooses a route for one turn. Never throws except when `options.signal` aborted; any invalid
   * or failed decision falls back to `react` with `ROUTER_FALLBACK_REASON`. `llmCalls` is the
   * number of model calls attempted (1 or 2).
   */
  route(
    message: string,
    routes: readonly RouteName[],
    options?: { signal?: AbortSignal },
  ): Promise<{ route: RouteName; reason: string; llmCalls: number }>;
}

function clampReason(reason: string): string {
  const trimmed = reason.trim();
  return trimmed.length > MAX_ROUTE_REASON_CHARS
    ? `${trimmed.slice(0, MAX_ROUTE_REASON_CHARS)}…`
    : trimmed;
}

/**
 * The real router: one structured-output call that returns `{ route, reason }`, on the same model
 * provider as the strategies, with its own timeout (feature 015). The model is created lazily on
 * the first routed call, so overrides never build one.
 */
export function createStrategyRouter(
  options: { modelFactory?: () => BaseChatModel; timeoutMs?: number } = {},
): StrategyRouter {
  const timeoutMs = options.timeoutMs ?? 15_000;
  let model: BaseChatModel | undefined;

  return {
    async route(message, routes, routeOptions = {}) {
      let attempted = 0;
      try {
        model ??= (options.modelFactory ?? createModel)();
        const schema = z.object({
          route: z.enum(routes as [RouteName, ...RouteName[]]),
          reason: z.string().trim().min(1),
        });
        const signals = [routeOptions.signal, AbortSignal.timeout(timeoutMs)].filter(
          (signal): signal is AbortSignal => signal !== undefined,
        );
        const result = await invokeStructuredOutput(
          model,
          schema,
          [
            { role: "system", content: routerInstructionsFor(routes) },
            { role: "user", content: message },
          ],
          "Strategy router",
          { signal: AbortSignal.any(signals) },
        );
        attempted = result.llmCalls;
        // Re-validate: not every model wrapper enforces the schema, so a route outside the set or a
        // blank reason could slip through. Either is treated as a failed decision.
        const parsed = schema.safeParse(result.output);
        if (!parsed.success) {
          throw new Error("The router returned a route or reason outside the allowed set.");
        }
        return {
          route: parsed.data.route,
          reason: clampReason(parsed.data.reason),
          llmCalls: attempted,
        };
      } catch (error) {
        // The turn's own deadline is not a routing failure: let it abort the turn (feature 015).
        if (routeOptions.signal?.aborted) {
          throw error;
        }
        // The log never carries the message or the model's output.
        console.error("Strategy routing failed.", error);
        const llmCalls =
          error instanceof StructuredOutputError ? error.llmCalls : Math.max(attempted, 1);
        return { route: "react", reason: ROUTER_FALLBACK_REASON, llmCalls };
      }
    },
  };
}
