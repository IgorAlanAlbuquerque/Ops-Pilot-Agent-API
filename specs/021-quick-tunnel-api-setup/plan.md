# Implementation Plan: Quick Tunnel API Setup

**Branch**: `021-quick-tunnel-api-setup` | **Date**: 2026-12-02 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/021-quick-tunnel-api-setup/spec.md`

## Summary

Allow a maintainer to paste a copied Cloudflare Quick Tunnel URL into the existing API settings dialog using the browser Clipboard API. Normalize it through the existing API URL helper, preserve manual editing on any clipboard failure, and document a Windows local setup flow with explicit development/testing-only security guidance.

## Technical Context

**Language/Version**: TypeScript ESM, React, Node.js 22 LTS

**Primary Dependencies**: Existing React, Zod, Vite, Vitest, and Testing Library dependencies; browser Clipboard API; no new dependencies

**Storage**: Existing `localStorage` API base setting; no new persisted data

**Testing**: Focused Vitest component tests, `npm run typecheck`, `npm test`, and `npm run build` in `web/`

**Target Platform**: Current desktop browsers on the HTTPS GitHub Pages site and local Windows development machines

**Project Type**: React web application plus repository setup documentation

**Performance Goals**: Clipboard paste feedback appears as soon as the read completes; no background polling or tunnel discovery

**Constraints**: Clipboard access only after a user action; retain manual URL input; temporary tunnel URL is unstable and publicly exposes the unauthenticated API; no Cloudflare credentials or tunnel process are managed by the frontend

**Scale/Scope**: One API settings dialog, one focused test file, and one README setup section

## Constitution Check

| Principle | Status | Application |
|---|---|---|
| I. Explicit layers and boundary validation | PASS | Validate clipboard URLs with the existing API URL normalizer at the UI boundary; do not add a parallel URL contract. |
| II. Explicit errors and effects at boundaries | PASS | Clipboard access is a user-triggered browser effect; errors are visible and manual entry remains available. |
| III. Tests and types are part of delivery | PASS | Add focused UI tests and run the existing frontend typecheck, test, and build commands. |
| IV. Security by default | PASS | Do not store clipboard contents except the API base explicitly saved by the user; document public exposure and restrict the tunnel flow to development/testing. |
| V. Specifications and controlled changes | PASS | The implementation is limited to the API settings dialog, its tests, README instructions, and feature artifacts. |

No gate failures or unresolved clarifications remain.

## Project Structure

### Documentation

```text
specs/021-quick-tunnel-api-setup/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   └── api-settings.md
└── tasks.md
```

### Source Code

```text
README.md
web/src/
├── components/
│   ├── ApiSettings.tsx
│   └── ApiSettings.test.tsx
└── services/
    └── api-config.ts
```

**Structure Decision**: Extend the existing settings component and reuse `normalizeApiBase`/`saveApiBase` from the web service layer. Keep the Cloudflare executable and tunnel lifecycle outside the application; document their local operation in the root README.

## Phase 0: Research

See [research.md](./research.md). Cloudflare documents Quick Tunnels as temporary development/testing URLs, and the browser Clipboard API requires a secure context and can reject reads. Existing API settings already normalize and persist the configured URL, so the new action can reuse that behavior.

## Phase 1: Design

See [data-model.md](./data-model.md), [contracts/api-settings.md](./contracts/api-settings.md), and [quickstart.md](./quickstart.md).

### Key Design Decisions

1. **Clipboard read**: Call `navigator.clipboard.readText()` only from an explicit button click. No clipboard access occurs on render or mount.
2. **Existing normalization**: Pass clipboard text through `normalizeApiBase` and place the normalized value in the input; saving continues through the existing `saveApiBase` flow.
3. **Errors and fallback**: Surface a useful error when clipboard access is missing, denied, empty, or invalid. Do not clear the field or disable manual URL editing.
4. **No tunnel discovery**: The application neither launches `cloudflared` nor polls a local helper. Quick Tunnel URLs are copied from the terminal and may change after restart.
5. **Security**: README instructions must warn that the URL makes the local API publicly reachable and that CORS is not authentication. The workflow is explicitly for development/testing until the API has application authentication.
6. **Windows setup**: Link to Cloudflare's official Windows MSI download and use the documented `cloudflared tunnel --url http://localhost:3000` command. Configure `OPSPILOT_CORS_ORIGINS` with the frontend origin, without the project-site path.

### Post-Design Constitution Check

| Principle | Status | Evidence |
|---|---|---|
| I. Explicit layers and boundary validation | PASS | Clipboard input uses existing URL validation and normalization. |
| II. Explicit errors and effects at boundaries | PASS | Clipboard read is event-triggered and its errors are presented to the user. |
| III. Tests and types are part of delivery | PASS | Component scenarios cover successful paste and error/manual fallback; existing frontend checks validate integration. |
| IV. Security by default | PASS | No tunnel credentials are introduced; docs explicitly limit public tunnel use to non-production testing. |
| V. Specifications and controlled changes | PASS | Code and documentation changes match the approved feature scope. |

No violations or additional architectural projects require justification.

## Complexity Tracking

No constitution violations or additional architectural projects require justification.
