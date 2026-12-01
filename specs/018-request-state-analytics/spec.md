# Feature Specification: Request State Analytics

**Feature Branch**: `018-request-state-analytics`

**Created**: 2026-12-02

**Status**: Draft

**Input**: User description: "Crie GET /state?since=24h sobre requests: total, erros, tokens, custo (:free=0), p50/p95, por rota e modelo"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Review Recent Request Health (Priority: P1)

An operator requests a summary of recent chat requests to understand volume, failures, prompt-token usage, known costs, and latency percentiles over a chosen period.

**Why this priority**: Operators need a fast, consistent view of service health and usage without inspecting individual request records.

**Independent Test**: Seed requests within and outside the selected period, request the summary, and verify totals, errors, prompt-token totals, cost availability, and latency percentiles include only requests in scope.

**Acceptance Scenarios**:

1. **Given** requests with mixed success and failure statuses in the selected period, **When** an operator requests `/state?since=24h`, **Then** the response reports the total request count and error count for that period.
2. **Given** some requests have recorded prompt-token usage and others do not, **When** an operator requests the summary, **Then** the response sums known prompt-token counts and indicates how many requests contributed a value.
3. **Given** requests use free and paid models, **When** prices for paid models are not configured, **Then** free-model usage has zero cost and costs that cannot be determined are reported as unknown rather than fabricated.
4. **Given** requests with measured durations, **When** an operator requests the summary, **Then** the response includes p50 and p95 request-duration percentiles.

---

### User Story 2 - Compare Routes and Models (Priority: P2)

An operator compares request volume, errors, tokens, known costs, and latency across selected routes and models to identify where usage or failures concentrate.

**Why this priority**: Grouped results help operators distinguish a route-specific issue from a model-specific usage or latency pattern.

**Independent Test**: Seed requests across multiple routes and models, including missing route/model values, and verify each group has correct counts, token totals, costs, and percentiles.

**Acceptance Scenarios**:

1. **Given** requests distributed across multiple routes, **When** an operator requests the summary, **Then** each route group reports aggregates for only its own requests.
2. **Given** requests distributed across multiple models, **When** an operator requests the summary, **Then** each model group reports aggregates for only its own requests.
3. **Given** requests without a resolved route or model, **When** an operator requests the summary, **Then** those requests appear in an explicit unknown group and remain included in overall totals.

### Edge Cases

- The selected time period contains no requests; totals and group collections are empty/zero and latency percentiles are `null`.
- The `since` value is malformed, unsupported, or outside the supported range; the service returns a client error with a clear validation response.
- A request has `promptTokens: null`; it contributes to request/error counts and latency but not the prompt-token sum.
- A paid-model request has no configured price; its cost is `null`, and the aggregate cost is `null` when it cannot represent all included requests.
- A model identifier ending in `:free` has zero cost, including when token usage is unavailable.
- Requests have identical durations or only one duration; percentile calculation remains deterministic and returns the observed value when only one request is present.
- Requests started exactly at the lower time boundary are included; requests older than the boundary are excluded.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The service MUST expose `GET /state` as an operational summary of persisted chat requests.
- **FR-002**: The endpoint MUST accept a `since` duration; when omitted it MUST use `24h`. Supported durations MUST use an integer followed by `m`, `h`, or `d`, and MUST be between one minute and 30 days inclusive.
- **FR-003**: The summary MUST include the number of requests and the number of requests with an error status within the selected period.
- **FR-004**: The summary MUST include the sum of recorded provider-reported prompt tokens and the number of requests with a recorded prompt-token value; it MUST label this as prompt-token usage, not total input-plus-output tokens.
- **FR-005**: The service MUST report zero cost for requests whose model identifier ends in `:free`.
- **FR-006**: The service MUST NOT invent prices for paid or unknown models. When included requests contain any paid-model or unknown-model usage without a configured price, the affected group cost and overall cost MUST be `null`; cost MUST be zero when there is no usage or all included models are `:free`.
- **FR-007**: The summary MUST include p50 and p95 request duration, measured in milliseconds, across requests in the selected period; percentiles MUST be `null` when no requests are included. Percentiles MUST use the nearest-rank method: sort durations ascending and select the value at position `ceil(p * n)`, using one-based positions.
- **FR-008**: The response MUST include breakdowns grouped by selected route and by model, with the same count, error, prompt-token, cost, and latency fields as the overall summary.
- **FR-009**: Requests without a route or model MUST be included in an explicit unknown group and in the overall summary.
- **FR-010**: The time range MUST include requests whose start time equals the lower boundary and exclude requests started before it.
- **FR-011**: The endpoint MUST return a client error for an invalid or out-of-range `since` value.
- **FR-012**: The summary MUST aggregate only persisted request metadata and MUST NOT expose message content, answers, or trace payloads.

### Key Entities

- **Request usage summary**: Aggregates request count, error count, recorded prompt-token usage, cost availability, and request-duration percentiles for one time window.
- **Route summary**: The same aggregate measures for requests sharing one selected route, including an explicit unknown-route group.
- **Model summary**: The same aggregate measures for requests sharing one model identifier, including an explicit unknown-model group.
- **Price availability**: Indicates whether a model's cost can be calculated; `:free` models have zero cost, and unpriced paid models have unknown cost.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: For a selected period, 100% of persisted requests whose start time falls in range are counted exactly once in the overall summary.
- **SC-002**: For any tested request set, reported error counts, prompt-token sums, and route/model group counts exactly match the persisted records included in the period.
- **SC-003**: For a non-empty set of measured request durations, reported p50 and p95 match the documented deterministic percentile method; for an empty set both are `null`.
- **SC-004**: Free-model costs are always zero, and no response reports a numeric cost for unpriced paid-model usage.
- **SC-005**: The response contains only aggregate request metadata and no message, answer, or trace payload content.

## Assumptions

- The selected window is based on request `startedAt` timestamps and the service's current time.
- “Tokens” means the provider-reported `promptTokens` currently persisted for the first model call of a request; it does not represent every model call or output tokens.
- Paid-model rates are not currently configured. Costs remain unknown (`null`) for paid models until a separate, explicit price source is introduced; `:free` model identifiers cost zero.
- p50 and p95 are calculated over persisted request `durationMs` values, including failed requests, using nearest rank.
- Route and model groups use the route and model recorded on each request; missing values are grouped as unknown.
- As with request-trace lookups, deployment network controls restrict this operational endpoint to authorized operators.
