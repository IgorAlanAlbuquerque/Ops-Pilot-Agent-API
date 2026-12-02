# Quickstart: Validate Team Incident Orchestration

## Prerequisites

- Node.js 22.
- Root and `web/` dependencies installed from their existing lockfiles.
- No OpenRouter credentials or live operational service is required for the deterministic tests.

## Validation

From the repository root, run:

```powershell
npm run test
npm run typecheck
npm run test --prefix web
npm run build --prefix web
```

Expected results:

- The team strategy tests pass using fake models and an in-memory operational store.
- `analista` cannot propose solutions, assert unobserved facts, or execute incident mutations; `planejador` invokes no tools; executor operations are restricted to the incident tool allowlist and validated through the existing tool path.
- Repeated supervisor dispatches never execute a ninth role and return an explicit limit outcome.
- Invalid structured supervisor output or a role/tool failure rejects the team run.
- A `done` decision returns its brief as the answer, emits a handoff event to `done`, and dispatches no additional role.
- Route, node, handoff, request-persistence, and frontend trace schemas accept the new values; handoffs render in “Ver raciocínio”.
- TypeScript checks and the web production build complete successfully.

For the API/trace shape and allowed role capabilities, see [contracts/chat-team-trace.md](./contracts/chat-team-trace.md). For blackboard fields and transitions, see [data-model.md](./data-model.md).
