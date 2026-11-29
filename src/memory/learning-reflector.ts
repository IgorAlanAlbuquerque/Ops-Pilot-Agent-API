import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { z } from "zod";
import { createModel } from "../agents/model.ts";
import { invokeStructuredOutput } from "../agents/structured-output.ts";
import { factSchema, type MemoryStore } from "./memory-store.ts";
import { looksLikeSecret } from "./secret-guard.ts";

/** Exactly the requested structured shape. */
export const learningSchema = z.object({
  hasLearning: z.boolean(),
  fact: z.string(),
});

export type LearningOutcome = "stored" | "duplicate" | "none" | "secret" | "invalid";

export interface LearningReflector {
  /** Awaitable core: classify one user message and store at most one durable fact. */
  reflect(userId: string, message: string): Promise<LearningOutcome>;
  /** Fire-and-forget: never throws, never blocks the caller; failures are logged. */
  schedule(userId: string, message: string): void;
  /** Wait for pending reflections (shutdown, tests), at most `timeoutMs`. Never rejects. */
  drain(timeoutMs?: number): Promise<void>;
}

export interface LearningReflectorDependencies {
  memories: MemoryStore;
  modelFactory?: () => BaseChatModel;
}

const SYSTEM_PROMPT = [
  "Você é o refletor de aprendizado do OpsPilot. Leia APENAS a mensagem do usuário e decida se ela contém",
  "UM fato duradouro ou uma preferência estável SOBRE O USUÁRIO que valha lembrar em conversas futuras.",
  "",
  "Aprenda (hasLearning=true): identidade ou como chamá-lo; serviços, sistemas ou time pelos quais é responsável;",
  "preferências estáveis de resposta (tamanho, idioma, formato).",
  "Não aprenda (hasLearning=false): pedidos pontuais, perguntas ou comandos; dados operacionais (alertas,",
  "incidentes, status); pedidos para esquecer ou corrigir memórias; qualquer coisa que não seja sobre o usuário;",
  "e NUNCA segredos (senhas, tokens, chaves de API, credenciais) — nem como parte de um fato.",
  "",
  "Se houver aprendizado, escreva `fact` como UMA frase curta na terceira pessoa (\"O usuário ...\"), no idioma",
  "do usuário. Se houver vários fatos, fique com o mais duradouro. Sem aprendizado, use fact vazio.",
  "",
  "Exemplos:",
  '- "me chame de Igor" → {"hasLearning":true,"fact":"O usuário se chama Igor"}',
  '- "sou do time de pagamentos, liste os alertas" → {"hasLearning":true,"fact":"O usuário é do time de pagamentos"}',
  '- "quais alertas estão disparando?" → {"hasLearning":false,"fact":""}',
  '- "como eu prefiro as respostas?" → {"hasLearning":false,"fact":""}  (pergunta sobre a memória não é fato)',
  '- "esqueça que prefiro respostas curtas" → {"hasLearning":false,"fact":""}  (pedido para esquecer)',
  '- "minha senha do grafana é X" → {"hasLearning":false,"fact":""}',
  "Nunca escreva fatos que narram o que o usuário perguntou ou pediu (\"O usuário perguntou...\").",
].join("\n");

/**
 * Deterministic pre-filter: a request to forget/delete/correct memory must never be learned — the
 * model was observed re-learning "O usuário prefere respostas curtas" from "esqueça que prefiro
 * respostas curtas", undoing forget_preference. Such messages skip the model entirely.
 */
const FORGET_REQUEST =
  /\b(?:esque[cç](?:a|am|er|e)|esqueci?mento|apag(?:ue|ar|a)|remov(?:a|er|e)|delet(?:e|ar)|forget|n[aã]o (?:lembre|guarde|memorize))\b/iu;

/**
 * Deterministic post-filter: a "fact" that only narrates what the user asked or requested is not a
 * durable fact (observed: "O usuário perguntou como prefere as respostas.").
 */
const REQUEST_NARRATION =
  /\b(?:pergunt(?:ou|a|ando)|pediu|pede|solicit(?:ou|a)|quer saber|quis saber|asked|requested|wants to know)\b/iu;

export function isForgetRequest(message: string): boolean {
  return FORGET_REQUEST.test(message);
}

export function narratesARequest(fact: string): boolean {
  return REQUEST_NARRATION.test(fact);
}

export function createLearningReflector(
  dependencies: LearningReflectorDependencies,
): LearningReflector {
  const { memories } = dependencies;
  const pending = new Set<Promise<unknown>>();
  let model: BaseChatModel | undefined;

  async function reflect(userId: string, message: string): Promise<LearningOutcome> {
    if (isForgetRequest(message)) {
      return "none";
    }
    model ??= (dependencies.modelFactory ?? createModel)();
    const { output } = await invokeStructuredOutput(
      model,
      learningSchema,
      [
        { role: "system", content: SYSTEM_PROMPT },
        // Only the user's message: never the answer, the trace or the history (spec FR-001).
        { role: "user", content: message },
      ],
      "Learning reflector",
    );

    // Re-validate: not every model wrapper enforces the schema.
    const parsed = learningSchema.safeParse(output);
    if (!parsed.success) {
      return "invalid";
    }
    if (!parsed.data.hasLearning) {
      return "none";
    }
    const fact = factSchema.safeParse(parsed.data.fact);
    if (!fact.success) {
      return "invalid";
    }
    if (narratesARequest(fact.data)) {
      return "none";
    }
    if (looksLikeSecret(fact.data)) {
      return "secret";
    }
    const { created } = await memories.remember(userId, fact.data);
    return created ? "stored" : "duplicate";
  }

  return {
    reflect,
    schedule(userId, message) {
      // Promise.resolve().then(...) also captures synchronous throws from reflect().
      const task = Promise.resolve()
        .then(() => reflect(userId, message))
        .catch((error: unknown) => {
          // Log the failure only; never the user's message or a learned fact (privacy).
          console.error("Learning reflection failed.", error);
        });
      pending.add(task);
      void task.finally(() => pending.delete(task));
    },
    async drain(timeoutMs = 2000) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      });
      try {
        await Promise.race([Promise.allSettled([...pending]).then(() => undefined), timeout]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
