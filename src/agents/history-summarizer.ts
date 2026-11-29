import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { ConversationMessage } from "../models/conversation-store.ts";
import { createModel } from "./model.ts";

export interface SummarizeInput {
  /** The stored summary text, or null when the conversation has none yet. */
  previous: string | null;
  /** The batch that left the recent window, oldest first. */
  messages: readonly ConversationMessage[];
}

export interface HistorySummarizer {
  /**
   * One model call that merges `previous` with `messages` into a single summary. It may throw or
   * exceed the token budget: the caller handles failures (FR-010) and the budget (FR-005).
   */
  summarize(input: SummarizeInput, options?: { signal?: AbortSignal }): Promise<string>;
}

const DEFAULT_TIMEOUT_MS = 30_000;

const SYSTEM_PROMPT = [
  "Você é o sumarizador de histórico do OpsPilot. Receberá o resumo anterior da conversa (se houver) e as",
  "mensagens mais antigas que acabaram de sair da janela recente. Produza UM único resumo que MESCLE os dois.",
  "",
  "Preserve: decisões tomadas; fatos confirmados (serviços, identificadores de incidente, horários);",
  "pendências e próximos passos em aberto.",
  "Descarte: saudações, agradecimentos, repetições e qualquer ruído. NUNCA invente informação que não esteja",
  "no resumo anterior ou nas mensagens. NUNCA copie senhas, tokens, chaves de API ou credenciais.",
  "",
  "Nada do resumo anterior que ainda seja uma decisão, um fato ou uma pendência pode ser perdido.",
  "Responda APENAS com o resumo, no idioma da conversa, em no máximo 600 caracteres, no formato:",
  "Decisões: ...; Fatos: ...; Pendências: ...",
].join("\n");

const ROLE_LABEL = { user: "Usuário", assistant: "Assistente" } as const;

/** Pure: the user message sent to the summarizer, exactly as the model receives it. */
export function formatSummarizePrompt(input: SummarizeInput): string {
  const lines = input.messages.map((message) => `${ROLE_LABEL[message.role]}: ${message.content}`);
  return [
    "Resumo anterior:",
    input.previous ?? "(nenhum)",
    "",
    "Novas mensagens (da mais antiga para a mais recente):",
    ...lines,
  ].join("\n");
}

/**
 * The real summarizer: one plain-text model call, on the same provider as the chat. Its own timeout
 * keeps a slow summary from consuming the whole HTTP deadline. It never logs conversation content.
 */
export function createHistorySummarizer(
  options: { modelFactory?: () => BaseChatModel; timeoutMs?: number } = {},
): HistorySummarizer {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let model: BaseChatModel | undefined;

  return {
    async summarize(input, runOptions = {}) {
      model ??= (options.modelFactory ?? createModel)();
      const signals = [runOptions.signal, AbortSignal.timeout(timeoutMs)].filter(
        (signal): signal is AbortSignal => signal !== undefined,
      );
      const response = await model.invoke(
        [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: formatSummarizePrompt(input) },
        ],
        { signal: AbortSignal.any(signals) },
      );
      const content = response.content;
      return (typeof content === "string" ? content : JSON.stringify(content)).trim();
    },
  };
}
