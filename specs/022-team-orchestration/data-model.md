# Data Model: Team Incident Orchestration

All entities below are in-memory for a single team strategy invocation unless stated otherwise. The existing chat service remains responsible for conversation/request persistence.

## Team Blackboard

| Field | Type | Constraints and purpose |
|---|---|---|
| `request` | string | Non-empty operator request. Immutable during the turn. |
| `observations` | array of findings | Analyst contributions only; no plan or mutation instructions are stored as analyst output. |
| `plan` | array of steps | Planner contributions; planner has no tools. |
| `operationOutcomes` | array of outcomes | Results of executor operations actually invoked through the existing operational tool path. |
| `currentBrief` | string | Non-empty supervisor brief for the next role, or final synthesis when `next` is `done`. |
| `next` | `analista \| planejador \| executor \| done` | Closed supervisor decision enum. |
| `dispatchCount` | integer | Starts at 0; increments immediately before a role runs; cannot exceed 8. |
| `trace` | array of reasoning events | Ordered role, operation, and handoff events; each handoff identifies its source, destination, and brief. |
| `llmCalls` | non-negative integer | Sum of model attempts reported by the structured-output helper for supervisor and role calls. |
| `answer` | string | Final user-facing answer, set from the supervisor brief on `done` or to an explicit limit outcome. |

### State transitions

```text
start
  -> supervisor
       -> analista | planejador | executor (only if dispatchCount < 8)
       -> done                              (answer = final brief)
       -> limit outcome                     (if dispatchCount == 8 and next is a role)
role
  -> update only its permitted blackboard fields
  -> supervisor
```

An invalid supervisor decision, failed role call, or failed tool validation rejects the strategy run. No automatic successful substitute is produced.

## Team Role

| Role | Permitted contribution | Tool capability |
|---|---|---|
| `analista` | Factual, read-only observations/findings; no solution proposal; no assertion beyond observed facts | `list_alerts`, `list_incidents`, `consult_runbook`, `check_provider_status` |
| `planejador` | Ordered plan steps | No tools |
| `executor` | One incident operation and its result per dispatch | `list_incidents`, `open_incident`, `resolve_incident`, invoked only through `invokeOpsTool` |

Role-specific output schemas and execution paths enforce these boundaries independently of prompt wording. Generic per-run tools are not added to a role's capability set.

## Supervisor Decision

| Field | Type | Validation |
|---|---|---|
| `next` | enum | Exactly `analista`, `planejador`, `executor`, or `done`. |
| `brief` | string | Trimmed and non-empty. For a role, it is the handoff context; for `done`, it is the final answer. |

## Handoff Trace Event

| Field | Type | Validation |
|---|---|---|
| `type` | literal | `handoff` |
| `from` | enum | Exactly `supervisor`. |
| `to` | enum | `analista`, `planejador`, `executor`, or `done`; `done` is a completion decision, not a role dispatch. |
| `brief` | string | Non-empty coordination context. |
| `node` | graph node | `team`, attached by the production graph and validated at the chat/persistence boundary. |

The handoff event is emitted for every supervisor decision, including `done`, and is ordered in the normal response trace and request trace. Only role destinations increment `dispatchCount`. The brief must not contain credentials or secrets.
