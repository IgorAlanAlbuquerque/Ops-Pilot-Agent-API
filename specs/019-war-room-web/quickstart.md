# Quickstart: War Room Web

## Prerequisites

- Node.js 22
- Project dependencies installed
- A reachable OpsPilot API
- CORS configured for the Vite origin

## API

```powershell
$env:OPSPILOT_CORS_ORIGINS="http://localhost:5173"
npm run dev
```

Chat is available at `/opspilot/chat`; `/chat` remains supported for compatibility.

## Web

```powershell
cd web
npm install
npm run dev
```

Open `http://localhost:5173`, normally shown by Vite.

## Validation commands

```powershell
npm run typecheck
npm run test

Set-Location web
npm run typecheck
npm run test
npm run build
```

## Validation

1. Open settings through the gear and configure the API origin.
2. Confirm the effective base is displayed as `/opspilot/`.
3. Send a non-empty chat message and verify the transcript updates.
4. Open "Ver raciocinio" and verify typed event labels and node names.
5. Simulate 202 and verify approve/deny controls.
6. Choose once and verify that repeated decisions are disabled.
7. Configure an unreachable URL and verify that the previous valid setting remains.
8. Send whitespace and verify that no request is made.
9. Test keyboard navigation, visible focus, zoom, narrow viewport, and dark mode.
