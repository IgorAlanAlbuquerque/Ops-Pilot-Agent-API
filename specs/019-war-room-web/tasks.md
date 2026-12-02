# Tasks: War Room Web

**Input**: Design documents from `/specs/019-war-room-web/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/

**Tests**: Test tasks are included because the constitution requires tests for new logic and because the acceptance scenarios require independently verifiable chat, trace, decision, API configuration, CORS, and accessibility behavior.

**Organization**: Tasks are grouped by user story so each increment can be implemented and validated independently.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel because it touches a different file and has no dependency on an incomplete task
- **[Story]**: US1, US2, US3, or US4 maps the task to a user story
- Every implementation task includes an exact file path

## Path Conventions

- Frontend: `web/src/`
- Backend: `src/http/`
- Feature documentation: `specs/019-war-room-web/`

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Initialize the frontend and shared project tooling.

- [x] T001 Create the Vite React TypeScript structure under `web/` per `specs/019-war-room-web/plan.md`
- [x] T002 [P] Add React, React DOM, Zod, Vite, TypeScript, Vitest, and testing dependencies to `web/package.json`
- [x] T003 [P] Configure strict TypeScript compiler options in `web/tsconfig.json`
- [x] T004 [P] Configure the Vite development server and build in `web/vite.config.ts`
- [x] T005 [P] Add frontend scripts for `dev`, `build`, `test`, and `typecheck` in `web/package.json`
- [x] T006 Create the application entrypoint and document root in `web/src/main.tsx` and `web/index.html`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Establish API routing, CORS, shared types, validation, and browser state needed by every story.

**CRITICAL**: No user story implementation may begin until this phase is complete.

- [x] T007 Add exact-origin CORS allowlisting from `OPSPILOT_CORS_ORIGINS` in `src/http/server.ts`
- [x] T008 [P] Add CORS preflight and allowed headers for browser chat calls in `src/http/server.ts`
- [x] T009 [P] Mount the chat handler at `/opspilot/chat` while preserving `/chat` compatibility in `src/http/server.ts`
- [x] T010 [P] Add backend tests for allowlisted CORS, preflight, prefixed chat routing, and disallowed origins in `src/http/server.test.ts`
- [x] T011 [P] Define the typed chat request, 200 response, trace event, metrics, and 202 pending response schemas in `web/src/types/chat.ts`
- [x] T012 [P] Implement API URL normalization and validation for valid HTTP(S) origins with no credentials or fragments in `web/src/services/api-config.ts`
- [x] T013 [P] Implement the fetch adapter that posts trimmed chat input to `<origin>/opspilot/chat` and validates responses in `web/src/services/chat-api.ts`
- [x] T014 [P] Add browser-safe text and unknown trace-event fallback types in `web/src/types/trace.ts`
- [x] T015 [P] Add unit tests for URL normalization, empty input rejection, and malformed 200/202 response handling in `web/src/services/chat-api.test.ts`

**Checkpoint**: Frontend and API foundations are ready; user story work can proceed independently.

---

## Phase 3: User Story 1 - Conversar com o OpsPilot (Priority: P1) MVP

**Goal**: Deliver a responsive chat surface that sends messages, shows loading and errors, preserves conversation state, and presents successful answers.

**Independent Test**: Start the app, send a valid message, verify the user message and API answer, then verify whitespace rejection and network-error recovery without trace or settings features.

### Implementation for User Story 1

- [x] T016 [P] [US1] Define the `Conversation`, `ChatMessage`, and `sending/success/error` state model in `web/src/types/conversation.ts`
- [x] T017 [P] [US1] Implement the chat state reducer and duplicate-request prevention in `web/src/services/chat-state.ts`
- [x] T018 [US1] Implement the chat API controller that preserves the input and prior messages on failure in `web/src/services/chat-controller.ts`
- [x] T019 [P] [US1] Build the conversation transcript and empty/loading/error states in `web/src/components/ChatTranscript.tsx`
- [x] T020 [P] [US1] Build the accessible message composer that rejects empty or whitespace-only input in `web/src/components/ChatComposer.tsx`
- [x] T021 [US1] Integrate the chat controller, transcript, and composer in `web/src/App.tsx`
- [x] T022 [P] [US1] Add unit tests for chat state transitions and whitespace/duplicate-send handling in `web/src/services/chat-state.test.ts`
- [x] T023 [P] [US1] Add component tests for empty, loading, success, and network-error states in `web/src/components/ChatTranscript.test.tsx`

**Checkpoint**: User Story 1 works independently as the MVP chat increment.

---

## Phase 4: User Story 2 - Inspecionar o raciocinio da resposta (Priority: P2)

**Goal**: Let users open an ordered, typed trace associated with an answer and safely handle unknown or empty trace events.

**Independent Test**: Configure a successful response containing typed trace events, open "Ver raciocinio", inspect event order and node labels, close it, and verify the option is absent for responses without a trace.

### Implementation for User Story 2

- [x] T024 [P] [US2] Implement typed trace event rendering for `thought`, `action`, `observation`, `plan`, `critique`, `answer`, `summarize`, `route`, and `fallback` in `web/src/components/TraceEvent.tsx`
- [x] T025 [P] [US2] Implement a safe generic fallback for unknown trace event shapes in `web/src/components/TraceEvent.tsx`
- [x] T026 [US2] Build the keyboard-dismissible trace viewer with focus return in `web/src/components/TraceViewer.tsx`
- [x] T027 [US2] Add the "Ver raciocinio" action to assistant messages only when a trace exists in `web/src/components/ChatTranscript.tsx`
- [x] T028 [P] [US2] Add tests for known event rendering, unknown-event fallback, empty trace, open, close, and focus behavior in `web/src/components/TraceViewer.test.tsx`

**Checkpoint**: User Stories 1 and 2 work independently and can be used together.

---

## Phase 5: User Story 3 - Aprovar ou negar uma resposta pendente (Priority: P3)

**Goal**: Render HTTP 202 as a one-time approval/denial card and visibly preserve the selected terminal state.

**Independent Test**: Return a 202 response, verify the approve/deny card, choose one action once, and verify the selected state remains while repeated actions are disabled.

### Implementation for User Story 3

- [x] T029 [P] [US3] Add the `PendingDecision` state model with only `pending`, `approved`, and `denied` transitions in `web/src/types/conversation.ts`
- [x] T030 [P] [US3] Implement a terminal, one-action decision reducer that ignores subsequent decisions in `web/src/services/decision-state.ts`
- [x] T031 [US3] Build the accessible approve/deny card in `web/src/components/PendingDecisionCard.tsx`
- [x] T032 [P] [US3] Add tests for 202 rendering, approve, deny, and repeated-action prevention in `web/src/components/PendingDecisionCard.test.tsx`
- [x] T033 [US3] Integrate pending decisions into the assistant transcript in `web/src/components/ChatTranscript.tsx`

**Checkpoint**: Chat, typed trace, and pending-decision flows work independently and compose without page reload.

---

## Phase 6: User Story 4 - Configurar a API (Priority: P3)

**Goal**: Provide a gear-accessible settings dialog that validates and persists the API origin while preserving the last valid value.

**Independent Test**: Open settings, save a valid URL, reject a malformed URL, and verify an unreachable URL does not replace the last valid configuration.

### Implementation for User Story 4

- [x] T034 [P] [US4] Implement API configuration persistence in browser local storage in `web/src/services/api-config.ts`
- [x] T035 [P] [US4] Implement local theme preference persistence and system theme detection in `web/src/services/theme.ts`
- [x] T036 [US4] Build the accessible gear/settings dialog with valid, invalid, and save feedback in `web/src/components/ApiSettings.tsx`
- [x] T037 [US4] Integrate settings with chat API construction and display the effective `/opspilot/` base in `web/src/App.tsx`
- [x] T038 [P] [US4] Add tests for valid save, malformed URL rejection, persistence, unreachable URL preservation, and theme preference in `web/src/services/api-config.test.ts`

**Checkpoint**: All four user stories are implemented and individually testable.

---

## Phase 7: Polish & Cross-Cutting Concerns

**Purpose**: Complete design-system, accessibility, build, and end-to-end validation across all stories.

- [x] T039 [P] Apply the hierarchy, spacing scale, dark mode tokens, empty/loading/error states, and responsive layout in `web/src/App.tsx` and `web/src/styles.css`
- [x] T040 [P] Add accessible focus styles, semantic controls, visible labels, reduced-motion support, and 44 px touch targets in `web/src/styles.css`
- [x] T041 [P] Add a frontend component-test configuration and smoke test entrypoint in `web/vite.config.ts` and `web/src/App.test.tsx`
- [x] T042 Run frontend build and typecheck with `cd web && npm run build && npm run typecheck`
- [x] T043 Run backend and frontend tests with `npm run test` and `cd web && npm run test`
- [x] T044 Validate keyboard navigation, narrow viewport, zoom, CORS, `/opspilot/chat`, 202 rendering, and settings using `specs/019-war-room-web/quickstart.md`
- [x] T045 [P] Update `specs/019-war-room-web/quickstart.md` with exact frontend scripts and final environment setup if implementation changes the planned commands

---

## Dependencies & Execution Order

### Phase Dependencies

- Phase 1 Setup: no dependencies and can start immediately
- Phase 2 Foundational: depends on Phase 1 and blocks every user story
- User Story 1: starts after Phase 2 and is the MVP
- User Stories 2 and 3: start after Phase 2; both integrate with the chat transcript but remain independently testable
- User Story 4: starts after Phase 2 and integrates with the API adapter
- Phase 7: depends on the desired user-story phases being complete

### User Story Dependencies

- US1: No dependency on US2, US3, or US4
- US2: Depends on US1's assistant transcript for integration, but can be independently tested with a mock successful response
- US3: Depends on US1's assistant transcript for integration, but can be independently tested with a mock 202 response
- US4: No dependency on US2 or US3; it depends on the foundational API adapter

### Within Each User Story

- Shared types before state and components
- State/API logic before UI integration
- Story tests before or alongside implementation
- Story checkpoint before moving to the next priority

---

## Parallel Opportunities

- T002-T006 can proceed in parallel after T001 establishes the web structure
- T008-T015 can proceed in parallel once T007 establishes CORS middleware
- T016, T019, T020, T022, and T023 can proceed in parallel inside US1 after its state contract is defined
- US2 and US3 can proceed in parallel after US1 provides the assistant transcript integration points
- T034-T035 and T038 can proceed in parallel inside US4
- Phase 7 layout, style, test configuration, and documentation tasks can proceed in parallel

## Parallel Example: User Story 1

```text
T016 Define conversation types
T019 Build chat transcript
T020 Build chat composer
T022 Test chat state transitions
T023 Test transcript states
```

## Parallel Example: User Story 2

```text
T024 Render typed trace events
T025 Render unknown trace fallback
T028 Test trace open, close, and focus
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete Phase 1 Setup
2. Complete Phase 2 Foundational
3. Complete Phase 3 US1
4. Stop and validate chat success, loading, whitespace, and network error behavior
5. Deploy or demo only if the MVP checkpoint passes

### Incremental Delivery

1. Setup plus foundational infrastructure
2. Add US1 chat MVP and validate independently
3. Add US2 trace viewer and validate independently
4. Add US3 approval/denial card and validate independently
5. Add US4 API settings and validate independently
6. Finish cross-cutting accessibility and build validation

### Parallel Team Strategy

1. One workstream completes Setup and Foundational
2. After the Foundational checkpoint:
   - Developer A implements US1
   - Developer B implements US2
   - Developer C implements US3
   - Developer D implements US4
3. Merge only through the shared transcript, state, and API contracts

---

## Notes

- [P] tasks touch different files or independent concerns and have no incomplete task dependency
- [Story] labels map implementation and test tasks to traceable specification stories
- Setup and Foundational tasks have no story labels
- Test tasks are included to satisfy the project constitution
- Commit after each task or coherent logical group
