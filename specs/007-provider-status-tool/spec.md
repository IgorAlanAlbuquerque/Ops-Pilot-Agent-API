# Feature Specification: External Provider Status Tool

**Feature Branch**: `007-provider-status-tool`

**Created**: 2026-11-28

**Status**: Draft

**Input**: User description: "Tool de status de provedores externos: tool `check_provider_status` que consulta a status page pública do provedor (GitHub, Cloudflare) sem chave; parâmetro `provider` (github | cloudflare, padrão github) com descrição; descrição orientada a quando usar (suspeita de problema externo, 'é o nosso ou do provedor?', dependência fora do ar). Resiliência: timeout de 5s, falha de rede ou 5xx com UMA nova tentativa, resposta validada; qualquer falha final vira mensagem de erro legível como resultado da tool, nunca exceção. Retorno compacto em uma linha. Testes com acesso à rede injetável cobrindo sucesso, timeout e resposta inválida sem rede."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Check whether an external provider is degraded (Priority: P1)

As an on-call agent investigating an alert, I want to check the public status of an external provider
the platform depends on, so I can tell whether the problem is ours or the provider's before choosing a
remediation path.

**Why this priority**: Distinguishing an internal failure from a provider outage is the core value; it
changes the whole response (fix our system vs. wait, communicate, or fail over).

**Independent Test**: Invoke the tool for each supported provider against a simulated status page that
returns a healthy and a degraded status, and verify the one-line result names the provider, its status
indicator, and its description.

**Acceptance Scenarios**:

1. **Given** the provider's status page reports normal operation, **When** the agent checks that
   provider, **Then** the result is a single line containing the provider, the indicator (for example
   `none`), and the description (for example "All Systems Operational").
2. **Given** the provider's status page reports a degradation, **When** the agent checks that provider,
   **Then** the result is a single line with the degraded indicator (for example `major`) and the
   provider's own description.
3. **Given** no provider is specified, **When** the agent checks provider status, **Then** GitHub is
   checked.
4. **Given** `cloudflare` is specified, **When** the agent checks provider status, **Then** only the
   Cloudflare status page is consulted.

---

### User Story 2 - Keep investigating when the status page itself fails (Priority: P2)

As an on-call agent, I want a status check that never breaks my reasoning loop, so a slow, failing, or
malformed status page becomes an observation I can reason about instead of an aborted investigation.

**Why this priority**: Provider status pages are most likely to be unreliable exactly during incidents;
a failure there must not take the agent down with it.

**Independent Test**: Simulate a status page that times out, fails at the network level, returns a
server error, returns a client error, or returns a malformed body; verify each case yields a readable
one-line error result, the correct number of attempts, and no error escaping the tool.

**Acceptance Scenarios**:

1. **Given** the first attempt fails at the network level or with a server error and the second
   succeeds, **When** the agent checks the provider, **Then** the successful status line is returned.
2. **Given** both attempts fail at the network level, time out, or return server errors, **When** the
   agent checks the provider, **Then** a readable error line is returned stating the provider and the
   reason, after exactly two attempts.
3. **Given** the status page does not answer within 5 seconds, **When** an attempt is made, **Then** that
   attempt is abandoned and treated as a transient failure.
4. **Given** the status page responds with a client error or a body that lacks the expected status
   indicator and description, **When** the agent checks the provider, **Then** a readable error line is
   returned after a single attempt, without retrying.

---

### User Story 3 - Choose the tool at the right moment (Priority: P3)

As the agent's reasoning strategy, I want a tool description that states when the check is useful, so
the tool is called for suspected external dependency problems and not for internal-only questions.

**Why this priority**: Good tool selection reduces wasted calls and context, but the tool still works
without it.

**Independent Test**: Inspect the tool's published description and input description and verify they
cover purpose, when to use it, the accepted providers, the default, the result format, and that the tool
is read-only.

**Acceptance Scenarios**:

1. **Given** the tool catalog offered to the agent, **When** it is inspected, **Then** the provider
   status tool is present alongside the existing operational tools.
2. **Given** the tool description, **When** it is read, **Then** it names the triggers: suspected
   external problem, "is it ours or the provider's?", and a dependency that appears down.
3. **Given** the provider input, **When** its description is read, **Then** it lists `github` and
   `cloudflare` and states that `github` is the default.

### Edge Cases

- Both attempts time out: the total wait is bounded by two time limits, and a timeout error line is
  returned.
- The status page returns a success response whose body is not valid structured data: treated as an
  invalid response, no retry.
- The body has a status object but the indicator or description is missing or empty: treated as an
  invalid response.
- The indicator holds a value the system does not recognize: it is reported as received rather than
  rejected, since providers may add new levels.
- The provider's description contains line breaks or excessive length: the result stays on one line
  and within a bounded length.
- An unsupported provider name is requested: it is rejected before any network access, with a readable
  message listing the supported providers.
- Tests and benchmarks run: no real network access happens; the network dependency is replaced by a
  simulated one.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The operational toolset MUST include a read-only tool named `check_provider_status`.
- **FR-002**: The tool MUST accept a `provider` input limited to `github` and `cloudflare`, defaulting
  to `github` when omitted.
- **FR-003**: The tool MUST consult the provider's public status page without credentials: GitHub at
  `https://www.githubstatus.com/api/v2/status.json` and Cloudflare at
  `https://www.cloudflarestatus.com/api/v2/status.json`.
- **FR-004**: Each attempt MUST be abandoned after 5 seconds without a response.
- **FR-005**: After a network failure, a timeout, or a server error (5xx), the tool MUST make exactly
  one additional attempt; it MUST NOT retry after a client error (4xx) or an invalid response body.
- **FR-006**: The tool MUST validate that the response contains a status with a non-empty indicator and
  a non-empty description before reporting it.
- **FR-007**: On success, the tool MUST return a single line containing the provider, the indicator, and
  the description, and nothing else from the response.
- **FR-008**: On any final failure, the tool MUST return a single readable line naming the provider and
  the failure reason (timeout, network failure, server error, client error, or invalid response); it
  MUST NOT raise an error to the calling strategy.
- **FR-009**: The tool MUST NOT modify operational state (services, alerts, incidents, runbooks).
- **FR-010**: The tool description MUST state its purpose, when to use it (suspected external problem,
  "is it ours or the provider's?", dependency appears down), the accepted providers and default, the
  one-line result format, and that it is read-only.
- **FR-011**: The network dependency MUST be replaceable so that tests can simulate success, timeout,
  network failure, server error, and invalid responses without real network access.
- **FR-012**: The new tool MUST be available to every existing reasoning strategy, and existing tools
  MUST keep their current behavior.
- **FR-013**: Benchmarks and automated tests MUST NOT perform real network requests to provider status
  pages.

### Key Entities *(include if feature involves data)*

- **Provider**: A supported external dependency (`github`, `cloudflare`) with a fixed public status page
  address.
- **Provider Status**: The provider-reported state at the time of the check: an indicator (severity
  level such as `none`, `minor`, `major`, `critical`) and a human-readable description.
- **Status Check Result**: The single-line observation returned to the agent, either a status report or
  a readable error with its reason.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: In 100% of simulated success cases, the agent receives a one-line result containing the
  provider, indicator, and description.
- **SC-002**: In 100% of simulated failure cases (timeout, network failure, server error, client error,
  invalid response), the agent receives a readable one-line error and the reasoning run continues.
- **SC-003**: A single status check never takes longer than about 10 seconds, even when the provider
  never answers (two attempts of at most 5 seconds each).
- **SC-004**: Transient failures cause exactly two attempts, and non-transient failures exactly one,
  in every simulated case.
- **SC-005**: Every status check result fits on one line of at most 200 characters.
- **SC-006**: The full automated test suite runs with zero real network requests to provider status
  pages.

## Assumptions

- The response field the request called "indicador" is the status page's standard `indicator` field.
- A timeout counts as a transient failure and is retried once, like a network failure, which bounds a
  check to two time limits.
- Unknown indicator values are passed through as reported rather than rejected.
- No caching between calls: every check reflects the provider's state at that moment.
- Only GitHub and Cloudflare are in scope; adding providers is a later change to the provider list.
- The tool is read-only and needs no credentials, so it introduces no secrets or configuration.
- Implementation constraints supplied with the request are deferred to `/speckit-plan`: the 5-second
  limit uses the platform's built-in abort-on-timeout signal, the response shape is validated with the
  project's schema validation library, the tool lives in the existing agent tool module, and the fetch
  function is injected for tests.
