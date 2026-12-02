# Implementation Plan: GitHub Pages Deploy

**Branch**: `020-github-pages-deploy` | **Date**: 2026-12-02 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/020-github-pages-deploy/spec.md`

## Summary

Deploy the existing Vite application from `web/` to GitHub Pages when changes are pushed to `main`, with an equivalent manual trigger. Build the site using Node.js 22, upload `web/dist` with `actions/upload-pages-artifact`, and publish it with `actions/deploy-pages`. Scope token permissions by job, serialize deployments, configure Vite's repository subpath for project Pages, and add root README guidance for setup and troubleshooting.

## Technical Context

**Language/Version**: GitHub Actions YAML; Node.js 22 LTS for the Vite build

**Primary Dependencies**: Existing `web/package.json` scripts and lockfile; documented action majors `actions/checkout@v7`, `actions/setup-node@v7`, `actions/upload-pages-artifact@v5`, and `actions/deploy-pages@v5`

**Storage**: GitHub Pages artifact for each workflow run; no application database or runtime storage

**Testing**: `npm ci`, `npm run build`, `npm run typecheck`, `npm test` from `web/`; verify project-site asset base in build output; validate actual publication through the Actions run and Pages URL

**Target Platform**: GitHub Actions runners and GitHub Pages project site

**Project Type**: Static web application deployment

**Performance Goals**: Publish only after a successful build; make the resulting URL available in the completed deployment run

**Constraints**: Deploy only the static build output from `web/`; use `/<repository>/` as the Vite base for a project site; use least-privilege token permissions; do not require application or personal secrets

**Scale/Scope**: One workflow, one Pages artifact, one GitHub Pages environment, and deployment documentation in the repository README

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Status | Application |
|---|---|---|
| I. Explicit layers and boundary validation | PASS | Deployment automation is isolated in a workflow; no application domain or HTTP boundary changes are introduced. |
| II. Explicit errors and effects at boundaries | PASS | Build and deployment failures fail their respective workflow jobs; no success-shaped fallback is allowed. |
| III. Tests and types are part of delivery | PASS | Validate the existing frontend build, test, and typecheck commands and inspect the generated project-site asset paths. |
| IV. Security by default | PASS | Scope `GITHUB_TOKEN` permissions to the build and deploy jobs; no secrets are introduced or embedded in the static build. |
| V. Spec Kit and controlled changes | PASS | This plan is based on the approved feature specification and confines changes to deployment configuration and its README guidance. |

No constitution gate failures or unresolved decisions remain.

## Project Structure

### Documentation

```text
specs/020-github-pages-deploy/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── spec.md
└── contracts/
    └── pages-workflow.md
```

### Source and Deployment Configuration

```text
.github/
└── workflows/
    └── deploy.yml

README.md

web/
├── vite.config.ts
├── package.json
├── package-lock.json
└── dist/                 # generated; uploaded as the Pages artifact
```

**Structure Decision**: Keep deployment automation in a dedicated GitHub Actions workflow at `.github/workflows/deploy.yml`. Reuse the web app's existing build command and lockfile; adapt `web/vite.config.ts` so local development uses `/` while Pages builds use the repository subpath. Document setup and operation in a root `README.md`, which does not currently exist.

## Phase 0: Research

See [research.md](./research.md). Official GitHub and Vite guidance confirms the Pages artifact/deploy sequence, job permissions and environment, project-site base path, and Vite build output.

## Phase 1: Design

See [data-model.md](./data-model.md), [contracts/pages-workflow.md](./contracts/pages-workflow.md), and [quickstart.md](./quickstart.md).

### Key Design Decisions

1. **Triggers**: Run on pushes to `main` and `workflow_dispatch`, so normal delivery is automatic and maintainers can republish manually.
2. **Build and artifact**: Run `npm ci` and `npm run build` from `web/`, then upload only `web/dist` using `actions/upload-pages-artifact`.
3. **Separate jobs**: Build and upload in a build job; deploy in a dependent deploy job so publication cannot start after a failed build.
4. **Permissions**: Set workflow defaults to no token permissions, grant `contents: read` only to checkout/build, and grant `pages: write` plus `id-token: write` only to deployment.
5. **Environment URL**: Deploy to `github-pages` and expose `steps.deployment.outputs.page_url` as the environment URL.
6. **Concurrency**: Use one `pages` concurrency group with `cancel-in-progress: true` so an older in-flight deployment does not overwrite the latest run.
7. **Vite base**: In GitHub Actions, derive `base` from the repository name in `GITHUB_REPOSITORY`; use `/` outside Actions. This supports the repository's project-site path without hard-coding the repository slug.
8. **README**: Explain enabling Pages with Actions, automatic/manual triggers, URL discovery, required permissions, and troubleshooting without requesting secrets.
9. **Validation**: Build locally with the repository slug supplied as a Pages build environment and inspect `web/dist/index.html` for repository-prefixed asset URLs; then validate the live workflow and site after Actions is enabled.

## Post-design Constitution Check

| Principle | Status | Evidence |
|---|---|---|
| I. Explicit layers and boundary validation | PASS | Changes are confined to deployment configuration, the Vite static asset base, and user-facing documentation. |
| II. Explicit errors and effects at boundaries | PASS | A failed `npm ci`, build, artifact upload, or deployment leaves the workflow unsuccessful and prevents dependent deployment. |
| III. Tests and types are part of delivery | PASS | The existing `web` typecheck, tests, production build, and emitted asset paths are explicit validation gates. |
| IV. Security by default | PASS | Build and deploy jobs have only their required token permissions; static deployment uses no app or personal secrets. |
| V. Spec Kit and controlled changes | PASS | The deliverables are limited to one workflow, the base-path adjustment, README guidance, and this feature's tests/validation. |

No constitution violations or additional architectural projects require justification.

## Complexity Tracking

No constitution violations or additional architectural projects require justification.
