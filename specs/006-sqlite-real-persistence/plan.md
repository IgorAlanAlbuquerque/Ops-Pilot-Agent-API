# Implementation Plan: SQLite Real Persistence

**Branch**: `006-sqlite-real-persistence` | **Date**: 2026-11-28 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/006-sqlite-real-persistence/spec.md`

## Summary

Replace the MySQL/Sequelize runtime persistence with a real SQLite store built on `node:sqlite`.
Preserve the existing `OpsStore` interface, keep isolated in-memory stores for tests and benchmarks,
add incident/runbook operations, and seed one canonical Mercadinho dataset. All database writes and reads
use parameterized prepared statements; constructor DDL creates idempotent tables and domain constraints.

## Technical Context

**Language/Version**: TypeScript ESM with Node.js 22 LTS and strict mode

**Primary Dependencies**: Existing Express, LangChain/LangGraph, Zod, `node:sqlite`, and `node:test` via `tsx`;
Sequelize, MySQL, mysql2, and Umzug are removed from the implementation path

**Storage**: SQLite file from `OPSPILOT_DB`; default `data/opspilot.db`; `:memory:` for deterministic tests

**Testing**: `node:test` via `tsx`; store, tool, HTTP, benchmark, seed, and `node:sqlite` tests run without an external database

**Target Platform**: Node.js CLI and HTTP service on Windows/Linux

**Project Type**: Existing single-project Node.js service with CLI and HTTP entrypoints

**Performance Goals**: No network database latency; local reads/writes remain synchronous and bounded for small operational datasets

**Constraints**: Use the existing `OpsStore` contract, `strict: true`, Zod boundaries, prepared statements,
idempotent DDL/seed, closed-domain SQLite checks, and no `.env` credential reading

**Scale/Scope**: Small local operations dataset, approximately five services and a small number of alerts/incidents/runbooks

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Gate | Result |
|-----------|------|--------|
| Explicit boundaries and Zod validation | Store implements `OpsStore`; tools validate Zod schemas | PASS |
| Side effects and explicit errors | SQLite constructor initializes DDL; methods return domain errors | PASS |
| Tests and types | Store/tool/benchmark tests use `:memory:` and strict type checking | PASS |
| SQLite-only persistence | No production MySQL/Sequelize dependency or composition remains | PASS |
| Prepared statements and DDL | Every dynamic operation has parameter binding and constructor DDL is idempotent | PASS |
| Security by default | No credentials or external database configuration are needed | PASS |

## Project Structure

### Documentation (this feature)

```text
specs/006-sqlite-real-persistence/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
└── contracts/
    └── sqlite-store-tools.md
```

### Source Code (repository root)

```text
src/
├── store/
│   └── sqlite-ops-store.ts
├── models/
│   ├── ops-store.ts
│   └── in-memory-ops-store.ts
├── agents/
│   ├── tools.ts
│   └── types.ts
├── services/
│   └── seed-data.ts
├── index.ts
├── bench.ts
└── arena.ts
```

**Structure Decision**: Keep the application as one Node.js project. Add the store implementation under
`src/store/` rather than retaining the former Sequelize model directory. Remove production use of MySQL
composition and migrations. Preserve in-memory stores for tests and benchmark isolation.

## Constitution Check (post-design)

| Principle | Design result | Result |
|-----------|---------------|--------|
| Explicit boundaries | `SqliteOpsStore` implements `OpsStore`; HTTP and agent boundaries remain Zod-validated | PASS |
| Side effects | File initialization, DDL, seed, and queries stay in store/CLI composition boundaries | PASS |
| Tests and types | `:memory:` store/tool tests and strict type checking cover all introduced behavior | PASS |
| SQLite-only persistence | Production uses `node:sqlite`; no MySQL/Sequelize runtime path remains | PASS |
| Data safety | Closed-domain CHECK constraints, parameter binding, idempotent seed, and ignored `data/` protect state | PASS |

No unresolved constitutional gate or implementation exception is required.
