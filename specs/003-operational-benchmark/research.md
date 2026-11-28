# Research: Operational Benchmark

## 1. Benchmark correctness oracle

**Decision**: Capture initial services, alerts, and incidents from each
isolated store, then compare the final store to scenario-specific expectations.
Also verify the natural-language numeric claim for C1/C3 against a value
computed from that initial state.

**Rationale**: A plausible answer does not prove that the correct operational
actions occurred. State snapshots directly verify the store mutations, while
the two count scenarios additionally require checking the requested numeric
answer.

**Alternatives considered**:
- Score only the response text: rejected because actions may not have occurred.
- Score only final state: rejected for C1/C3 because their numeric answer is
  part of the task even when no corresponding state mutation happens.

## 2. Reproducible state and ordering

**Decision**: Instantiate a fresh `InMemoryOpsStore(primarySeed)` for each
scenario/strategy pair. Derive facts from the per-run initial state. Sort C3
eligible firing alerts by ascending `createdAt`, then lexicographically
ascending `id`.

**Rationale**: This isolates writes across the six executions and gives
deterministic behavior even when multiple seeded alert timestamps are equal.

**Alternatives considered**:
- Share one store among strategies: rejected because earlier mutations would
  contaminate later score results.
- Depend on Map insertion order to resolve timestamp ties: rejected because
  tie-breaking should be explicit and stable.

## 3. Disabling Plan-and-Execute replanning

**Decision**: Add `enableReplanner?: boolean` to the Plan-and-Execute factory
dependencies, default true. With false, route executor directly to another
executor when a planned step and budget remain, otherwise finish.

**Rationale**: This suppresses replanner model calls without changing existing
default runs or affecting ReAct. It preserves the planner's original step
sequence and the current executor/tool validation.

**Alternatives considered**:
- Add a special benchmark-only fork of Plan-and-Execute: rejected because it
  duplicates graph logic and risks divergence.
- Remove all planning and run a fixed executor: rejected because
  `--no-replanner` should disable replanning, not planning.

## 4. C2 severity 2

**Decision**: In the benchmark's C2 request, state that severity 2 maps to
`high`. Keep the store's accepted severity enum and general `sevN` rejection
unchanged.

**Rationale**: The user selected `high` as the benchmark's meaning for severity
2. A benchmark-specific prompt mapping satisfies C2 without broadening the
domain's accepted severity values.

**Alternatives considered**:
- Change all tool validation to map numeric severity aliases: rejected as
  unrelated global behavior and inconsistent with the existing explicit
  rejection of `sev2`.

## 5. CLI output and failures

**Decision**: Expose `--scenario C1|C2|C3` and `--no-replanner`. Print a custom
ASCII table with exactly `cenario`, `estrategia`, `acerto`, `LLcalls`, and
`latencyMs`. Report a failed run to stderr, show its correctness as false, and
render metrics as unavailable when a strategy throws before returning them.

**Rationale**: A custom renderer avoids the extra index column from
`console.table` and keeps the output contract stable. Errors remain visible
without aborting the remaining independent combinations.

**Alternatives considered**:
- Let one strategy error abort all remaining rows: rejected because the
  benchmark should still report independent strategy/scenario results.
- Fill missing metrics with zero: rejected because that would imply a
  successful measured run.

## 6. Deterministic testing

**Decision**: Inject a strategy factory into `runBenchmark` tests to simulate
observable state changes and answers. Add focused Plan-and-Execute tests that
count model calls with replanning disabled and enabled.

**Rationale**: This verifies score logic and row shape without OpenRouter
network requests; the strategy-level test confirms the replanner option
actually changes graph execution.

**Alternatives considered**:
- Require live model-backed benchmark runs in tests: rejected because they
  are nondeterministic and require credentials.
