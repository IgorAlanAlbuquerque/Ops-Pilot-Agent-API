# Quickstart: GitHub Pages Deploy

## Prerequisites

- Node.js 22
- Dependencies available for `web/`
- Repository Pages enabled with **Settings → Pages → Build and deployment → Source: GitHub Actions**
- Permission to run GitHub Actions and view the `github-pages` environment

## Validate the static build locally

Run from the repository root:

```powershell
Set-Location web
npm ci
npm run typecheck
npm test
$env:GITHUB_ACTIONS="true"
$env:GITHUB_REPOSITORY="IgorAlanAlbuquerque/Ops-Pilot-Agent-API"
npm run build
Select-String -Path .\dist\index.html -Pattern "/Ops-Pilot-Agent-API/assets/"
Remove-Item Env:GITHUB_ACTIONS
Remove-Item Env:GITHUB_REPOSITORY
```

Expected result: the build and tests pass, and `dist/index.html` references its assets under `/Ops-Pilot-Agent-API/`.

To preview the production build locally, run:

```powershell
npm run preview
```

## Validate GitHub Actions deployment

1. Merge or push a change to `main`, or start the workflow manually from the Actions tab.
2. Confirm the build job succeeds and uploads the Pages artifact from `web/dist`.
3. Confirm the deploy job succeeds in the `github-pages` environment.
4. Open the environment URL or the `page_url` shown on the deployment run.
5. Verify the app loads and the browser console has no missing asset requests.

## Failure checks

- **Pages deployment not configured**: select **GitHub Actions** as the Pages source in repository settings.
- **Artifact missing**: verify the build job completed and the uploaded directory is `web/dist`.
- **Permission denied**: check that build has `contents: read` and deploy has `pages: write` and `id-token: write`.
- **Blank page or missing assets**: check that the production Vite base matches the repository project-site path.
- **No URL shown**: verify the deploy job uses the `github-pages` environment and exports the deployment action's `page_url`.
