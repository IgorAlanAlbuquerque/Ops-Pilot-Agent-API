# Benchmark CLI Contract

## Invocation

Run all three scenarios with both strategies:

```powershell
npm run bench
```

Run one scenario:

```powershell
npm run bench -- --scenario C2
```

Run the selected scenarios without Plan-and-Execute replanner calls:

```powershell
npm run bench -- --no-replanner
npm run bench -- --scenario C3 --no-replanner
```

Scenario values are `C1`, `C2`, and `C3`, case-insensitive. Unknown scenarios,
duplicate selectors, unknown options, and a selector missing its value are
errors.

## Result table

The command prints one consolidated table with exactly these columns:

```text
cenario | estrategia | acerto | LLcalls | latencyMs
```

The default run produces six data rows. A single-scenario run produces two.
Failed strategy runs are marked `false`; missing metrics are shown as
unavailable, and a diagnostic is written to stderr.

## State oracle

Scoring follows the C1-C3 state rules in [data-model.md](../data-model.md).
Answer counts for C1/C3 are checked against values derived from the initial
store snapshot. C2 interprets severity 2 as `high`, without changing the
general operational severity validation.
