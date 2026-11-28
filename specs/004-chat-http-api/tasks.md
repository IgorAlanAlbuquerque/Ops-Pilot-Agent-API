# Tasks: Chat HTTP API

**Input**: Design documents from `/specs/004-chat-http-api/`

**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/chat-http.md](./contracts/chat-http.md)

**Tests**: Integration tests are required by the specification; use `node:test` and deterministic fakes without database or external network access.

**Organization**: Tasks are grouped by user story to enable independent implementation and testing of each story.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel because files and prerequisites do not overlap
- **[Story]**: User-story traceability label
- Every task names its target file path

## Phase 1: Setup

The project already has Express, Zod, TypeScript, and `node:test` configured. No dependency or project initialization changes are required.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Establish the injectable HTTP boundary and named strategy catalog required by all user stories.

- [X] T001 [P] Create an injectable Express app factory and JSON middleware in `src/http/server.ts`; do not bind a listener or connect to MySQL from the app factory.
- [X] T002 [P] Create a base strategy catalog for `react` and `plan-and-execute`, constructed from an injected `OpsStore`, in `src/agents/index.ts`.

**Checkpoint**: HTTP app and strategy catalog can be composed independently; user-story work can begin.

---

## Phase 3: User Story 1 - Send a chat request to an operational strategy (Priority: P1) 🎯 MVP

**Goal**: Accept valid chat requests, default to ReAct, select a registered base strategy, and return its result.

**Independent Test**: Exercise the Express app through an ephemeral HTTP listener using a deterministic fake strategy; verify omitted strategy defaults to `react`, explicit registered strategy selection, forwarded message, and exact 200 response fields without network access.

### Tests for User Story 1

- [X] T003 [US1] Add HTTP integration tests for default and explicit strategy selection with a deterministic fake in `src/http/server.test.ts`.

### Implementation for User Story 1

- [X] T004 [US1] Implement chat orchestration in `src/services/chat.ts`, resolving the requested base strategy and invoking it with the message and `maxIterations: 10`.
- [X] T005 [US1] Implement the `POST /chat` success path in `src/http/server.ts`, applying request defaults and returning exactly `answer`, `trace`, and `metrics`.
- [X] T006 [US1] Wire the runtime `OpsStore`, app, HTTP listener, and server/database shutdown lifecycle in `src/index.ts`.

**Checkpoint**: A valid request can reach either registered base strategy and return its result; the service can run with the configured operational store.

---

## Phase 4: User Story 2 - Request a reflected strategy result (Priority: P2)

**Goal**: Optionally decorate the selected base strategy with Reflection and preserve its trace and additional call metrics.

**Independent Test**: Send a reflected request through the HTTP app using a fake base strategy and injected deterministic critic model; verify the reflection critique and metrics without external calls. Also verify the unreflected path does not invoke the critic.

### Tests for User Story 2

- [X] T007 [US2] Add HTTP integration tests for reflected and unreflected requests using a fake strategy and fake critic model in `src/http/server.test.ts`.

### Implementation for User Story 2

- [X] T008 [US2] Apply `withReflection` to the selected base strategy only when `reflect` is true in `src/services/chat.ts`, with an injectable Reflection model factory for tests.

**Checkpoint**: Reflection is opt-in, works with the default or explicitly selected base strategy, and its additional calls appear in returned metrics.

---

## Phase 5: User Story 3 - Receive actionable request errors and timeout responses (Priority: P3)

**Goal**: Distinguish invalid requests, unknown strategies, and strategy deadline expiry with the specified HTTP responses.

**Independent Test**: Exercise malformed JSON, invalid fields, unknown strategy, ordinary strategy rejection, and a pending strategy with a short injected timeout; verify 400 issues, 422 without invocation, explicit non-success handling, and one 504 response even if the strategy later settles.

### Tests for User Story 3

- [X] T009 [US3] Add HTTP integration tests for validation/parser errors, unknown strategies, strategy failures, 180-second deadline behavior via an injected short timeout, and late settlement in `src/http/server.test.ts`.

### Implementation for User Story 3

- [X] T010 [US3] Map Zod and malformed-JSON failures to HTTP 400 with `issues`, unknown strategy errors to HTTP 422, other strategy failures to a non-success JSON error, and strategy deadline expiry to HTTP 504 without a second response in `src/http/server.ts`.

**Checkpoint**: Every specified request failure has a deterministic status and response; timeout cannot send a late second response.

---

## Phase 6: Polish & Cross-Cutting Concerns

**Purpose**: Verify the integrated feature and keep the validation guide consistent with the final implementation.

- [X] T011 Update executable validation steps and expected integration outcomes in `specs/004-chat-http-api/quickstart.md`.
- [X] T012 Run the quickstart integration command and `npm run typecheck`; resolve any feature-related failures in `src/http/server.ts`, `src/http/server.test.ts`, `src/services/chat.ts`, `src/agents/index.ts`, or `src/index.ts`.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: No changes required; project dependencies and test tooling already exist.
- **Foundational (Phase 2)**: No prior feature tasks; T001 and T002 can run in parallel.
- **User Story 1 (Phase 3)**: Depends on T001 and T002; delivers the MVP.
- **User Story 2 (Phase 4)**: Depends on the working base strategy invocation from User Story 1.
- **User Story 3 (Phase 5)**: Depends on the HTTP route and strategy execution from User Story 1.
- **Polish (Phase 6)**: Depends on all three user stories being implemented.

### User Story Dependencies

- **User Story 1 (P1)**: Depends on the foundational app factory and strategy catalog; no dependency on another story.
- **User Story 2 (P2)**: Depends on User Story 1's chat service and route.
- **User Story 3 (P3)**: Depends on User Story 1's route and service; independent of Reflection behavior in User Story 2.
- User Stories 2 and 3 are logically independent after User Story 1, but their integration tests share `src/http/server.test.ts`; execute their file edits sequentially unless the tests are first split into separate files.

### Within Each User Story

- Add the story's deterministic test before its implementation and verify that it fails for the missing behavior.
- Implement the service behavior before adding or finalizing its HTTP translation.
- Complete each story checkpoint before proceeding to the next priority.

### Parallel Opportunities

- T001 (`src/http/server.ts`) and T002 (`src/agents/index.ts`) touch different files and can be implemented in parallel.
- After User Story 1, the Reflection service work and HTTP error work are logically separable, but current test tasks share `src/http/server.test.ts`, so keep those edits sequential.

---

## Parallel Example: Foundational Work

```text
Task: "Create an injectable Express app factory in src/http/server.ts"
Task: "Create the named base strategy catalog in src/agents/index.ts"
```

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete T001 and T002.
2. Add T003 and verify it fails before implementation.
3. Complete T004-T006.
4. Validate User Story 1 through its deterministic HTTP integration test.

### Incremental Delivery

1. Deliver base chat requests with User Story 1.
2. Add optional Reflection and verify its critique/metrics with User Story 2.
3. Add validation, unknown-strategy, and deadline responses with User Story 3.
4. Update the quickstart and run integration tests and type checking.

## Notes

- Tests are required because the feature specification explicitly requires deterministic HTTP integration coverage.
- [P] tasks touch different files and have no dependency on incomplete tasks.
- The HTTP deadline does not cancel underlying strategy work because `ReasoningStrategy.run` currently has no cancellation signal; verify only the required single-response behavior.
- Do not add test-client dependencies or read `.env`.
