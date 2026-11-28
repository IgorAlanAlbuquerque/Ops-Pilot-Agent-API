# Reflection Decorator Contract

## Public API

```ts
interface ReflectionOptions {
  maxReflections?: number;
  modelFactory?: () => BaseChatModel;
}

function withReflection(
  strategy: ReasoningStrategy,
  opts?: ReflectionOptions,
): ReasoningStrategy;
```

The returned strategy is named `reflect:${strategy.name}` and accepts the same
`ReasoningInput` as its base strategy.

## Run behavior

1. Run the base strategy once and retain its answer, trace, and metrics.
2. For each of up to `maxReflections` cycles, request a structured
   `{ approved, feedback }` critic decision against the answer and visible
   trace observations.
3. Append a `type: "critique", source: "reflection"` event with the decision
   and feedback.
4. If approved, mark the current final answer event `approved: true` and
   return. Append an answer event if the base trace has none.
5. If rejected, regenerate only the answer using the request, observations,
   candidate answer, and feedback, then append the regenerated candidate as an
   answer event. Do not rerun the base strategy or its tools.
6. After rejection in the last allowed cycle, return the regenerated answer
   without another critic call and mark its answer event `approved: false`.

`maxReflections` defaults to 2. Zero returns the base result without invoking
the critic or regenerator. Negative or non-integer values are rejected.

## Errors and accounting

- Critic schema, model, and regeneration errors are propagated explicitly.
- A rejected decision must include non-empty feedback.
- `llmCalls` includes the base result's calls and every critic/regeneration
  model attempt, including structured-output fallback attempts.
- `latencyMs` covers the full decorated run.
- Tests may provide `modelFactory`; production defaults to the shared
  `createModel` factory and OpenRouter model configuration.

## Trace compatibility

Existing trace events and action/observation order are preserved. Reflection
events use `source: "reflection"`; Plan-and-Execute critique events use
`source: "replanner"`. Answer events produced by ordinary strategies may omit
`approved`.
