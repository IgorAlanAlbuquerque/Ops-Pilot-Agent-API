# Reasoning Strategy Contract

**Feature**: [spec.md](../spec.md)  
**Design**: [plan.md](../plan.md)

## Input

```ts
interface ReasoningInput {
  input: string;
  maxIterations: number;
}

type PlanStep = string;
```

- `input` is a non-empty operator request.
- `maxIterations` is a positive integer shared across the selected strategy runs.

## Output

```ts
interface ReasoningResult {
  answer: string;
  trace: TraceEvent[];
  metrics: {
    llmCalls: number;
    latencyMs: number;
  };
}
```

The strategy has a stable `name` and an asynchronous `run(input)` operation. Metrics count every model invocation and total wall-clock duration. A run that reaches its cap returns an explicit partial answer and retains completed trace events.

## Trace

```ts
type TraceEvent =
  | { type: "thought"; content: string }
  | { type: "action"; tool: string; args: Record<string, unknown> }
  | { type: "observation"; content: string }
  | { type: "plan"; steps: PlanStep[] }
  | {
      type: "critique";
      content: string;
      decision: "follow" | "adjust" | "end";
      remainingSteps: PlanStep[];
    }
  | { type: "answer"; content: string };
```

The trace is ordered. `thought` contains only visible assistant text or concise rationale, never private hidden reasoning. Every `action` contains the tool and arguments. Only event types applicable to the chosen strategy need to appear.

## Strategy behavior

- `react` uses the shared tools and ends after an answer or its configured operational tool-call limit; calls beyond the cap are rejected without executing an operation.
- `plan-and-execute` plans at most eight short string steps. For each step, the executor selects and validates one available operational tool, executes it against the current in-memory store, and appends `[step, observation]` to `done`.
- After every executed step, the replanner chooses `follow`, `adjust`, or `end`. `follow` preserves the remaining plan; `adjust` replaces it; `end` stops with a final answer.
- It executes no more than `min(maxIterations, 8)` steps total, including steps introduced by adjustment. Planner, executor, and replanner model calls all count toward `llmCalls`.
- Each strategy hydrates an isolated in-memory store from the canonical JSON seed; mutations are visible during that run only.
- Validation, model, persistence, and tool failures are explicit errors or trace observations; no empty-success fallback is permitted.
