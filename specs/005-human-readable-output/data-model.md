# Data Model: Human-Readable Ops Output

This feature changes presentation and adds an internal strategy option; it introduces no persisted entities or HTTP request fields.

## ArenaResultBlock

One strategy result rendered by the arena.

| Field | Source | Display rule |
|-------|--------|--------------|
| `strategy` | Arena run result | Display as the result heading |
| `answer` | Reasoning result | Preserve the full answer under its own section |
| `metrics.llmCalls` | Reasoning metrics | Display as model-call count |
| `metrics.latencyMs` | Reasoning metrics | Display with the `ms` unit |
| `trace` | Ordered trace events | Display every event in order with a readable type label |

For `action` events, display both `tool` and the complete `args`. For an empty trace, display an explicit no-events message instead of omitting the section.

## BenchmarkReportRow

An existing benchmark row displayed in a report.

| Field | Display rule |
|-------|--------------|
| `scenario` | Scenario identifier |
| `strategy` | Strategy name |
| `acerto` | Readable success/incorrect/failure state; an execution error is distinct from an incorrect score |
| `llCalls` | Model-call count; unavailable is distinct from zero |
| `latencyMs` | Latency with `ms` unit; unavailable is distinct from zero |

The report keeps exactly these five semantic columns. Existing scoring and values are not changed.

## ResponseStyle

Internal option carried with a reasoning request; not part of the chat HTTP body.

| Value | Meaning |
|-------|---------|
| `plain` | Preserve existing strategy answer prompting; default for arena and benchmark |
| `structured` | Request a conclusion-first operator answer for API-originated calls |

The chat service selects `structured`; existing CLI and benchmark callers omit this option and retain `plain`.

## Structured API Answer

The existing `answer` string in a successful response.

| Content | Rule |
|---------|------|
| Main conclusion | Appears first and summarizes the operational outcome |
| Findings | Labeled and concise when useful/requested |
| Recommendation | A separate labeled section only when requested and supported |
| Language | Matches the operator's request |
| Trace and metrics | Remain in their existing response fields and are not duplicated into the answer |

The output remains a string and does not add fields to the API result object.
