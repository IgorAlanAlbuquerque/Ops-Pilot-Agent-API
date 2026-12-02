# Phase 0 Research: GitHub Pages Deploy

## Decision: Use the official GitHub Pages workflow actions

**Decision**: Use `actions/upload-pages-artifact@v5` and `actions/deploy-pages@v5`, alongside `actions/checkout@v7` and `actions/setup-node@v7`.

**Rationale**: GitHub's custom workflow guidance recommends uploading the static build as the Pages artifact and deploying that artifact to the Pages environment. The upload action packages the static directory in the expected artifact format. The repository name is already available through `GITHUB_REPOSITORY`, so a separate Pages metadata action is not needed to derive Vite's base path.

**Alternatives considered**:
- Publishing a branch directly: rejected because the application requires a Vite production build and the request explicitly asks for artifact upload and deploy actions.
- Hand-building and uploading a generic artifact: rejected because the official Pages upload action validates and packages the artifact for Pages.

**Sources**:
- [GitHub Docs: Using custom workflows with GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)
- [actions/upload-pages-artifact](https://github.com/actions/upload-pages-artifact)
- [actions/deploy-pages](https://github.com/actions/deploy-pages)

## Decision: Separate build and deploy jobs with scoped token permissions

**Decision**: Build and upload in one job with `contents: read`; deploy in a dependent job with `pages: write` and `id-token: write`. Set workflow-level permissions to `{}`.

**Rationale**: The deploy action requires Pages write and OIDC token permissions, and GitHub recommends the deploy job depend on the artifact-producing job. Scoping permissions to each job avoids granting publishing permissions to the build job or repository-content permissions to the deploy job.

**Alternatives considered**:
- Grant all three permissions workflow-wide: rejected because the least-privilege job-scoped alternative is available.
- Use a personal access token or app secret: rejected because the built-in `GITHUB_TOKEN` and OIDC permissions are sufficient.

**Sources**:
- [GitHub Docs: Using custom workflows with GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)
- [actions/deploy-pages](https://github.com/actions/deploy-pages)

## Decision: Build and upload only `web/dist`

**Decision**: Run the existing web project build with Node.js 22 and pass `web/dist` as the Pages artifact path.

**Rationale**: The project already has a locked Vite setup and a production `build` command. Vite's default output directory is `dist`; publishing only that directory avoids including source, dependencies, or repository files.

**Alternatives considered**:
- Install from the repository root: rejected because the frontend has its own `web/package-lock.json` and package scripts.
- Upload the entire `web/` directory: rejected because it includes source and development configuration and is not the static-site output.

**Sources**:
- [Vite Guide: Deploying a Static Site](https://vite.dev/guide/static-deploy.html)

## Decision: Derive the project-site base path from the Actions repository context

**Decision**: Use `/<repository-name>/` as Vite's `base` only in GitHub Actions; retain `/` for local development.

**Rationale**: GitHub Pages project sites are hosted under `/<REPO>/`, and Vite requires that base path to generate working asset URLs. Deriving it from `GITHUB_REPOSITORY` avoids hard-coding the current repository name.

**Alternatives considered**:
- Keep Vite's default `/`: rejected because static assets would resolve from the Pages domain root instead of the project path.
- Hard-code `/Ops-Pilot-Agent-API/`: rejected because deriving the slug keeps the workflow reusable if the repository is renamed.

**Source**:
- [Vite Guide: GitHub Pages](https://vite.dev/guide/static-deploy.html#github-pages)

## Decision: Protect the latest deployment with workflow concurrency

**Decision**: Use a shared Pages concurrency group and cancel an in-progress older run when a newer eligible run starts.

**Rationale**: GitHub's Vite Pages example uses a single Pages concurrency group with cancellation enabled. This prevents competing workflow runs from finishing out of order and leaving an older site deployed after a newer run.

**Alternatives considered**:
- Allow concurrent deployments: rejected because completion order could leave stale content live.
- Queue every deployment without cancellation: rejected because intermediate commits may be deployed unnecessarily when a newer version is ready.

**Source**:
- [Vite Guide: GitHub Pages](https://vite.dev/guide/static-deploy.html#github-pages)

## Decision: Document first-time Pages setup and URL discovery in the root README

**Decision**: Add a root `README.md` section describing the repository Pages source setting, workflow triggers, environment URL, permissions, and common failure checks.

**Rationale**: No repository README currently exists, and the feature explicitly requires deployment documentation. GitHub requires Pages to be enabled with the Actions publishing source for a custom workflow.

**Alternatives considered**:
- Put instructions only in workflow comments: rejected because maintainers need setup and troubleshooting guidance outside the YAML.
- Add a separate deployment guide without a README entry point: rejected because the specification explicitly asks for README instructions.

**Source**:
- [GitHub Docs: Using custom workflows with GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)
