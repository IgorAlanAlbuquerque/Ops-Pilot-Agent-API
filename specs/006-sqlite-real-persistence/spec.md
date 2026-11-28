# Feature Specification: SQLite Real Persistence

**Feature Branch**: `006-sqlite-real-persistence`

**Created**: 2026-11-28

**Status**: Draft

**Input**: User description: "Persistencia real de operações com SQLite, stores em memória para testes e benchmark, ferramentas operacionais ampliadas e especificações verificáveis dos dados."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Preserve operational state after restart (Priority: P1)

As an operator, I want services, alerts, incidents, and runbooks to remain available after restarting the application, so an on-call workflow does not lose operational context.

**Why this priority**: The API currently depends on a database that is not guaranteed to exist or contain the schema; durable local state is the core feature.

**Independent Test**: Create a store with a temporary SQLite file, open and resolve an incident, close the store, reopen the same file, and verify the incident remains in the stored state.

**Acceptance Scenarios**:

1. **Given** no database file exists, **When** the SQLite store is created, **Then** the required tables and schema constraints are initialized automatically.
2. **Given** an existing database file, **When** the store is reopened, **Then** initialization is idempotent and existing valid records are preserved.
3. **Given** an opened and resolved incident, **When** the application restarts, **Then** its status, resolution time, and summary remain available.

---

### User Story 2 - Reproduce and validate operational scenarios deterministically (Priority: P2)

As a developer or benchmark operator, I want an idempotent seeded scenario and isolated in-memory stores, so tests and benchmarks can be reproduced without external databases.

**Why this priority**: Deterministic state is required for reliable tests and benchmark comparisons.

**Independent Test**: Seed an in-memory store twice, then verify exactly five services, six alerts split equally into three firing and three resolved states, and the expected runbooks exist once.

**Acceptance Scenarios**:

1. **Given** an empty seed target, **When** the Mercadinho scenario is seeded, **Then** exactly five services, six alerts, and runbooks for checkout, payments, and authentication exist.
2. **Given** an already seeded target, **When** seeding runs again, **Then** no duplicate services, alerts, incidents, or runbooks are created.
3. **Given** benchmark execution, **When** it creates stores, **Then** each scenario starts from an isolated copy of the primary seed.

---

### User Story 3 - Operate incidents and runbooks through tools (Priority: P3)

As an on-call agent, I want to list incidents and consult service runbooks through the existing tool interface, so it can report operational state and provide established remediation guidance.

**Why this priority**: Read-only incident and runbook access complements existing alert and incident operations.

**Independent Test**: Execute the tools against an in-memory store with open and resolved incidents and runbooks, verifying default and explicit filters and unknown-service behavior.

**Acceptance Scenarios**:

1. **Given** incidents in open and resolved states, **When** `list_incidents` runs without a status, **Then** only open incidents are returned.
2. **Given** `open`, `resolved`, or `all`, **When** `list_incidents` runs, **Then** it returns only the records allowed by the requested filter.
3. **Given** a service name with an available runbook, **When** `consult_runbook` runs, **Then** the runbook content and service identity are returned.
4. **Given** a service without a runbook or an unknown service, **When** `consult_runbook` runs, **Then** it returns an explicit not-found result.

---

### Edge Cases

- Opening or updating a record with an invalid closed-domain value must be rejected and must not partially mutate state.
- Resolving an already resolved incident must not create a duplicate incident or alter the original creation data.
- Reopening the SQLite store must not recreate or duplicate seed data.
- Filtering incidents with an unknown status must be rejected before a database query.
- Consulting a runbook for an unknown or non-normalized service name must return a clear no-runbook result.
- Database initialization must support an in-memory database in tests and a default file in normal application operation.
- Invalid or missing date values must not silently become valid operational timestamps.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The system MUST persist operational services, alerts, incidents, and runbooks in a local SQLite database.
- **FR-002**: The SQLite store MUST implement the existing `OpsStore` contract and expose open, list, resolve, and seed behavior consistently with in-memory stores.
- **FR-003**: The database path MUST default to a project-local data file and MUST be configurable by environment; in-memory database mode MUST be available for tests.
- **FR-004**: The schema initialization MUST be idempotent and MUST create all required tables without destroying existing valid records.
- **FR-005**: Closed-domain fields MUST reject values outside their accepted domain, including severity, status, and service tier fields.
- **FR-006**: Incidents MUST support nullable resolution time and nullable summary fields.
- **FR-007**: The seed operation MUST be idempotent and produce exactly five services, six alerts with three firing and three resolved, and runbooks for checkout, payments, and authentication.
- **FR-008**: The system MUST execute persisted operations using parameterized prepared statements rather than concatenated SQL.
- **FR-009**: The operational toolset MUST include `list_incidents` with open as the default filter and support open, resolved, and all statuses.
- **FR-010**: The operational toolset MUST include `consult_runbook` with a service-name input and explicit not-found behavior.
- **FR-011**: Existing alert, incident-open, and incident-resolve tools MUST retain their operational behavior while using clearer descriptions and complete input schemas.
- **FR-012**: Tool input descriptions MUST explain every field, accepted enum values, defaults, and when to use each operation.
- **FR-013**: Production composition MUST use the real SQLite store; the in-memory store MUST remain available for tests and benchmarks.
- **FR-014**: The benchmark MUST continue starting each scenario in an isolated reproducible state and MUST not require the production database.
- **FR-015**: Database state directories and local database files MUST be excluded from version control.
- **FR-016**: Existing tool and store tests MUST run against deterministic in-memory state and continue passing.

### Key Entities *(include if feature involves data)*

- **Service**: An operational service with identifier, name, tier, and timestamps.
- **Alert**: A service-bound condition with status and severity, including resolution time.
- **Incident**: A service-bound operational record with title, severity, open/resolved status, resolution time, and optional summary.
- **Runbook**: A service-bound operational guide with title, content, and applicable tier or service context.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: An incident written by the store remains readable after closing and reopening a temporary database file in 100% of deterministic restart tests.
- **SC-002**: Running the primary seed twice results in exactly five services, six alerts, and three runbooks with no duplicate rows.
- **SC-003**: Every closed-domain invalid-value test is rejected before it can add or alter a persisted record.
- **SC-004**: Existing and new in-memory tool tests pass without network or external database dependencies.
- **SC-005**: Benchmark scenarios execute with independent state and no connection to the production SQLite file.
- **SC-006**: All database state files used locally are ignored by version control.

## Assumptions

- The Mercadinho scenario is the canonical primary seed for this feature.
- Checkout, Payments, and Authentication are the three services with seeded runbooks.
- The five services will be API Gateway, Payments, Checkout, Authentication, and Notifications.
- The runbook tier and service-tier domain use the existing five-level or closed set defined by the implementation; no new arbitrary tier values are introduced.
- The existing in-memory store remains part of the public test and benchmark infrastructure.
- Local SQLite persistence does not require a traditional database server or external credentials.
