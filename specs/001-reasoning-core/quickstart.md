# Quickstart: Núcleo de Raciocínio do OpsPilot

This guide validates the seeded operational store, both strategies, and the arena.

## Prerequisites

- Node.js 22 LTS and npm.
- OpenRouter key and model configuration in the process environment for live arena runs. Never commit credential values.

## Install and static validation

```powershell
npm ci
npm run typecheck
npm run test
```

Expected: typecheck succeeds; tests complete without network access or OpenRouter credentials. Store and trace tests use scripted fake models and an isolated in-memory fixture.

## Verify the JSON seed

The canonical seed is `src/data/ops-seed.json`; no database or environment file is required. Run:

```powershell
npm run seed
```

Expected: the JSON is schema-validated and reports exactly six services and seven alerts (four `firing`, three `resolved`), including Catalog. Each strategy starts with a fresh in-memory copy; tool-created incidents are visible to later steps in that run and do not alter the JSON fixture.

## Compare strategies

Set `OPENROUTER_API_KEY` and `OPENROUTER_MODEL` in the process environment, then run:

```powershell
npm run arena -- --input "Liste os alertas disparando e abra um incidente para o serviço afetado mais crítico." --strategies react,plan-and-execute --max-iterations 5
```

Expected: one result per selected strategy, each with an answer, ordered trace, `llmCalls`, and `latencyMs`. Each strategy starts from a fresh copy of the same JSON fixture. ReAct executes at most five tool calls; Plan-and-Execute executes at most five planned steps and never more than eight. The Plan-and-Execute executor invokes validated tools, records completed `[step, observation]` pairs, and asks the replanner to `follow`, `adjust`, or `end` after each step.

The `list_alerts` tool accepts `firing`, `resolved`, or `all`; if `status` is omitted, it defaults to `firing`.

The accepted incident severities are `low`, `medium`, `high`, and `critical`. `sev2` is intentionally unsupported and must be replaced with one of those values; the model must not guess a mapping.

## Limit and validation checks

- Run the arena with a positive `--max-iterations` value and verify the configured cap is honored.
- Run with an unknown strategy name or invalid limit and verify the CLI exits with a validation error rather than silently using a fallback.
- In deterministic tests, script a tool result and verify the trace ordering `action` then `observation`, and verify Plan-and-Execute replans after each executed step and covers all three decisions.
- Simulate an empty or invalid structured response and verify the single JSON-mode retry is counted; if it also fails, verify the error identifies the Plan-and-Execute stage and no invalid tool arguments are executed.
- Verify a missing OpenRouter variable fails a live run explicitly without printing credential values.
