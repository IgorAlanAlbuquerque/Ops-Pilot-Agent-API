# Feature Specification: Chat HTTP API

**Feature Branch**: `004-chat-http-api`

**Created**: 2026-11-18

**Status**: Draft

**Input**: User description: "Expose POST /chat with a JSON body containing message, optional strategy, and optional reflect; default to ReAct; return answer, trace, and metrics; return 400 with validation issues, 422 for unknown strategies, and 504 after a 180-second timeout. Register strategies by name and apply Reflection when requested. Test integration with a deterministic fake strategy without network access."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Send a chat request to an operational strategy (Priority: P1)

As a client of the OpsPilot service, I want to submit an operator message and receive the selected strategy's answer, trace, and metrics, so I can use operational reasoning through an HTTP interface.

**Why this priority**: Returning a validated strategy result is the essential value of the endpoint.

**Independent Test**: Send a valid request through the HTTP application with an injected deterministic fake strategy; verify the default strategy, forwarded message, and exact response fields without network access.

**Acceptance Scenarios**:

1. **Given** a valid body with only `message`, **When** the client sends `POST /chat`, **Then** the service invokes ReAct and returns HTTP 200 with `answer`, `trace`, and `metrics`.
2. **Given** a valid body with a registered `strategy`, **When** the client sends the request, **Then** that strategy receives the message and its result is returned with the same response shape.

---

### User Story 2 - Request a reflected strategy result (Priority: P2)

As a client, I want to opt into Reflection for a selected strategy, so I can receive the strategy's answer after its evidence-based review.

**Why this priority**: Reflection adds value to the chat response while preserving the choice of base strategy.

**Independent Test**: Inject a deterministic base strategy and critic/model seam; request reflection and verify the decorated strategy result and trace without network calls.

**Acceptance Scenarios**:

1. **Given** a valid request with `reflect: true` and a registered strategy, **When** the request is processed, **Then** Reflection decorates the selected base strategy and the resulting answer, trace, and metrics are returned.
2. **Given** `reflect` is omitted or false, **When** the request is processed, **Then** the base strategy runs without Reflection.
3. **Given** `reflect: true` and no strategy, **When** the request is processed, **Then** Reflection decorates the default ReAct strategy.

---

### User Story 3 - Receive actionable request errors and timeout responses (Priority: P3)

As a client, I want invalid requests, unknown strategies, and timed-out work to receive distinct HTTP responses, so I can correct the request or report the appropriate failure.

**Why this priority**: Distinct errors let clients handle predictable request and execution failures safely.

**Independent Test**: Submit invalid bodies, unknown strategy names, and a fake strategy that remains pending past a configurable test timeout; verify the status codes and error payloads without network calls.

**Acceptance Scenarios**:

1. **Given** a malformed body or invalid field, **When** the client sends `POST /chat`, **Then** the service returns HTTP 400 with an `issues` array describing the validation failures.
2. **Given** a syntactically valid but unregistered strategy name, **When** the client sends the request, **Then** the service returns HTTP 422 and does not invoke a strategy.
3. **Given** a strategy that does not complete within 180 seconds, **When** the request deadline expires, **Then** the service returns HTTP 504.

## Edge Cases

- A missing, non-string, or whitespace-only `message` is invalid.
- A non-boolean `reflect` value is invalid; omission defaults to false.
- A non-string `strategy` value is invalid; omission defaults to `react`.
- An unknown strategy remains HTTP 422 whether or not Reflection was requested.
- A timed-out operation must not produce a success response after the timeout response has been sent.
- Strategy execution failures other than timeout are not represented as a successful response.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The service MUST accept `POST /chat` with a JSON object containing required non-empty `message` and optional `strategy` and `reflect` fields.
- **FR-002**: The service MUST default an omitted `strategy` to `react` and an omitted `reflect` to false.
- **FR-003**: The service MUST resolve strategy names through a named strategy catalog and invoke the selected strategy with the submitted message.
- **FR-004**: When `reflect` is true, the service MUST wrap the selected base strategy with Reflection before invocation.
- **FR-005**: On success, the service MUST return HTTP 200 with exactly the `answer`, `trace`, and `metrics` result fields.
- **FR-006**: Invalid request bodies MUST return HTTP 400 with an `issues` array containing field-level validation details.
- **FR-007**: A strategy name that is not in the catalog MUST return HTTP 422 without invoking a strategy.
- **FR-008**: A request that exceeds 180 seconds of strategy execution MUST return HTTP 504.
- **FR-009**: The HTTP integration test MUST use an injected deterministic fake strategy and complete without external network access.
- **FR-010**: Once a timeout response is sent, the endpoint MUST NOT attempt to send a later success or failure response for that request.

### Key Entities

- **Chat request**: The operator's `message`, optional named `strategy`, and optional `reflect` choice.
- **Strategy catalog**: The available strategy names and their corresponding reasoning strategies.
- **Chat result**: The selected strategy's `answer`, ordered `trace`, and `metrics`.
- **Request deadline**: The maximum 180-second duration allowed for strategy execution before returning a timeout response.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of valid default requests invoke ReAct and return HTTP 200 with exactly `answer`, `trace`, and `metrics`.
- **SC-002**: 100% of invalid request bodies return HTTP 400 with field-level issues, and 100% of unknown strategy names return HTTP 422 without strategy invocation.
- **SC-003**: Requests that remain unresolved at 180 seconds receive HTTP 504, and no response is sent twice.
- **SC-004**: The deterministic HTTP integration test exercises the success path and error paths without any external network calls.
- **SC-005**: Reflection is applied only when requested, and its additional calls are reflected in the returned metrics.

## Assumptions

- `react` and `plan-and-execute` are the built-in strategy names available to the chat endpoint.
- `reflect` is a boolean opt-in and does not change the default base strategy.
- The 180-second timeout covers strategy execution for one request.
- Timeout errors use a JSON object with an `error` field; other strategy failures are handled by the service's standard error middleware and are not converted into successful responses.
- Integration tests may use a shorter injected deadline while verifying the same timeout behavior.
