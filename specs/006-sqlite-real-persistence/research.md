# Research: SQLite Real Persistence

## Decision: Use `node:sqlite` `DatabaseSync`

- **Rationale**: Node.js 22 provides `DatabaseSync`, synchronous prepared statements, `:memory:` databases,
  idempotent SQL execution, and no third-party ORM dependency.
- **Alternatives considered**: Better-sqlite3 would add a native package; Sequelize would retain a server
  database abstraction unsuitable for the requested local SQLite architecture.

## Decision: Store the database at `OPSPILOT_DB`, defaulting to `data/opspilot.db`

- **Rationale**: `OPSPILOT_DB` gives tests and operators an explicit path while the default is stable and local.
- **Alternatives considered**: Requiring a configured path would cause API startup failures; always using
  `:memory:` would lose operational state between restarts.

## Decision: Keep benchmark and tests on `InMemoryOpsStore`

- **Rationale**: Deterministic scenario isolation remains possible without touching the production SQLite file.
- **Alternatives considered**: Using SQLite `:memory:` per benchmark scenario would also be valid, but the
  existing in-memory implementation already provides the benchmark contract and is explicitly requested.

## Decision: Closed-domain service tier

- **Rationale**: The existing domain has no tier field, so introduce `tier` as `tier1`, `tier2`, `tier3`,
  `tier4`, or `tier5` and enforce the list with SQLite `CHECK` constraints.
- **Alternatives considered**: Labels such as "core" or "support" are arbitrary and not part of existing domain types.

## Decision: Incident summary and resolved timestamp

- **Rationale**: Preserve existing incident fields and status; add nullable `resolved_at` and `summary`
  columns. Resolution sets status to resolved and records the timestamp.
- **Alternatives considered**: Removing resolution timestamps would break existing benchmark state comparisons.

## Decision: Tool descriptions follow six rules

- **Rationale**: Each tool and Zod field description must communicate purpose, when to use, field meanings,
  accepted enums/defaults, result, and side-effect boundaries.
- **Alternatives considered**: A name-only description was insufficient for reliable agent tool selection.

## Decision: Remove traditional MySQL runtime packages

- **Rationale**: The API initializes SQLite directly, removing the server database startup failure and migration dependency.
- **Alternatives considered**: Keeping unused packages would preserve legacy code without providing runtime behavior.
