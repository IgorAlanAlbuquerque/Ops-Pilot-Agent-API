# Feature Specification: Human-Readable Ops Output

**Feature Branch**: `005-human-readable-output`

**Created**: 2026-11-18

**Status**: Draft

**Input**: User description: "uma resposta mais estruturada para ser mais legivel por um humano do 'arena' e do 'bench', além da resposta que vem da API tambem ser mais organizada e legivel."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Read arena strategy results (Priority: P1)

As an operator comparing reasoning strategies, I want each arena result presented in clear sections, so I can quickly understand the answer, its metrics, and the evidence trail without reading an undifferentiated JSON document.

**Why this priority**: The arena is used to inspect reasoning behavior, and its output currently exposes the full result as raw JSON.

**Independent Test**: Run the arena formatter against a deterministic result containing each trace event type; verify that the strategy, answer, metrics, and every trace event are displayed in order with readable labels.

**Acceptance Scenarios**:

1. **Given** one or more completed strategy runs, **When** the arena prints results, **Then** each run has a distinct heading and separate answer, metrics, and trace sections.
2. **Given** a trace containing actions and observations, **When** the trace is rendered, **Then** event order and content are preserved, and each action visibly identifies its tool and arguments.
3. **Given** multiple selected strategies, **When** the arena prints results, **Then** each result is visually separated and associated with the correct strategy name.

---

### User Story 2 - Scan benchmark results (Priority: P2)

As an operator reviewing benchmark runs, I want a readable, consistently labeled summary, so I can compare scenario accuracy and execution costs at a glance.

**Why this priority**: The benchmark already consolidates results, and clearer labels and presentation make comparisons easier without changing its scoring behavior.

**Independent Test**: Format representative successful and failed benchmark rows; verify clear headers, readable values and units, aligned rows, and preservation of the five existing semantic columns.

**Acceptance Scenarios**:

1. **Given** benchmark rows for multiple scenarios and strategies, **When** the report is printed, **Then** the scenario, strategy, accuracy, model-call count, and latency are easy to distinguish.
2. **Given** a failed benchmark run with unavailable metrics, **When** the report is printed, **Then** the failure and unavailable values are apparent and are not presented as a successful result.
3. **Given** any benchmark result set, **When** formatting completes, **Then** the five existing semantic columns are retained and no scoring or result values are changed.

---

### User Story 3 - Read the API answer easily (Priority: P3)

As an API client or operator reading a chat response, I want the answer organized around the main finding and any relevant recommendations, so the operational conclusion is easy to understand while the trace and metrics remain available separately.

**Why this priority**: A readable answer improves the final user-facing result while preserving the existing machine-readable response contract.

**Independent Test**: Use deterministic strategy results for requests asking for a summary, multiple findings, and a recommendation; verify that the answer leads with the conclusion, separates findings from recommendations when both are present, and leaves trace and metrics in their existing fields.

**Acceptance Scenarios**:

1. **Given** a request asking for a concise status summary, **When** the API returns a successful response, **Then** the answer starts with the main conclusion and uses concise, readable paragraphs.
2. **Given** a request that asks for findings and a recommendation, **When** the API returns a successful response, **Then** those parts are presented in distinct labeled sections.
3. **Given** a request in a particular language, **When** the answer is returned, **Then** the answer uses that language and does not duplicate raw trace or metrics content.
4. **Given** a successful API response, **When** a client parses it, **Then** the existing `answer`, `trace`, and `metrics` fields retain their current meanings and shape.

## Edge Cases

- Empty traces still produce an arena trace section with a clear indication that no trace events were recorded.
- Long trace content remains complete and ordered; formatting must not silently truncate or omit events.
- Empty benchmark result sets still produce the benchmark title and column headers with no fabricated result rows.
- Failed benchmark rows keep unavailable metrics visibly distinct from zero.
- An API answer for a simple factual question should not add empty headings or unsupported recommendations.
- Formatting must preserve the original answer facts, benchmark score, metrics, and trace event data.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The arena MUST present each strategy run in a distinct, clearly labeled result block.
- **FR-002**: Each arena result block MUST separate the strategy name, final answer, metrics, and trace.
- **FR-003**: The arena MUST render all trace events in their original order and preserve their content; action events MUST visibly identify the tool and arguments.
- **FR-004**: The benchmark MUST present a clearly titled, consistently aligned result table with the five existing semantic columns: scenario, strategy, accuracy, model-call count, and latency.
- **FR-005**: The benchmark MUST make success, failure, and unavailable metrics visually distinguishable without changing scoring or measured values.
- **FR-006**: Successful API responses MUST retain the existing JSON fields `answer`, `trace`, and `metrics` and their meanings.
- **FR-007**: The API answer MUST lead with the main operational conclusion and use concise, readable paragraphs.
- **FR-008**: When both findings and recommendations are requested and available, the API answer MUST present them in separate labeled sections.
- **FR-009**: API answer language MUST follow the language of the operator's request.
- **FR-010**: Formatting MUST NOT add unsupported facts, alter scores or metrics, or omit trace events.
- **FR-011**: A simple request MUST NOT receive empty headings or an unrequested recommendation.

### Key Entities

- **Arena result block**: A strategy's name, answer, metrics, and complete ordered trace presented as one readable unit.
- **Benchmark report**: A titled comparison of scenario/strategy outcomes, accuracy, model calls, and latency.
- **API answer**: The human-readable operational response within the existing successful chat response.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Every arena result in deterministic formatter tests includes the strategy, answer, both metrics, and all trace events in their original order.
- **SC-002**: Every benchmark formatter test retains exactly five semantic columns and makes failed rows and unavailable metrics distinguishable.
- **SC-003**: In all deterministic API cases requesting both findings and a recommendation, the answer presents a clear conclusion first and places findings and recommendations in separate labeled sections.
- **SC-004**: In simple factual API cases, the answer remains concise and contains no empty section headings or unrequested recommendation.
- **SC-005**: Existing API response fields, benchmark scores, and underlying result values remain unchanged by presentation formatting.

## Assumptions

- Arena and benchmark presentation labels are in Portuguese, matching the existing operator-facing CLI prompts and benchmark terminology.
- API answer text follows the language used in the operator's message.
- Human-readable sections may use simple Markdown headings and bullets; the API continues returning JSON rather than a pre-rendered HTML document.
- The benchmark keeps the five semantic columns previously requested; labels may be clarified and latency may display its unit.
- Presentation changes do not modify reasoning strategy behavior, benchmark scoring rules, API request validation, or stored operational data.
