# GitHub Pages Workflow Contract

## Triggers

- Pushes to `main`
- Manual run from the GitHub Actions tab (`workflow_dispatch`)

## Build job

- Checks out the repository.
- Uses Node.js 22 and the existing `web/package-lock.json`.
- Runs the production build in `web/`.
- Uploads only `web/dist` with `actions/upload-pages-artifact`.
- Permissions: `contents: read`.

## Deploy job

- Depends on successful completion of the build job and its Pages artifact.
- Uses `actions/deploy-pages`.
- Deploys to the environment named `github-pages`.
- Publishes the action's `page_url` output as the environment URL.
- Permissions: `pages: write` and `id-token: write`.

## Workflow-level behavior

- Workflow default token permissions are empty; each job declares only its needs.
- One concurrency group coordinates Pages deployments and cancels stale in-progress runs.
- A failed build or upload prevents the deploy job from running.
- A failed deployment leaves the workflow run failed.

## Vite project-site base

- Actions production builds use `/<repository-name>/`.
- Local development and local preview use `/`.
- The generated `web/dist/index.html` must refer to the JavaScript and CSS assets using the project-site base.

## Maintainer setup

Before the first run, enable GitHub Pages in repository settings and select GitHub Actions as the publishing source. No additional application secrets are required.
