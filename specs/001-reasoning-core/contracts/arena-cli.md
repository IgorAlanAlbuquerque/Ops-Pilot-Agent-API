# Arena CLI Contract

**Feature**: [spec.md](../spec.md)  
**Design**: [quickstart.md](../quickstart.md)

## Invocation

```text
npm run arena -- --input <request> [--strategies react,plan-and-execute] [--max-iterations <positive-integer>]
```

- `--input` is required and non-empty.
- `--strategies` accepts `react`, `plan-and-execute`, or both. If omitted, both run.
- `--max-iterations` must be a positive integer. Its default is 10.
- Unknown flags, invalid values, and missing input fail explicitly; the CLI does not silently substitute defaults for invalid input.

## Execution and output

- Each selected strategy receives the same request and a fresh copy of the canonical in-memory seed fixture.
- Results are printed separately and include strategy name, answer, ordered trace, `llmCalls`, and `latencyMs`.
- The arena comparison does not mutate runtime MySQL data.
- ReAct is bounded by the tool-call limit. Plan-and-Execute is bounded by the configured iteration limit and an absolute eight executed-step cap.
