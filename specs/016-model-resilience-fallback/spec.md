# Feature Specification: Model Resilience with Reserve Fallback

**Feature Branch**: `016-model-resilience-fallback`

**Created**: 2026-11-29

**Status**: Draft

**Input**: User description: "Resiliencia de modelo:
- .env: OPENROUTER_MODEL_FALLBACK
- fabrica models.ts: withRetry no primeiro; withFallbacks([reserva])
- Trace: evento \"fallback\"; metrics.modelUsed.
- Caso nada funcione, 503"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Keep answering when the primary model fails (Priority: P1)

An operator chats with OpsPilot during an incident. The primary reasoning model is having a bad
moment: it times out, is rate-limited, or the provider returns an error. Instead of the turn failing,
the assistant first retries the primary model for transient problems, and if the primary still cannot
answer, it hands the turn to a pre-configured reserve model. The operator receives a normal answer
and can keep working without noticing the outage.

**Why this priority**: This is the core value of the feature. A single provider hiccup today ends the
operator's turn with an error at the moment they most need help. Retrying and failing over turns a
hard failure into a successful answer.

**Independent Test**: Configure a reserve model, make the primary model fail on every attempt, send a
chat turn, and confirm a normal answer is returned that was produced by the reserve model.

**Acceptance Scenarios**:

1. **Given** the primary model fails once with a transient error and then succeeds, **When** the
   operator sends a turn, **Then** the turn succeeds using the primary model and no failover occurs.
2. **Given** the primary model fails on every retry attempt and a reserve model is configured,
   **When** the operator sends a turn, **Then** the reserve model produces the answer and the turn
   succeeds.
3. **Given** the primary model is healthy, **When** the operator sends a turn, **Then** the primary
   model answers on its first attempt and the reserve model is never called.

---

### User Story 2 - See when a failover happened and which model answered (Priority: P2)

An operator or maintainer reviewing a turn wants to know whether the answer came from the primary
model or the reserve. The turn's trace records a dedicated "fallback" event whenever the reserve took
over, and the turn's metrics state which model actually produced the answer.

**Why this priority**: Failover is silent by design for the end user, so without this record nobody
could tell that the primary was degraded or measure how often the reserve is serving traffic. It is
needed to trust and tune the feature, but it adds value only after failover itself works.

**Independent Test**: Run one turn where the primary answers and one where the reserve answers, then
inspect each turn's trace and metrics.

**Acceptance Scenarios**:

1. **Given** the reserve model took over for a turn, **When** the turn completes, **Then** the trace
   contains exactly one "fallback" event identifying the model that failed and the reserve that took
   over.
2. **Given** the primary model answered a turn, **When** the turn completes, **Then** the trace
   contains no "fallback" event.
3. **Given** any successful turn, **When** the turn completes, **Then** its metrics report the
   identifier of the model that produced the answer.

---

### User Story 3 - Get a clear "service unavailable" when no model can answer (Priority: P3)

When the primary model and the reserve both fail, the operator gets an explicit, honest response that
the service is temporarily unavailable, rather than a generic processing error, so they know to retry
later instead of suspecting their own request.

**Why this priority**: This only affects the rare case where every model is down. It improves the
quality of the failure signal but does not by itself keep the assistant working.

**Independent Test**: Make both the primary and the reserve model fail, send a chat turn, and confirm
the response signals temporary unavailability.

**Acceptance Scenarios**:

1. **Given** the primary and reserve models both fail on every attempt, **When** the operator sends a
   turn, **Then** the response is a "service unavailable" (HTTP 503) answer with a clear message.
2. **Given** no reserve model is configured and the primary fails on every retry attempt, **When**
   the operator sends a turn, **Then** the response is a "service unavailable" (HTTP 503) answer.

---

### Edge Cases

- **No reserve configured**: the reserve setting is optional. When it is absent or blank, the system
  still retries the primary for transient errors and, if the primary is exhausted, returns
  "service unavailable"; no "fallback" event is ever produced.
- **Reserve identical to primary**: when the reserve setting names the same model as the primary,
  failover would only repeat the same failure; the system treats it as no distinct reserve.
- **Non-transient failure on the primary** (for example, an invalid or rejected request): retrying
  cannot help, so the system moves on to the reserve without spending retry attempts on it.
- **Failure that is the operator's fault, not the model's** (malformed request, unknown strategy,
  unknown conversation): these keep their existing responses and MUST NOT be reported as
  "service unavailable" or trigger a failover.
- **Request time limit reached**: an overall request timeout keeps its existing "timed out" response
  and is not converted into "service unavailable".
- **Multi-call turns**: a single turn can make several model calls (routing, planning, reasoning,
  reflection). A failover on any of them is recorded, and the metrics report the model that produced
  the final answer.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The system MUST allow an operator to configure an optional reserve model, alongside the
  existing primary model, through an environment setting named `OPENROUTER_MODEL_FALLBACK`.
- **FR-002**: The system MUST retry the primary model a bounded number of times when a model call
  fails with a transient error (such as a timeout, rate limit, or temporary provider error).
- **FR-003**: When the primary model remains unable to answer after its retries, and a distinct
  reserve model is configured, the system MUST send the same request to the reserve model.
- **FR-004**: The system MUST NOT call the reserve model when the primary model answers successfully.
- **FR-005**: The system MUST apply this retry-then-failover behavior to every model call made through
  the shared model factory, so all reasoning strategies benefit without separate changes.
- **FR-006**: The system MUST record a "fallback" trace event each time the reserve model takes over a
  call, identifying the model that failed and the reserve model that took over.
- **FR-007**: The system MUST NOT record a "fallback" trace event for a turn served entirely by the
  primary model.
- **FR-008**: The system MUST report, in each turn's metrics, the identifier of the model that produced
  the answer (`modelUsed`).
- **FR-009**: When neither the primary nor the reserve model can answer, the chat service MUST respond
  with "service unavailable" (HTTP 503) and a clear, non-sensitive message.
- **FR-010**: The system MUST keep the existing responses for request errors (malformed request,
  unknown strategy, unknown conversation) and for the overall request timeout; none of these may be
  turned into "service unavailable" or trigger a failover.
- **FR-011**: When no distinct reserve model is configured, the system MUST behave as before for
  failover purposes (retries on the primary only) and MUST respond with "service unavailable" when the
  primary is exhausted.
- **FR-012**: The "service unavailable" response and the "fallback" trace event MUST NOT expose
  credentials or raw provider error details that could contain sensitive data.

### Key Entities

- **Primary model**: the configured default reasoning model, tried first for every call.
- **Reserve model**: the optional secondary model, used only after the primary is exhausted.
- **Fallback event**: a trace entry stating that a call failed over, naming the failed model and the
  reserve that took over.
- **Model used**: the identifier of the model that produced a turn's answer, reported in its metrics.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: When the primary model is fully unavailable and a reserve is configured, 100% of chat
  turns still return a successful answer produced by the reserve.
- **SC-002**: When the primary model is healthy, 0% of turns call the reserve model.
- **SC-003**: 100% of turns served by the reserve contain a "fallback" trace event, and 0% of turns
  served only by the primary contain one.
- **SC-004**: 100% of successful turns report which model produced the answer.
- **SC-005**: When every model is unavailable, 100% of chat turns return "service unavailable"
  instead of a generic processing error.
- **SC-006**: A single transient failure on the primary model does not cause a failed turn or a
  failover.

## Assumptions

- **Single reserve model**: the feature supports one reserve model. Chaining several reserves is out
  of scope for this version.
- **Reserve is optional**: deployments without `OPENROUTER_MODEL_FALLBACK` keep working; they gain
  retries on the primary and the clearer "service unavailable" failure, but no failover.
- **Shared provider and credentials**: the reserve model is served by the same provider and
  credentials as the primary; only the model identifier differs.
- **Retry policy defaults**: the number of retry attempts and the wait between them use the model
  framework's standard defaults unless planning finds a reason to change them; they are not
  operator-configurable in this version.
- **The reserve is not retried separately**: failover is the last resort; the reserve's own failure
  ends the call.
- **503 is an HTTP concern**: the "service unavailable" status applies to the chat HTTP service. The
  arena, benchmark and MCP server reuse the same retry-and-failover behavior but report an exhausted
  model through their own existing error output.
- **Existing behavior is preserved**: the trace, metrics and error responses keep their current shape;
  this feature only adds the "fallback" event, the `modelUsed` metric and the 503 response.
