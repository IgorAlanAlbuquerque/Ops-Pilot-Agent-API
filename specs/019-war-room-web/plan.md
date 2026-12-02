# Implementation Plan: War Room Web

**Branch**: `019-war-room-web` | **Date**: 2026-12-02 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/019-war-room-web/spec.md`

## Summary

Create a Vite, React, and TypeScript War Room under `web/`. It provides chat for `POST /chat`, a typed reasoning-trace viewer, an approval/denial card for HTTP 202 responses, API URL configuration, dark mode, responsive design, and accessibility. The API base is normalized as `<configured-origin>/opspilot/`, and chat calls use `<base>chat`.

## Technical Context

**Language/Version**: TypeScript 5/6 with strict mode; React 18 or 19 compatible; Node.js 22 LTS

**Primary Dependencies**: Vite, React, React DOM, Zod, existing project dependencies

**Storage**: Browser local storage for API URL and theme preference; no operational database changes

**Testing**: Node test runner for shared API/view-model logic where practical; browser/manual keyboard and responsive checks; `npm run typecheck` and `npm run test`

**Target Platform**: Modern desktop and mobile browsers served by Vite

**Project Type**: Web application and existing Express API

**Performance Goals**: Display pending chat feedback while the existing API deadline runs; open traces and decision cards without page reload

**Constraints**: Reuse the existing typed `/chat` response schema; render unknown trace events safely; preserve input and prior conversation on network errors; never store secrets or log traces

**Scale/Scope**: Single war-room screen, transcript, settings dialog, trace drawer/modal, and pending-decision card

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Status | Application |
|---|---|---|
| I. Explicit layers and boundary validation | PASS | Separate browser API, state/view-model, and components; validate API URLs and external responses. |
| II. Explicit errors and effects at boundaries | PASS | Keep network, local storage, CORS, and API failures in adapters/controllers. |
| III. Tests and types are part of delivery | PASS | Add focused frontend tests where tooling supports it; keep project tests and typecheck green. |
| IV. Security by default | PASS | Store no secrets or chat content; keep CORS allowlisted; render API text safely. |
| V. Spec Kit and controlled changes | PASS | Follow the approved specification and isolated feature structure. |

No constitution gate failures or unresolved architecture decisions remain.

## Project Structure

### Documentation

```text
specs/019-war-room-web/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── spec.md
├── contracts/
│   └── chat-api.md
└── checklists/
    └── requirements.md
```

### Source Code

```text
web/
├── src/
│   ├── components/
│   ├── services/
│   ├── types/
│   ├── App.tsx
│   └── main.tsx
├── public/
├── package.json
├── tsconfig.json
├── vite.config.ts
└── index.html

src/
├── http/
│   └── server.ts
└── index.ts
```

**Structure Decision**: Add an independent Vite application under `web/` and extend the existing Express server for `/opspilot/` routing and controlled CORS. API parsing and browser configuration live in `web/src/services/`, reusable UI in `web/src/components/`, and contracts in `web/src/types/`.

## Phase 0: Research

See [research.md](./research.md). There is no existing frontend or CORS package. The plan uses native Express middleware and a separate Vite origin.

## Phase 1: Design

See [data-model.md](./data-model.md), [contracts/chat-api.md](./contracts/chat-api.md), and [quickstart.md](./quickstart.md).

Key decisions:

1. Normalize the configured API origin and compose `/opspilot/chat`.
2. Parse 200 and 202 responses with Zod and reject malformed chat payloads at the browser boundary.
3. Render trace events through a typed union and a safe generic fallback.
4. Persist only the API URL and theme preference in local storage.
5. Add CORS allowlisting through `OPSPILOT_CORS_ORIGINS`; do not use a wildcard by default.
6. Mount `/opspilot/chat` while preserving `/chat` compatibility.
7. Render a pending 202 card with one terminal approve or deny state.

## Post-design Constitution Check

| Principle | Status | Evidence |
|---|---|---|
| I. Explicit layers and boundary validation | PASS | Browser API, view state, components, and server CORS remain separable; Zod validates boundaries. |
| II. Explicit errors and effects at boundaries | PASS | Network/CORS/local-storage/API effects stay in adapters; UI state stays deterministic. |
| III. Tests and types are part of delivery | PASS | Validation and 202/chat behavior receive focused tests; project checks remain required. |
| IV. Security by default | PASS | No secrets or conversation persistence; API text is rendered safely; CORS is restricted. |
| V. Spec Kit and controlled changes | PASS | Planning is confined to the active feature and generated artifacts. |

## Complexity Tracking

No constitution violations or additional architectural projects require justification.
