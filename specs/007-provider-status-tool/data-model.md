# Data Model: External Provider Status Tool

**Feature**: [spec.md](./spec.md) | **Research**: [research.md](./research.md)

This feature stores nothing. Every entity is transient: it exists for one tool call. The operational
store (services, alerts, incidents, runbooks) is not read or modified (FR-009).

## Provider

A supported external dependency with a fixed public status page.

| Field | Type | Rules |
|---|---|---|
| `id` | `"github" \| "cloudflare"` | Closed enum; default `github` (FR-002) |
| `statusUrl` | string (URL) | Fixed per provider (FR-003) |

| `id` | `statusUrl` |
|---|---|
| `github` | `https://www.githubstatus.com/api/v2/status.json` |
| `cloudflare` | `https://www.cloudflarestatus.com/api/v2/status.json` |

Adding a provider means adding one row here and one enum value. There is no runtime configuration.

## Status Page Response (external, validated)

This is the subset of the Statuspage v2 payload that the tool reads (research R1, R5).

| Field | Type | Rules |
|---|---|---|
| `status.indicator` | string | Trimmed, non-empty; any value accepted (`none`, `minor`, `major`, `critical`, or a future level) |
| `status.description` | string | Trimmed, non-empty |
| other fields | any | Ignored |

The response is invalid when:
- the body is not JSON;
- the `status` object is missing;
- the indicator or description is missing, not a string, or empty after trimming.

## Attempt Outcome (internal)

This is the result of one HTTP attempt. It decides whether a retry happens (research R4).

| Outcome | Class | Retry |
|---|---|---|
| `ok` (2xx and a valid body) | success | — |
| `timeout` | transient | once |
| `network` (fetch rejected) | transient | once |
| `http5xx` | transient | once |
| `http4xx` and other non-2xx | permanent | no |
| `invalid` (bad JSON or schema failure) | permanent | no |

State transitions for one check, with at most two attempts:

```text
attempt 1 ──ok──────────────▶ success line
    │──permanent────────────▶ error line (1 attempt)
    └──transient──▶ attempt 2 ──ok─────────▶ success line
                        └──any failure─────▶ error line (2 attempts)
```

## Status Check Result (tool output)

A single line of at most 200 characters, with whitespace collapsed (FR-007, FR-008, SC-005).

| Variant | Format | Example |
|---|---|---|
| Success | `<provider>: <indicator> — <description>` | `cloudflare: minor — Partially Degraded Service` |
| Failure | `<provider>: status indisponível — <reason> (<n> tentativa\|tentativas). <guidance>` | `github: status indisponível — timeout após 5s (2 tentativas). Responda com base nos alertas internos e avise o plantonista da limitação.` |

Failure reasons: `timeout após <5s|Nms>`, `falha de rede: <message, at most 60 chars>`, `HTTP <code>`,
`resposta inválida`. The guidance sentence is always kept; only the reason is shortened to fit 200
characters.

## Tool Input

| Field | Type | Rules |
|---|---|---|
| `provider` | `"github" \| "cloudflare"` | Optional; default `github`; any other value is rejected by the input schema before any network access |
