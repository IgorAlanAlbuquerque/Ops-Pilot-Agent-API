# Data Model: SQLite Real Persistence

## Service

| Field | Type | Constraint |
|-------|------|------------|
| `id` | TEXT | Primary key |
| `name` | TEXT | Not null, unique |
| `tier` | TEXT | `CHECK IN ('tier1','tier2','tier3','tier4','tier5')` |
| `created_at` | TEXT | ISO-8601, not null |
| `updated_at` | TEXT | ISO-8601, not null |

## Alert

| Field | Type | Constraint |
|-------|------|------------|
| `id` | TEXT | Primary key |
| `service_id` | TEXT | Foreign key to `services.id` |
| `title` | TEXT | Not null |
| `status` | TEXT | `CHECK IN ('firing','resolved')` |
| `severity` | TEXT | `CHECK IN ('low','medium','high','critical')` |
| `created_at` | TEXT | ISO-8601, not null |
| `resolved_at` | TEXT | Nullable |

## Incident

| Field | Type | Constraint |
|-------|------|------------|
| `id` | TEXT | Primary key |
| `service_id` | TEXT | Foreign key to `services.id` |
| `title` | TEXT | Not null |
| `severity` | TEXT | `CHECK IN ('low','medium','high','critical')` |
| `status` | TEXT | `CHECK IN ('open','resolved')` |
| `created_at` | TEXT | ISO-8601, not null |
| `resolved_at` | TEXT | Nullable |
| `summary` | TEXT | Nullable |
| `updated_at` | TEXT | ISO-8601, not null |

An open incident normally has `resolved_at = NULL`. Resolving it sets status to `resolved` and records the
resolution timestamp and optional summary. Re-resolving an incident is idempotent.

## Runbook

| Field | Type | Constraint |
|-------|------|------------|
| `id` | TEXT | Primary key |
| `service_id` | TEXT | Foreign key to `services.id` |
| `title` | TEXT | Not null |
| `content` | TEXT | Not null |
| `tier` | TEXT | `CHECK IN ('tier1','tier2','tier3','tier4','tier5')` |

Runbooks are seeded for Checkout, Payments, and Authentication.

## Primary Seed

- Five services: API Gateway, Payments, Checkout, Authentication, Notifications.
- Six alerts: three firing and three resolved.
- No incidents in the initial seed.
- Three runbooks: Checkout, Payments, and Authentication.
- Seeding uses primary-key upserts and does not duplicate existing valid rows.
