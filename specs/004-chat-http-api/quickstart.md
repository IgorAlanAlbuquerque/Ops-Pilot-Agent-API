# Quickstart: Chat HTTP API

## Prerequisites

- Node.js 22 LTS and the dependencies already declared by the project.
- No OpenRouter credentials or database are needed for the deterministic HTTP integration tests.

## Validate the feature

Run the integration suite and type check:

```powershell
node --import tsx --test "src/**/*.test.ts"
npm run typecheck
```

The HTTP integration tests should start an ephemeral local listener, inject fake strategies, and make no external network or database calls. They should verify:

1. A valid request defaults to `react` and returns exactly `answer`, `trace`, and `metrics`.
2. A named strategy receives the message; Reflection is used only when requested.
3. Invalid JSON and invalid fields return 400 with `issues`; an unknown strategy returns 422 without invocation.
4. An ordinary strategy failure or invalid strategy result returns a non-success JSON error rather than a success-shaped response.
5. A fake strategy that remains pending past the injected short deadline returns 504 and cannot cause a second response when it later settles.

See [chat-http.md](./contracts/chat-http.md) for request and response examples and [data-model.md](./data-model.md) for validation rules.

## Run the service manually

Configure the existing MySQL connection settings and `OPENROUTER_API_KEY` / `OPENROUTER_MODEL` in the process environment, then run:

```powershell
npm run dev
```

The service should listen on its configured HTTP port and accept `POST /chat`. Do not put credentials in the request body or commit them to the repository.
