---

description: "Implementation tasks for the GitHub Pages deployment feature"

---

# Tasks: GitHub Pages Deploy

**Input**: Design documents from `/specs/020-github-pages-deploy/`

**Prerequisites**: `plan.md`, `spec.md`; supporting design in `research.md`, `data-model.md`, `contracts/`, and `quickstart.md`

**Tests**: Add focused tests for the Vite base-path logic and run the existing frontend test, typecheck, and build scripts.

**Organization**: Tasks are grouped by the two user stories in `spec.md`: publishing the application (US1) and documenting publication setup (US2).

## Phase 1: Setup

**Purpose**: The Vite application and its lockfile already exist under `web/`; no project initialization is needed.

No setup tasks.

---

## Phase 2: Foundational

**Purpose**: No shared blocking infrastructure is required. Both user stories can start independently.

No foundational tasks.

---

## Phase 3: User Story 1 - Publish the web application (Priority: P1) - MVP

**Goal**: Build the Vite app for its GitHub Pages project path and publish only its successful static build, automatically or manually.

**Independent Test**: The Pages base-path tests pass for local and Actions builds; frontend typecheck, tests, and production build pass; `web/dist/index.html` references assets under `/<repository>/`; and the workflow definition has the required triggers, permissions, artifact, deploy dependency, environment URL, and concurrency behavior.

### Tests for User Story 1

- [X] T001 [P] [US1] Add focused tests for local `/` and Actions `/<repository>/` base paths in `web/src/config/pages-base.test.ts`

### Implementation for User Story 1

- [X] T002 [US1] Implement the tested Pages base-path helper in `web/src/config/pages-base.ts` and use it from `web/vite.config.ts`
- [X] T003 [P] [US1] Create `.github/workflows/deploy.yml` with push-to-`main` and `workflow_dispatch` triggers, Node.js 22 build from `web/`, `actions/upload-pages-artifact@v5` for `web/dist`, and a dependent `actions/deploy-pages@v5` job; set workflow permissions to `{}`, build permission to `contents: read`, deploy permissions to `pages: write` and `id-token: write`, the `github-pages` environment URL from `page_url`, and a shared `pages` concurrency group with stale-run cancellation
- [X] T004 [US1] Run `npm run typecheck`, `npm test`, and `npm run build` in `web/` with `GITHUB_ACTIONS=true` and `GITHUB_REPOSITORY=IgorAlanAlbuquerque/Ops-Pilot-Agent-API`; verify `web/dist/index.html` asset paths and review `.github/workflows/deploy.yml` against the US1 acceptance scenarios

**Checkpoint**: The production build targets the project Pages path, and the workflow cannot deploy unless the build and artifact upload succeed.

---

## Phase 4: User Story 2 - Configure and understand publication (Priority: P2)

**Goal**: Enable maintainers to configure Pages, trigger publication, find the live URL, and diagnose common failures using the root README.

**Independent Test**: A maintainer can follow `README.md` to identify the Pages source setting, automatic and manual triggers, required permissions, deployment URL location, and checks for build, artifact, and Pages failures; the instructions require no unnecessary secrets.

### Implementation for User Story 2

- [X] T005 [P] [US2] Create the root `README.md` with Pages setup, workflow triggers, required permissions, published URL discovery, and troubleshooting guidance without unnecessary secrets
- [X] T006 [US2] Review `README.md` against US2 acceptance scenarios, including how to verify workflow status and locate the `github-pages` environment URL

**Checkpoint**: A maintainer unfamiliar with the workflow can operate it from the README without needing additional deployment credentials.

---

## Phase 5: Polish and Cross-Cutting Validation

**Purpose**: Verify the end-to-end publication once repository Pages settings are enabled.

- [ ] T007 Run the first automatic or manual deployment and confirm the Pages URL serves the app and assets under the repository path; record the verification steps in `specs/020-github-pages-deploy/quickstart.md`

> Pending external validation: T007 requires the workflow to be pushed to GitHub and Pages enabled with GitHub Actions as its source.

---

## Dependencies and Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: No initialization required; the existing `web/` project is used.
- **Foundational (Phase 2)**: No shared prerequisites; user stories are independent.
- **User Story 1 (Phase 3)**: Can start immediately. T002 follows T001; T003 can run in parallel with T001 and T002; T004 follows T001, T002, and T003.
- **User Story 2 (Phase 4)**: Can start immediately and in parallel with US1. T006 follows T005.
- **Polish (Phase 5)**: T007 follows both stories and requires Pages to be enabled in repository settings.

### User Story Dependencies

- **US1 (P1)**: No dependencies on other stories.
- **US2 (P2)**: No dependencies on other stories.

### Parallel Opportunities

- T001 (base-path tests), T003 (workflow), and T005 (README) use separate files and can start in parallel.
- US1 and US2 can be implemented independently after setup.

---

## Parallel Example: User Story 1

```text
Task T001: Add Pages base-path tests in web/src/config/pages-base.test.ts
Task T003: Create .github/workflows/deploy.yml
```

T002 implements the helper after T001; T004 validates the completed US1 files.

## Implementation Strategy

### MVP First (User Story 1)

1. Complete T001-T004.
2. Verify the base-path tests, frontend typecheck, tests, production build, and workflow configuration.
3. Enable Pages with GitHub Actions and complete T007 to verify the published app.

### Incremental Delivery

1. Deliver US1 to make the app automatically and manually publishable.
2. Deliver US2 so maintainers can enable, operate, and troubleshoot publication.
3. Complete T007 after the repository's Pages settings are enabled.

## Notes

- All tasks use the required checkbox, sequential ID, optional parallel marker, story label where applicable, and an exact file path.
- New base-path logic is covered by focused frontend tests; validation uses the existing scripts in `web/package.json`.
- No test tooling or dependencies need to be added.
