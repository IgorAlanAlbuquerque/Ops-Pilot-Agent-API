# Quickstart: Operational Benchmark

## Prerequisites

- Node.js 22 LTS and project dependencies installed.
- An OpenRouter model configured in the process environment for live runs.
- Deterministic benchmark tests require no credentials and make no network
  calls.

## Run the benchmark

Run all six scenario/strategy combinations:

```powershell
npm run bench
```

Select one scenario or disable Plan-and-Execute replanning:

```powershell
npm run bench -- --scenario C1
npm run bench -- --scenario C2 --no-replanner
```

The unfiltered output must contain six rows with exactly these columns:
`cenario`, `estrategia`, `acerto`, `LLcalls`, and `latencyMs`. C2 creates
Checkout, Payments, and Catalog incidents at severity `high` (the benchmark's
severity-2 mapping), then resolves the Checkout incident.

## Validate

Run benchmark and Plan-and-Execute tests:

```powershell
node --import tsx --test src/bench.test.ts src/agents/strategies.test.ts
npm run typecheck
```

Run the complete project validation:

```powershell
npm run test
npm run typecheck
```

See the [CLI contract](./contracts/bench-cli.md) and
[state scoring model](./data-model.md).
