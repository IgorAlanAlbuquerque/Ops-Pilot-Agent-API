# Research: Human-Readable Ops Output

## Decision: Keep presentation formatters pure and separate from execution

- **Rationale**: `runArena` returns strategy results and the benchmark has a separate `formatBenchmarkTable` function. Pure rendering keeps tests deterministic and prevents formatting from mutating traces, scores, or metrics.
- **Alternatives considered**: Mixing terminal strings into strategy results would couple machine-readable data to one display and could affect benchmark scoring.

## Decision: Render arena output as explicit sections with a complete ordered trace

- **Rationale**: Arena currently prints each result as raw indented JSON. A report formatter can label the strategy, answer, metrics, and trace while preserving every event. Action arguments should be rendered as readable JSON without clipping.
- **Alternatives considered**: Omitting or summarizing trace events would make the output shorter but violate the requirement to preserve the evidence trail.

## Decision: Enhance the benchmark table without changing its semantic columns or score

- **Rationale**: The benchmark already aligns columns, has a pure formatter, and has tests that preserve five requested fields. Improve title, Portuguese labels, status values, and latency units while keeping row data and scoring logic intact.
- **Alternatives considered**: Adding an error column would break the existing five-column contract. Encoding runtime errors as a distinct status and retaining stderr diagnostics makes failures visible without adding a column.

## Decision: Select structured answer style only for API-originated reasoning

- **Rationale**: Benchmark scoring inspects answer text, so applying new model instructions to all strategy calls could change measured outcomes. An internal response-style option lets the chat service request readable answers while arena and benchmark calls preserve their current default mode.
- **Alternatives considered**: Changing every strategy prompt would also affect benchmark model outputs. Formatting answers after generation with another model call would add latency/cost and risk altering facts.

## Decision: Use existing system-prompt seams for API answer organization

- **Rationale**: The installed LangGraph ReAct declaration supports a `prompt` system-message option. Plan-and-Execute already has a system prompt for its final replanner output, and Reflection has a regeneration prompt. A shared style instruction can be applied at those final-answer generation points without changing planning or tool execution.
- **Alternatives considered**: Modifying the API JSON contract or adding a separate formatter service would not directly improve the model's answer and would add unnecessary behavior or response fields.

## Decision: Keep API response shape and trace/metrics semantics unchanged

- **Rationale**: The current response already separates the operator-facing `answer` from machine-readable `trace` and `metrics`; only the text organization in `answer` changes.
- **Alternatives considered**: Adding `summary`, `recommendation`, or presentation metadata fields would break existing clients and is outside the requested presentation improvement.

## Decision: Validate with local deterministic tests only

- **Rationale**: The repository already uses `node:test`, pure formatter entrypoints, and fake LangChain models. These can verify content, ordering, columns, and API shape without loading credentials, connecting to MySQL, or calling a model provider.
- **Alternatives considered**: Live model output snapshots would be nondeterministic and would make routine tests depend on external services.
