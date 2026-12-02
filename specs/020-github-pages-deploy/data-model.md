# Phase 1 Data Model: GitHub Pages Deploy

## PublishingRun

- `trigger`: push to `main` or manual dispatch
- `ref`: commit or branch ref used for the build
- `status`: queued, building, artifact-uploaded, deploying, published, failed, or cancelled
- `siteUrl`: Pages URL available after successful deployment
- State transitions:
  - `queued -> building`
  - `building -> artifact-uploaded -> deploying -> published`
  - Any active state may transition to `failed` or `cancelled`

## PagesArtifact

- `sourceDirectory`: `web/dist`
- `artifactName`: Pages deployment artifact
- `contents`: production static files only
- Lifecycle: created only after the web production build succeeds; consumed by the deploy job

## PagesEnvironment

- `name`: `github-pages`
- `siteUrl`: deployment URL provided by the Pages deploy action
- `permissions`: Pages deployment write permission and OIDC token permission

## RepositorySitePath

- `repositoryName`: repository slug extracted from the workflow context
- `basePath`: `/<repositoryName>/`
- Validation: generated static asset references start with the Pages project-site base path in Actions builds; local development keeps `/`.

## Validation Rules

- A deploy job runs only when its required build job succeeds.
- The artifact contains the static output directory, not source files or dependencies.
- A failed build never transitions to `artifact-uploaded` or `published`.
- Only the configured workflow token permissions are available to each job.
- Concurrent runs share one Pages concurrency group.
