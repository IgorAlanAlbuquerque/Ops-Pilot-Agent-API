# Implementation Plan: Chat HTTP API

**Branch**: `004-chat-http-api` | **Date**: 2026-11-18 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/004-chat-http-api/spec.md`

## Summary

Expose operational reasoning through `POST /chat`. Validate the JSON request at the HTTP boundary, resolve the requested base strategy from a named catalog, optionally decorate it with Reflection, and return the strategy result. Keep the application factory injectable so integration tests can use fake strategies, a fake reflection model, and a short timeout without database or network access.

## Technical Context

**Language/Version**: TypeScript ESM, Node.js 22 LTS, strict mode

**Primary Dependencies**: Express and Zod already in the project; existing LangChain reasoning strategies; no new dependencies planned

**Storage**: Existing `OpsStore` abstraction; runtime server uses the configured Sequelize/MySQL store, while integration tests inject fakes

**Testing**: `node:test` via `tsx`; `npm run test` and `npm run typecheck`

**Target Platform**: Node.js HTTP service

**Project Type**: Existing single-project Node.js service

**Performance Goals**: Return a timeout response once a strategy has exceeded the specified 180-second request deadline; do not make a late second response

**Constraints**: Keep Zod validation and HTTP error translation at the route boundary. Existing strategies require `maxIterations`; use the arena's default of 10 for HTTP requests, with Plan-and-Execute retaining its internal cap of eight. Current `ReasoningStrategy.run` has no cancellation signal, so a timed-out strategy may continue executing even though its result must not be sent.

**Scale/Scope**: One `POST /chat` route and the two existing base strategy names (`react`, `plan-and-execute`); no authentication, streaming, or new persistence behavior

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Gate | Status |
|-----------|------|--------|
| Explicit Model/Service/Controller boundaries and Zod validation at HTTP boundaries | Route validates and translates failures; strategy catalog composes strategies; existing store remains behind strategies | PASS |
| Explicit errors and side effects at the edges | HTTP statuses are produced by the route; database/store access remains in strategy dependencies | PASS |
| Tests and types are part of delivery | Add deterministic `node:test` integration tests and preserve strict type checking | PASS |
| Security by default | No credentials are embedded or read from `.env`; test path avoids external services | PASS |
| Spec Kit and controlled changes | Plan produces discrete route, registry, entrypoint, and test changes with no unrelated refactors | PASS |

No constitution violations or exceptions are required.

## Project Structure

### Documentation (this feature)

```text
specs/004-chat-http-api/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   └── chat-http.md
└── tasks.md
```

### Source Code (repository root)

```text
src/
├── agents/
│   └── index.ts                # Named base strategy catalog and optional Reflection composition
├── services/
│   └── chat.ts                 # Strategy selection and chat orchestration
├── http/
│   ├── server.ts               # Injectable Express app and POST /chat route
│   └── server.test.ts          # Deterministic HTTP integration coverage
└── index.ts                    # Runtime store and HTTP server startup
```

**Structure Decision**: Extend the existing single `src/` project and preserve the Model/Service/Controller boundaries. `src/agents/index.ts` provides the named base strategy catalog, `src/services/chat.ts` performs strategy selection and optional Reflection composition, `src/http/server.ts` validates requests and maps domain outcomes to HTTP, and `src/index.ts` owns production startup.

## Phase 0: Outline & Research

Completed decisions and alternatives are recorded in [research.md](./research.md). Repository review confirmed:

- Express and Zod are already declared dependencies; no package change is needed.
- `ReasoningStrategy.run` accepts `{ input, maxIterations }` and returns `answer`, `trace`, and `metrics`.
- Existing strategies support dependency injection for store/model use, and Reflection accepts an injected model factory.
- `src/index.ts` is currently empty and `npm run dev` already points to it.
- The runtime store helper closes its Sequelize connection when its callback returns, so the HTTP entrypoint must keep the runtime lifetime open until server shutdown rather than return immediately after `listen`.

No unresolved technical clarifications remain.

## Phase 1: Design & Contracts

### Design decisions

- Export an app factory with injectable chat service and timeout duration. The production default uses 180,000 ms; tests use a short duration.
- Keep the base registry limited to `react` and `plan-and-execute`. The chat service resolves the base name first and, if requested, applies `withReflection` to that strategy. Unknown base names return 422 before any invocation.
- Pass the submitted message as `input` and use `maxIterations: 10`, matching the existing arena default.
- Validate JSON body shape with Zod in the HTTP controller before passing the request to the chat service. Return Zod issues under `issues`; translate malformed JSON parser failures to the same 400 error family rather than Express's default HTML error.
- Validate the strategy result with Zod before serializing it; invalid results and strategy failures produce an explicit non-success JSON response.
- Use an explicit request deadline around strategy execution and clear its timer when execution settles. Once the deadline wins, send 504 and do not send a later response if the strategy settles. The strategy itself is not cancelled because the current strategy interface has no abort signal; this limitation is documented in [research.md](./research.md).
- Keep server listening and database lifetime management in `src/index.ts`; expose the Express app separately so tests do not start a production listener or connect to MySQL. Keep orchestration and strategy selection in `src/services/chat.ts`, not in the route handler.
- Use only Node built-ins for HTTP integration tests (an ephemeral listener and `fetch`); do not add a test-client dependency.

### Data and contract artifacts

- Entity and validation design: [data-model.md](./data-model.md)
- HTTP request/response contract: [contracts/chat-http.md](./contracts/chat-http.md)
- Local validation steps: [quickstart.md](./quickstart.md)

### Constitution Check (post-design)

| Principle | Design result | Status |
|-----------|---------------|--------|
| Explicit boundaries and validation | Request parsing is in the HTTP layer; strategies receive typed domain input | PASS |
| Explicit errors and edge effects | Invalid input, unknown strategy, and timeout are mapped to explicit HTTP responses; store I/O remains behind strategy/store dependencies | PASS |
| Tests and types | Integration cases use injected fakes and the repository's existing test/typecheck commands | PASS |
| Security by default | No secrets are added; tests and app factory do not require external network or database access | PASS |
| Controlled Spec Kit changes | Work is bounded to the endpoint, catalog, startup wiring, tests, and directly related docs | PASS |

No design violations or exceptions are required.
