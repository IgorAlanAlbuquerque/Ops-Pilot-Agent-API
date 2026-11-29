import { tool } from "@langchain/core/tools";
import { z } from "zod";
import { factSchema, type MemoryStore } from "./memory-store.ts";

export const forgetPreferenceInputSchema = z.object({
  preference: factSchema.describe(
    "Texto do fato ou preferência a esquecer, copiado como aparece no bloco 'Memórias do usuário'.",
  ),
});

function failure(error: unknown): string {
  return JSON.stringify({ error: error instanceof Error ? error.message : String(error) });
}

/**
 * The only memory tool (feature 011): facts are written by the background learning reflector, so
 * the assistant can only forget. Bound to one user by the server — the schema has no userId, so the
 * model can never touch another user's memories. Failures are returned as observations.
 */
export function createMemoryTools(store: MemoryStore, userId: string) {
  const forgetPreference = tool(
    async ({ preference }) => {
      try {
        const removed = await store.forgetMostSimilar(userId, preference);
        return JSON.stringify(
          removed ? { removed: true, fact: removed.fact, memoryId: removed.id } : { removed: false },
        );
      } catch (error) {
        return failure(error);
      }
    },
    {
      name: "forget_preference",
      description:
        "Propósito: esquecer um fato ou preferência guardado sobre o usuário. Use somente quando o usuário pedir para esquecer ou corrigir algo que o OpsPilot lembra dele. Campo preference: o texto do fato copiado exatamente como aparece no bloco 'Memórias do usuário' deste contexto. Remove no máximo a única memória mais próxima, e só quando ela é claramente o mesmo fato. Resultado: removed=true com o fato removido, ou removed=false se nada correspondeu. Operação com efeito colateral: remove memória do usuário.",
      schema: forgetPreferenceInputSchema,
    },
  );

  return [forgetPreference] as const;
}
