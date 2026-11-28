# Contract: SQLite Store and Tools

## `SqliteOpsStore`

The store implements `OpsStore`:

- `listServices()`
- `listAlerts(status?)`
- `listIncidents(status?)`
- `openIncident(input)`
- `resolveIncident(id, summary?)`
- `seed(data)`
- `close()`

The constructor receives an optional path. It uses `OPSPILOT_DB` or `data/opspilot.db` outside tests.
Passing `:memory:` creates an isolated database. Constructor DDL uses `CREATE TABLE IF NOT EXISTS` and
foreign key enforcement.

## `list_incidents`

Input:

```json
{
  "status": "open"
}
```

- `status` is optional and defaults to `open`.
- Accepted values: `open`, `resolved`, `all`.
- It does not mutate state.

## `consult_runbook`

Input:

```json
{
  "service": "checkout"
}
```

- `service` is required and accepts a service name or identifier.
- It does not mutate state.
- Unknown service/runbook returns an explicit structured not-found result.

## Existing tools

- `list_alerts(status = firing)`: read-only.
- `open_incident(title, service, severity)`: mutates state by creating one open incident.
- `resolve_incident(id, summary?)`: mutates state by resolving an open incident.

## Tool descriptions

Each tool and Zod field description must communicate:

1. Purpose.
2. When to use it.
3. Field meanings.
4. Accepted enums and defaults.
5. Returned result.
6. Whether it mutates state or is read-only.
