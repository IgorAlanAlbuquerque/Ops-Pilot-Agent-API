import { withReflection } from "../agents/reflection.ts";
import type { ReflectionOptions } from "../agents/reflection.ts";
import type { StrategyRegistry } from "../agents/index.ts";
import type { ReasoningResult } from "../agents/types.ts";

export interface ChatRequest {
  message: string;
  strategy: string;
  reflect: boolean;
}

export interface ChatService {
  run(request: ChatRequest): Promise<ReasoningResult>;
}

export interface ChatServiceDependencies {
  strategies: StrategyRegistry;
  reflectionOptions?: ReflectionOptions;
}

export class UnknownStrategyError extends Error {
  constructor(readonly strategy: string) {
    super(`Unknown strategy: ${strategy}`);
    this.name = "UnknownStrategyError";
  }
}

export function createChatService(
  dependencies: ChatServiceDependencies,
): ChatService {
  return {
    async run(request) {
      const baseStrategy = dependencies.strategies.get(request.strategy);
      if (!baseStrategy) {
        throw new UnknownStrategyError(request.strategy);
      }

      const strategy = request.reflect
        ? withReflection(baseStrategy, dependencies.reflectionOptions)
        : baseStrategy;
      return strategy.run({
        input: request.message,
        maxIterations: 10,
        responseStyle: "structured",
      });
    },
  };
}
