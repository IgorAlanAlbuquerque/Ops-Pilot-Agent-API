# Contract: Team route and handoff trace

## Chat request

The existing chat endpoint accepts the team strategy through the existing optional strategy override:

```json
{
  "message": "Investigue os alertas de checkout e abra um incidente se houver evidência suficiente.",
  "strategy": "team"
}
```

The route may also be selected by the existing strategy router when no override is supplied. No endpoint or top-level response shape is added.

## Route event

Every `/chat` turn continues to emit exactly one `route` event. For team mode, its `route` value is `"team"` and its node is `"router"`.

## Handoff event

Every supervisor decision emits one event immediately after the structured decision, before a selected role runs or before the graph finishes:

```json
{
  "type": "handoff",
  "node": "team",
  "from": "supervisor",
  "to": "analista",
  "brief": "Identify firing checkout alerts and relevant incident evidence."
}
```

Contract rules:

- `type` is exactly `handoff`.
- `node` is exactly `team`.
- `from` is exactly `supervisor`.
- `to` is `analista`, `planejador`, `executor`, or `done`.
- `brief` is a non-empty string.
- `done` is a completion decision, not a role dispatch, and still produces a handoff event.
- Events remain in execution order in both the chat response and stored request trace.

The existing API response, request persistence, and frontend trace validators are extended to accept this event and the `team` route/node. Handoff payloads are strict and reject extra fields or a node other than `team`. Existing SQLite databases are migrated transactionally, preserving requests and trace order while expanding route/node CHECK constraints. Other trace event shapes remain unchanged.

## Capability contract

| Role | Tools |
|---|---|
| `analista` | Read-only: `list_alerts`, `list_incidents`, `consult_runbook`, `check_provider_status`; factual findings only |
| `planejador` | None |
| Executor | Incident-specific: `list_incidents`, `open_incident`, `resolve_incident`; each invocation uses the existing tool schema and `invokeOpsTool` path |

No role receives generic per-run tools. A team turn invokes at most eight roles; `done` does not count as a role. A ninth requested role is not run and results in an explicit limit outcome.
