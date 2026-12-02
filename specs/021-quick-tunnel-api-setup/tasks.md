---

description: "Implementation tasks for Quick Tunnel API setup"

---

# Tasks: Quick Tunnel API Setup

**Input**: Design documents from `specs/021-quick-tunnel-api-setup/`

**Prerequisites**: `plan.md`, `spec.md`; supporting design in `research.md`, `data-model.md`, `contracts/`, and `quickstart.md`

**Tests**: Add focused component tests for successful clipboard paste and clipboard/validation failures; run the existing frontend typecheck, test, and build scripts.

**Organization**: Tasks are grouped by the two user stories in `spec.md`: connecting the frontend to a local API (US1) and documenting the local tunnel setup safely (US2).

## Phase 1: Setup

**Purpose**: The frontend and Cloudflare setup documentation locations already exist; no project initialization is needed.

No setup tasks.

---

## Phase 2: Foundational

**Purpose**: The existing API URL normalization and persistence are shared by both stories and require no blocking infrastructure changes.

No foundational tasks.

---

## Phase 3: User Story 1 - Connect the web app to a local API (Priority: P1) - MVP

**Goal**: Let a maintainer paste and save a copied Quick Tunnel URL while retaining manual editing and clear failure feedback.

**Independent Test**: The API settings component tests verify that a valid copied URL is normalized to `/opspilot/`, clipboard failures are visible, and the URL input remains usable.

### Tests for User Story 1

- [X] T001 [P] [US1] Add `ApiSettings` component tests for successful clipboard paste, empty/invalid contents, denied or unavailable clipboard, and preserved manual input in `web/src/components/ApiSettings.test.tsx`

### Implementation for User Story 1

- [X] T002 [US1] Add a user-initiated clipboard paste button to `web/src/components/ApiSettings.tsx`, normalize clipboard contents with `web/src/services/api-config.ts`, and keep errors visible without disabling manual editing

**Checkpoint**: A maintainer can paste a valid tunnel URL, review the normalized base, and save it; clipboard failure does not block manual configuration.

---

## Phase 4: User Story 2 - Set up a temporary local tunnel safely (Priority: P2)

**Goal**: Document Windows installation, local API and CORS setup, Quick Tunnel operation, frontend configuration, and the development/testing-only security boundary.

**Independent Test**: Follow the README steps to install `cloudflared`, start the API and tunnel, configure the frontend origin, and connect from the hosted UI; the security warning explicitly identifies public unauthenticated exposure.

### Implementation for User Story 2

- [X] T003 [P] [US2] Add Windows `cloudflared` installation and Quick Tunnel instructions, `OPSPILOT_CORS_ORIGINS` setup, URL paste steps, temporary URL behavior, and public-exposure warning to `README.md`

**Checkpoint**: Maintainers can follow one documented development/testing workflow without mistaking CORS for API authentication or using the tunnel for production.

---

## Phase 5: Polish and Cross-Cutting Validation

**Purpose**: Validate the finished settings flow and the documented steps.

- [X] T004 Run frontend typecheck, tests, and build; review the setup scenario in `specs/021-quick-tunnel-api-setup/quickstart.md`
- [ ] T005 Verify a live API request through a Quick Tunnel using the setup in `specs/021-quick-tunnel-api-setup/quickstart.md` after `cloudflared` is installed and the local API is configured

---

## Dependencies and Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: No initialization required.
- **Foundational (Phase 2)**: No shared prerequisites; existing API URL normalization is reused.
- **User Story 1 (Phase 3)**: T002 follows T001.
- **User Story 2 (Phase 4)**: Independent of US1 implementation; its README work can proceed in parallel.
- **Polish (Phase 5)**: T004 follows T001-T003. T005 follows T004 and requires a local API configuration plus an installed `cloudflared`.

### User Story Dependencies

- **US1 (P1)**: No dependencies on other stories.
- **US2 (P2)**: No dependencies on US1; the existing editable URL field supports the documented flow.

### Parallel Opportunities

- T001 (component tests) and T003 (README setup documentation) use separate files and can proceed in parallel.

## Parallel Example: User Story 1 and User Story 2

```text
Task T001: Add clipboard settings tests in web/src/components/ApiSettings.test.tsx
Task T003: Document Quick Tunnel setup in README.md
```

T002 implements the UI after T001; T004 validates the integrated feature after both stories.

## Implementation Strategy

### MVP First (User Story 1)

1. Complete T001-T002.
2. Verify clipboard paste, error handling, manual entry, frontend typecheck, tests, and build.
3. Deliver the UI increment independently of the local tunnel documentation.

### Incremental Delivery

1. Deliver US1 so the interface can consume a copied tunnel URL.
2. Deliver US2 with local installation and safe usage steps.
3. Run T004 and verify the feature against the quickstart.

## Notes

- Every task uses the checkbox format, sequential ID, user-story label where applicable, and an exact file path.
- Clipboard reading is user initiated and must remain a progressive enhancement; manual API URL editing is preserved.
- T005 remains pending because `cloudflared` is not installed in the current environment; do not expose production data during its verification.
- No dependencies or tooling need to be added.
