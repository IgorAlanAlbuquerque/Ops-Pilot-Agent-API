# Feature Specification: Persisted Request Tracing

**Feature Branch**: `017-persisted-request-tracing`

**Created**: 2026-12-01

**Status**: Draft

**Input**: User description: "Trace persistido + logs JSON:
- /chat: requestId no corpo e no header X-request-Id.
- SQLite: requess (metricas) e trace_events (node, payloads).
- src/obs/logger.ts: 1 linha JSON por evento, só metadados.
- GET /requests/:id registro + trace odernado."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Correlate a Chat Request (Priority: P1)

An API client receives a unique request identifier with each chat response so it can correlate the response with operational records, including when a request ends in an error.

**Why this priority**: Without a shared identifier, operators and clients cannot reliably connect a chat response to its persisted trace.

**Independent Test**: Submit chat requests and confirm each response's body and `X-request-Id` header contain the same identifier, including for handled errors.

**Acceptance Scenarios**:

1. **Given** a valid chat request, **When** it is processed, **Then** the response body and `X-request-Id` header contain the same unique request identifier.
2. **Given** a chat request that ends in a handled error, **When** the error response is returned, **Then** its body and `X-request-Id` header contain the same request identifier.

---

### User Story 2 - Retrieve a Request Trace (Priority: P1)

An operator retrieves a past request's operational record and trace using its request identifier to investigate what happened during processing.

**Why this priority**: Persisted, retrievable evidence makes operational investigations possible after the original response has completed.

**Independent Test**: Complete a chat request with multiple trace events, retrieve it by its identifier, and confirm the record and all events are returned in their original order.

**Acceptance Scenarios**:

1. **Given** a completed request with operational metrics and trace events, **When** an operator requests `/requests/{id}`, **Then** the response contains the request record and its trace events in emission order.
2. **Given** a request with no trace events, **When** an operator retrieves it, **Then** the record is returned with an empty trace.
3. **Given** an unknown request identifier, **When** an operator retrieves it, **Then** the service returns a not-found response without returning another request's data.

---

### User Story 3 - Inspect Safe Operational Logs (Priority: P2)

An operator reviews machine-readable event logs to diagnose service behavior without exposing conversation content or secrets in the log stream.

**Why this priority**: Consistent, privacy-conscious logs support operational monitoring while protecting sensitive information.

**Independent Test**: Exercise representative request events, parse each emitted log line as JSON, and inspect that lines contain event metadata but no request or response content, tool payloads, or credentials.

**Acceptance Scenarios**:

1. **Given** a service event, **When** it is logged, **Then** exactly one newline-delimited JSON object is emitted for that event.
2. **Given** an event containing conversational or operational payload data, **When** its log entry is emitted, **Then** the entry contains only approved metadata and excludes the payload and secrets.

### Edge Cases

- A request produces no trace events; retrieval still returns its request record and an empty trace.
- A request fails after processing starts; its identifier remains available to correlate the response with its operational record.
- A caller requests an identifier that does not exist; the service returns not found and does not expose unrelated data.
- Multiple trace events share the same timestamp; their returned order remains deterministic and matches the order in which they were recorded.
- A log event has optional metadata; its JSON line remains valid and does not substitute event payloads for missing metadata.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The chat service MUST assign each accepted request a unique request identifier.
- **FR-002**: Every chat response MUST expose the same request identifier in its response body and the `X-request-Id` header.
- **FR-003**: The service MUST persist a request record containing its identifier and the operational metrics produced for that request.
- **FR-004**: The service MUST persist each request's trace events with the event node and structured event payload.
- **FR-005**: The service MUST make a request record and its associated trace retrievable by request identifier through `GET /requests/:id`.
- **FR-006**: Retrieved trace events MUST be ordered deterministically in the order they were recorded.
- **FR-007**: A lookup for an unknown request identifier MUST return a not-found result and MUST NOT expose data belonging to another request.
- **FR-008**: The service MUST emit one newline-delimited JSON log entry for each logged event.
- **FR-009**: Log entries MUST contain event metadata only and MUST NOT include conversation content, trace payloads, or secrets.
- **FR-010**: A request with no trace events MUST remain retrievable with an empty trace.

### Key Entities

- **Request record**: Represents one processed chat request; includes its unique identifier and the operational metrics for that request.
- **Trace event**: Represents one event emitted while processing a request; includes its node, structured payload, and position in the request's ordered trace.
- **Log event**: Represents a machine-readable operational event containing approved metadata without request content or secrets.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of chat responses expose one identical request identifier in the response body and `X-request-Id` header.
- **SC-002**: 100% of completed chat requests can be retrieved by their identifier with their associated request metrics and trace events.
- **SC-003**: 100% of retrieved trace events match their recorded order, including when events have identical timestamps.
- **SC-004**: 100% of emitted event log lines parse as individual JSON objects and contain no conversation content, trace payloads, or secrets.

## Assumptions

- Request identifiers are generated by the service and are unique across persisted requests.
- The recorded trace payload is the structured event data already produced during request processing; logs are a separate, metadata-only output.
- Requests that have begun processing are recorded even if processing ends in a handled error.
- Deployment network controls restrict request-trace lookups to operational callers; this feature does not add service-level authentication.
