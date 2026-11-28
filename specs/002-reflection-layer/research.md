# Research: Camada Reflection

## 1. Decorator boundary and side effects

**Decision**: Implement `withReflection(strategy, opts)` as a decorator that
invokes `strategy.run(input)` once, then performs critic and regeneration model
calls without operational tools.

**Rationale**: The strategy contract already exposes a complete answer, trace,
and metrics result. Re-running ReAct or Plan-and-Execute after criticism could
repeat incident mutations. A direct answer-generation call supports the
requested correction while preserving the original actions and observations.

**Alternatives considered**:
- Re-run the base strategy with appended feedback: rejected because it can
  repeat side effects and increases tool-call risk.
- Make Reflection a new strategy implementation rather than a decorator:
  rejected because the requirement is to decorate any `ReasoningStrategy`.

## 2. Model selection and testability

**Decision**: Default the decorator's `modelFactory` to the shared
`createModel()` factory. Inject `modelFactory` through `ReflectionOptions` in
tests and custom callers. Reuse the resulting model instance for all critic
and regeneration calls within one reflected run.

**Rationale**: Built-in strategies and Reflection then resolve the same
OpenRouter model, API configuration, and temperature without adding another
provider or model setting. The existing base strategy contract does not expose
its model instance, so the decorator guarantees the same configured model,
not object identity with the model object internally created by a base
strategy. The injectable factory allows deterministic tests with no network.

**Alternatives considered**:
- Add a model instance to every `ReasoningStrategy`: rejected as a broad
  contract change unrelated to decorating custom strategies.
- Use a separate model name for critique: rejected because the feature
  requires the same model.

## 3. Structured critic output

**Decision**: Validate `{ approved: boolean, feedback: string }` with Zod and
use the shared structured-output helper extracted from
`plan-and-execute.ts`. Rejected decisions require non-empty feedback.

**Rationale**: The project already encountered empty or malformed structured
outputs. Reusing the established function-calling/JSON fallback path avoids
duplicating provider-specific handling and ensures each attempt is included in
`llmCalls`. Invalid output remains an explicit failure, never approval.

**Alternatives considered**:
- Parse model text with `JSON.parse` locally: rejected because it duplicates
  brittle parsing and fallback logic.
- Treat malformed output as rejection: rejected because it hides a model
  failure and creates an ungrounded regeneration.

## 4. Trace contract

**Decision**: Keep `type: "critique"` and add a `source` discriminator for
`"replanner"` versus `"reflection"`. Reflection critique events contain
`approved`, `feedback`, and the reflection number. Add optional `approved`
metadata to answer events so the final regenerated answer after a rejected
last cycle is explicitly marked unapproved.

**Rationale**: Both Plan-and-Execute and Reflection need a critique event, but
their decisions have different shapes. A source discriminator preserves
trace readability and safe narrowing. The answer metadata directly identifies
the final candidate's approval status when the last regenerated candidate is
intentionally not evaluated.

**Alternatives considered**:
- Reuse Plan-and-Execute's `follow | adjust | end` fields: rejected because
  approval/feedback are semantically different.
- Add a separate top-level result status: rejected as unnecessary duplication
  when the trace already identifies the final answer.

## 5. Cycle semantics and metrics

**Decision**: A cycle is one critic evaluation and, on rejection, one
regeneration. Approval stops immediately. Each rejection regenerates even on
the last permitted cycle, then returns without another evaluation. Add all
critic and regeneration attempts, including structured-output retries, to
base `llmCalls`; report total wall-clock latency for the wrapper run.

**Rationale**: This matches the approved spec and the user's decision for the
last rejection. It bounds additional model calls to at most
`2 * maxReflections` and ensures the returned answer is the newest candidate.

**Alternatives considered**:
- Stop at the last rejection without regeneration: rejected by the approved
  requirement.
- Critique the final regeneration: rejected because it exceeds the
  assessment cap and contradicts the required last-regeneration behavior.

## 6. Arena integration

**Decision**: Add `reflect:react` and `reflect:plan-and-execute` as selectable
names. Keep the existing default list and base strategy behavior unchanged.

**Rationale**: Reflection remains opt-in for comparison, as required by the
arena scenario. Each selected strategy retains the arena's existing isolated
store and result reporting.

**Alternatives considered**:
- Make reflected strategies defaults: rejected because that changes existing
  arena behavior and adds model calls to every default run.

## 7. Verification approach

**Decision**: Use `node:test` with a fake base strategy and injected model
factory. Cover approval, rejection, the reflection cap, zero reflections,
invalid outputs, metrics, trace order, and exactly-once base execution; test
arena name parsing without live OpenRouter calls.

**Rationale**: These cases prove the specified behavior and side-effect
boundary deterministically. Existing project commands are sufficient; no
additional test framework or dependency is needed.

**Alternatives considered**:
- Use live OpenRouter requests as feature tests: rejected because they are
  nondeterministic, require credentials, and cannot reliably verify call
  counts or side effects.
