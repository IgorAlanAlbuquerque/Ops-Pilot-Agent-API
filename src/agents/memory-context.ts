import type { RecalledMemory } from "../memory/memory-store.ts";
import type { ReasoningStrategy } from "./types.ts";

const MEMORY_HEADER =
  "Memórias do usuário (fatos duradouros; para esquecer use forget_preference com o texto do fato):";

/**
 * Pure: prepends the recalled memories, verbatim (forget_preference matches by the fact text, so
 * no ids are needed), to the input. Nothing recalled returns the input unchanged.
 */
export function composeInputWithMemories(
  input: string,
  recalled: readonly RecalledMemory[],
): string {
  if (recalled.length === 0) {
    return input;
  }
  const lines = recalled.map(({ memory }) => `- ${memory.fact}`);
  return [MEMORY_HEADER, ...lines, "", input].join("\n");
}

/** Decorator (like withConversationHistory): adds recalled memories by composition. */
export function withRecalledMemories(
  strategy: ReasoningStrategy,
  recalled: readonly RecalledMemory[],
): ReasoningStrategy {
  return {
    name: strategy.name,
    run(input, context) {
      return strategy.run({ ...input, input: composeInputWithMemories(input.input, recalled) }, context);
    },
  };
}
