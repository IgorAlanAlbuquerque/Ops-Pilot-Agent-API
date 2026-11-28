# Quickstart: Camada Reflection

## Prerequisites

- Node.js 22 LTS and project dependencies installed.
- No OpenRouter credentials are required for the deterministic tests.
- Live arena runs use the same `OPENROUTER_API_KEY` and `OPENROUTER_MODEL`
  configuration as the existing strategies. Do not place credentials in
  committed files.

## Validate locally

Run the focused Reflection and arena tests:

```powershell
node --import tsx --test src/agents/reflection.test.ts src/arena-cli.test.ts src/arena-runner.test.ts
```

Run the full test suite and typecheck:

```powershell
node --import tsx --test "src/**/*.test.ts"
npm run typecheck
```

The focused tests must verify approval without regeneration, feedback-based
regeneration, the final unapproved answer at the configured cap, zero
reflections, accurate LLM call counts, and that the base strategy runs once.
They must not make network requests.

## Run the reflected arena

With model configuration available in the process environment:

```powershell
npm run arena -- --input "Summarize firing alerts" --strategies reflect:react
npm run arena -- --input "Check checkout and open an incident if needed" --strategies reflect:plan-and-execute
```

Expected output includes the reflected strategy name, its ordered base and
critique trace events, the final answer (marked unapproved if it was regenerated
after the last rejected critique), and metrics including critic/regeneration
calls. See [reflection contract](./contracts/reflection.md) and
[arena CLI contract](./contracts/arena-cli.md).
