# Implementation Plan: External Provider Status Tool

**Branch**: `007-provider-status-tool` | **Date**: 2026-11-28 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/007-provider-status-tool/spec.md`

**Note**: This template is filled in by the `/speckit-plan` command; its definition describes the execution workflow.

## Summary

Add a read-only `check_provider_status` tool that reports the public Statuspage status of GitHub or
Cloudflare as one compact line. The network logic lives in a new service,
`src/services/provider-status.ts`, which receives the fetch function as a dependency. That service:

- gives each attempt a 5 s budget with `AbortSignal.timeout`;
- retries once after a timeout, a network error or a 5xx response;
- validates `status.indicator` and `status.description` with Zod;
- always resolves to a one-line string of at most 200 characters, so a failure becomes an observation
  and is never thrown.

The tool is registered for ReAct and Plan-and-Execute. The fetch function is threaded through the
strategy dependencies so that tests use fakes and the benchmark runs offline.

## Technical Context

**Language/Version**: TypeScript ESM, `strict: true`, Node.js 22 LTS (global `fetch`, `Response`,
`AbortSignal.timeout`)

**Primary Dependencies**: Existing Zod and `@langchain/core/tools` / LangGraph; no new packages

**Storage**: N/A. Nothing is persisted, and the operational store is untouched.

**Testing**: `node:test` via `tsx`, with a fake fetch built from `Response` objects and a short
`timeoutMs` for the timeout cases. No real network is used.

**Target Platform**: The existing Node.js HTTP service and CLIs (arena, bench) on Windows and Linux

**Project Type**: The existing single Node.js project (agent tools, services, HTTP and CLI entrypoints)

**Performance Goals**: One check takes about 1 s against healthy pages (measured 0.5–0.9 s) and at
most about 10 s in the worst case (two 5 s attempts)

**Constraints**:

- The result is one line of at most 200 characters.
- The check never throws.
- No credentials are used and `.env` is not read.
- Tests and the benchmark make zero real requests.

**Scale/Scope**: 2 providers, 1 tool, 1 new service module. Changes touch `tools.ts`, `types.ts`,
`react.ts`, `plan-and-execute.ts` and `bench.ts`.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Gate | Result |
|---|---|---|
| I. Explicit layers and boundary validation | The external response is validated with Zod before use; the tool input is validated by the Zod schema; the service layer owns the logic and the tool only delegates | ✅ PASS |
| II. Explicit errors, side effects at the edges | The network is reached only through an injected `fetch`; failures are explicit values (an error line), not exceptions; there is no hidden I/O in the domain | ✅ PASS |
| III. Tests and types are part of delivery | New `node:test` tests for the service and the tool, plus registration checks in strategy tests; `npm run test` and `npm run typecheck` stay green | ✅ PASS (planned) |
| IV. Security by default | Public, keyless endpoints; no secrets; `.env` is not read; no credentials are added | ✅ PASS |
| V. Specs and controlled changes | spec → plan → tasks → implement; artifacts in `specs/007-provider-status-tool/`; small, focused change | ✅ PASS |
| Stack | Node 22 built-ins plus the existing Zod and LangChain; no new dependency, database or framework | ✅ PASS |

**Post-design re-check (after Phase 1)**: ✅ PASS. The design keeps I/O in
`src/services/provider-status.ts` behind an injected `fetch`, validates the external payload with Zod,
and adds no dependencies. There are no violations, so Complexity Tracking is empty.

## Project Structure

### Documentation (this feature)

```text
specs/007-provider-status-tool/
├── plan.md                         # This file
├── research.md                     # Phase 0: decisions R1–R9
├── data-model.md                   # Phase 1: provider, response, attempt outcome, result
├── quickstart.md                   # Phase 1: validation guide
├── contracts/
│   └── provider-status-tool.md     # Phase 1: tool + checker contract
├── checklists/
│   └── requirements.md             # Spec quality checklist (16/16)
└── tasks.md                        # Phase 2 (/speckit-tasks; not created here)
```

### Source Code (repository root)

```text
src/
├── services/
│   ├── provider-status.ts          # NEW: providers, fetch + timeout + retry, Zod validation, formatting
│   └── provider-status.test.ts     # NEW: success, timeout, network, 5xx, 4xx, invalid, format bounds
├── agents/
│   ├── tools.ts                    # + checkProviderStatusInputSchema, check_provider_status tool,
│   │                               #   OpsToolOptions.fetch, invokeOpsTool case
│   ├── tools.test.ts               # + tool-level tests with fake fetch, description/default checks
│   ├── types.ts                    # + "check_provider_status" in OperationalToolName
│   ├── react.ts                    # + optional fetch dependency → createOpsTools
│   ├── plan-and-execute.ts         # + optional fetch dependency; executor enum/type, planner and
│   │                               #   executor prompts list the new tool
│   └── strategies.test.ts          # + new tool available to both strategies
└── bench.ts                        # default strategy factory passes an offline fetch
```

**Structure Decision**: This stays in the existing single project. The new I/O-bearing logic goes in
`src/services/`, next to `incident-operations.ts`, and agent wiring stays in `src/agents/`. No new
directories are needed.

## Complexity Tracking

No constitution violations; nothing to justify.
