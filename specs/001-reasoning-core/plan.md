# Implementation Plan: Núcleo de Raciocínio do OpsPilot

**Branch**: `master` | **Feature**: `001-reasoning-core` | **Date**: 2026-11-15 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/001-reasoning-core/spec.md`

## Summary

Provide a shared strategy contract and two bounded approaches for operating on alerts and incidents. ReAct will use the requested `createReactAgent` prebuilt graph; Plan-and-Execute will use a sequential LangGraph with short string steps, tool-backed execution, a `done` history, and a replanner that chooses `follow`, `adjust`, or `end` after each operation. Both share the requested `ChatOpenAI` OpenRouter-compatible configuration, Zod-validated tools, trace events and per-run metrics. Plan-and-Execute retries an unparseable structured response once with JSON mode and reports the failing graph stage if both attempts fail. For the current development phase, a versioned JSON fixture is the data source and each strategy uses an isolated in-memory copy; Sequelize/MySQL is retained but not connected by default.

Although the installed LangGraph marks `createReactAgent` as deprecated, retain it because the implementation request explicitly names that API and its `recursionLimit: 12` guard. Keep this use isolated in `src/agents/react.ts`.

## Technical Context

**Language/Version**: TypeScript ESM, strict mode, Node.js 22 LTS. The planning environment currently has Node.js 24.15; implementation must remain compatible with Node 22.

**Primary Dependencies**: Existing LangChain Core, LangGraph, and `@langchain/openai`; Zod 4, Sequelize 6, `mysql2` for the Sequelize MySQL dialect, and Umzug for versioned migrations. Do not add a separate `langchain` or `@langchain/openrouter` package for the requested prebuilt agent and OpenAI-compatible model factory. Keep all package versions consistent with the lockfile and validate Node 22 compatibility.

**Storage**: `src/data/ops-seed.json` is the canonical initial dataset. It is validated at load time and copied into a fresh in-memory store for each strategy run, including tools and arena comparisons. New or resolved incidents are available to later steps in that run but do not modify the source JSON or persist after it ends. Sequelize/MySQL models and migrations remain available for a future persistence phase; current defaults do not require `DATABASE_URL`.

**Testing**: `node:test` through `tsx`; `npm run test` and `npm run typecheck`. Inject scripted fake models and fresh in-memory stores so tests require no OpenRouter credentials or network.

**Target Platform**: Node.js 22 LTS server and CLI.

**Project Type**: Single TypeScript application with internal agent strategies, persistence services, a CLI arena, and a seed command.

**Performance Goals**: No response-time SLA is specified. Report total strategy latency in milliseconds and count every model invocation, including planning and replanning.

**Constraints**: `OPENROUTER_API_KEY` and `OPENROUTER_MODEL` are required for live model runs; use `ChatOpenAI` with `configuration.baseURL` set to `https://openrouter.ai/api/v1` and temperature zero. Missing configuration and external failures must be explicit. Never read or commit `.env` values. Offline tests must not invoke a live model. ReAct uses a graph recursion limit no greater than 12 and must also honor the configured iteration cap; Plan-and-Execute caps executed steps by both the configured limit and eight total steps. Its executor uses structured output to select a tool/arguments and then invokes the Zod-validated application tool; all planner, executor, and replanner LLM calls count in the metrics.

**Scale/Scope**: One operator request per strategy run; six seeded services and seven seeded alerts; four alerts in `firing` and three in `resolved` states; maximum eight Plan-and-Execute tool steps per run.

## Constitution Check

### Pre-design gate

- **I. Explicit layers and boundary validation — PASS**: Sequelize models and repository adapters own persistence; services implement incident operations; agent tools are validated adapters; `arena.ts` and the seed command are CLI boundaries. No new HTTP controller is needed for this internal CLI feature.
- **II. Explicit errors and edge effects — PASS**: Database and model calls remain in adapters/boundaries. Invalid tool input, missing configuration, persistence errors, and model failures are returned explicitly; no success-shaped fallback is planned.
- **III. Tests and types — PASS**: Use strict TypeScript and focused `node:test` tests with fake models and in-memory storage; run the repository's test and typecheck commands during implementation.
- **IV. Security by default — PASS**: Read credentials from process environment, validate presence without logging values, and do not read or commit `.env`.
- **V. Spec Kit and controlled changes — PASS**: The plan follows the approved feature specification, introduces only feature-scoped files, and leaves task breakdown to `/speckit-tasks`.

### Post-design gate

- **I — PASS**: The design separates Sequelize/in-memory adapters, domain operations, agent-facing tools, and CLI entry points.
- **II — PASS**: All persistence/model effects are bounded to adapters; invalid input and limit termination are explicit.
- **III — PASS**: The design includes deterministic store, trace, and workflow tests with no network dependency.
- **IV — PASS**: OpenRouter credentials remain environment-only; arena comparison operates on isolated fixture copies rather than mutating runtime MySQL data.
- **V — PASS**: The design artifacts are scoped to `specs/001-reasoning-core`; no unrelated application behavior is included.

## Design Decisions

1. **One shared strategy result shape**: `run(input)` returns an answer, an ordered discriminated trace, and `{ llmCalls, latencyMs }`. The iteration setting is included in the run input so both strategies receive the same cap.
2. **Trace only records observable events**: ReAct trace is reconstructed from the prebuilt agent's message state: visible assistant text, tool calls, and tool results. Do not attempt to expose private model reasoning. Plan-and-Execute adds plan and critique/replan events.
3. **Iteration semantics**: For ReAct, one iteration is one executed operational tool call; attempts after the cap are explicitly rejected without invoking the domain operation. For Plan-and-Execute, one iteration is one executed planned tool step. Planning and replanning calls count in `llmCalls`, but not as executed steps. At a limit, return an explicit partial answer/trace rather than silently continuing.
4. **Plan bound**: Eight is a total executed-step cap across the entire Plan-and-Execute run, including steps introduced by replanning. The effective cap is `min(maxIterations, 8)`.
5. **Requested ReAct API**: Use `createReactAgent` from `@langchain/langgraph/prebuilt` with the shared model and tools, as requested. Set `recursionLimit` to 12 as a hard graph guard and derive a no-larger run limit from `maxIterations`; ensure tool execution cannot exceed that run limit and report partial results explicitly.
6. **Plan-and-Execute control flow**: A `StateGraph` contains planner, executor, and replanner nodes, with `plan: string[]` and `done: [string, string][]`. The planner emits at most eight short, executable steps. For each step the executor asks the shared model to select a tool and arguments, validates/invokes the tool, then appends the step/result pair to `done`. The replanner runs after each step and chooses `follow` (keep remaining steps), `adjust` (replace remaining steps), or `end` (return a final answer). Adjusted plans are trimmed to the remaining total capacity.
7. **Shared tool/service boundary**: `src/agents/tools.ts` wraps the three Zod tool schemas and calls domain services. Default strategies use an in-memory adapter hydrated from JSON; Sequelize/MySQL adapters remain unused by current CLI and seed paths.
8. **Arena isolation**: Each selected strategy receives a fresh copy of the same JSON seed in memory. Tool mutations from one strategy cannot affect another strategy, the source fixture, or MySQL.
9. **Deterministic seed**: `src/data/ops-seed.json` is the canonical fixture for six services and seven varied alerts (four `firing`, three `resolved`), including Catalog. `npm run seed` validates it by loading the same JSON into a fresh in-memory store and verifying the expected counts; no database URL is required.
10. **Database compatibility**: Sequelize 6's MySQL dialect uses `mysql2`; replace the currently declared `mysql` driver dependency with `mysql2`. Use versioned migrations for schema changes and never use destructive schema synchronization.
11. **Structured-output recovery**: Explicitly use function calling as the primary structured-output method. If it produces an empty or unparsable result, make exactly one JSON-mode attempt for the same schema and input. Count both model calls; if the retry fails, throw an error identifying planner, executor, or replanner. Never invoke an operational tool before its executor output validates.

## Phase 0: Research

Research decisions, alternatives, and source references are in [research.md](./research.md). No unresolved technical unknowns remain for this plan.

## Phase 1: Design & Contracts

### Data model

The domain entities, fields, validation constraints, relationships, and state transitions are defined in [data-model.md](./data-model.md).

### Contracts

- [Reasoning strategy contract](./contracts/reasoning-strategy.md)
- [Incident tools contract](./contracts/incident-tools.md)
- [Arena CLI contract](./contracts/arena-cli.md)

### Validation guide

Runnable setup, deterministic checks, seed execution, and arena examples are in [quickstart.md](./quickstart.md).

## Project Structure

```text
specs/001-reasoning-core/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
└── contracts/
    ├── reasoning-strategy.md
    ├── incident-tools.md
    └── arena-cli.md

src/
├── agents/
│   ├── model.ts
│   ├── types.ts
│   ├── trace.ts
│   ├── tools.ts
│   ├── react.ts
│   ├── plan-and-execute.ts
│   ├── tools.test.ts
│   ├── trace.test.ts
│   └── strategies.test.ts
├── models/
│   ├── database.ts
│   ├── service.ts
│   ├── alert.ts
│   ├── incident.ts
│   ├── ops-store.ts
│   ├── sequelize-ops-store.ts
│   ├── in-memory-ops-store.ts
│   └── ops-store.test.ts
├── data/
│   └── ops-seed.json
├── services/
│   ├── incident-operations.ts
│   └── seed-data.ts
├── migrations/
│   ├── runner.ts
│   └── 001-create-operational-tables.ts
├── arena-cli.test.ts
├── arena-runner.test.ts
├── arena.ts
├── seed.ts
```

**Structure Decision**: Keep the feature in the existing single `src/` project and honor the requested `src/agents/` entry points. `models/` owns persistence models and store adapters; `services/` owns incident business operations; agent tools are thin validated adapters; `arena.ts` and `seed.ts` are CLI boundaries. Tests live beside the relevant code under `src/**/*.test.ts` to match the existing `npm run test` selector.

## Complexity Tracking

No constitution violations or additional projects are introduced. The OpenAI-compatible OpenRouter URL follows the requested factory example; `mysql2` is required by Sequelize's MySQL dialect, and the custom graph is required for the specified sequential plan/replan behavior.
