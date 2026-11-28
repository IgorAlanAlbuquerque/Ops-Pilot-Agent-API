# Incident Tools Contract

**Feature**: [spec.md](../spec.md)  
**Design**: [data-model.md](../data-model.md)

All inputs and returned domain values are validated with Zod schemas. Tool calls use snake_case names and call domain services rather than accessing persistence directly.

## `list_alerts`

**Input**: `{ status?: "firing" | "resolved" | "all" }` (defaults to `"firing"`)  
**Output**: An array of matching alerts; `"all"` returns both statuses and an empty match returns an empty array.

## `open_incident`

**Input**:

```ts
{
  title: string;       // trimmed, non-empty
  service: string;     // identifier of an existing service
  severity: "low" | "medium" | "high" | "critical";
}
```

**Output**: The created incident in `open` state.

Only the listed severity values are accepted. Values such as `sev2` are rejected; the application does not infer a mapping.

## `resolve_incident`

**Input**: `{ id: string }`  
**Output**: The incident in `resolved` state. An unknown identifier is an explicit domain error; an already-resolved incident returns its current resolved value without another mutation.

## Failure behavior

Invalid schemas are rejected before invoking a service. Unknown services/incidents and persistence failures are surfaced explicitly. A rejected call must not partially mutate store state.
