import type { OpsStore } from "../models/ops-store.ts";
import { createPlanAndExecuteStrategy } from "./plan-and-execute.ts";
import { createReactStrategy } from "./react.ts";
import { createTeamStrategy } from "../team/team-strategy.ts";
import type { ReasoningStrategy } from "./types.ts";

export type StrategyRegistry = ReadonlyMap<string, ReasoningStrategy>;

export function createStrategyRegistry(store: OpsStore): StrategyRegistry {
  return new Map<string, ReasoningStrategy>([
    ["react", createReactStrategy({ store })],
    ["plan-and-execute", createPlanAndExecuteStrategy({ store })],
    ["team", createTeamStrategy({ store })],
  ]);
}
