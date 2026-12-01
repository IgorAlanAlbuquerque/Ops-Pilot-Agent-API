# Research: Request State Analytics

## Decision 1: Reuse the existing persisted request fields

**Decision**: Build the state summary from the existing request record fields: `startedAt`, `status`, `route`, `modelUsed`, `promptTokens`, and `durationMs`.

**Rationale**: Feature 017 already persists these fields in the request store. The feature specification explicitly defines tokens as the recorded provider-reported prompt-token count from the first model call; no output-token or all-call usage is currently stored.

**Alternatives considered**:

- Add completion tokens and accounting for every model call: rejected because the requested summary can use the persisted prompt-token metric and expanding accounting would change the feature scope.
- Estimate missing token values: rejected because estimates would be mixed with provider-reported values and would misstate the requested totals.

## Decision 2: Query only a bounded time range and index request start time

**Decision**: Add an idempotent index on `requests.started_at` and a prepared read query for records in the inclusive `[from, to]` interval.

**Rationale**: The selected range is capped at 30 days, and existing records have a canonical ISO-8601 start timestamp. The index supports the most selective filter without scanning request metrics JSON or trace payload rows.

**Alternatives considered**:

- Read all requests and filter in application code: rejected because the history is unbounded and would read records outside the requested period.
- Filter by `completedAt`: rejected because the specification defines membership using request start time and requires inclusive lower-bound semantics.

## Decision 3: Keep aggregation pure and deterministic

**Decision**: Project only the request metadata needed for aggregation (`route`, `modelUsed`, `promptTokens`, `status`, `durationMs`, and `startedAt`), then calculate totals, route/model groups, and nearest-rank p50/p95 in a pure aggregation service.

**Rationale**: This preserves the repository's preference for pure domain logic and injected I/O. Nearest-rank has an explicit, deterministic definition in the feature requirements and can be verified with focused test data.

**Alternatives considered**:

- Depend on SQLite percentile extensions: rejected because optional extension availability is not guaranteed by the supported Node SQLite setup.
- Put time parsing, clock reads, and HTTP errors in the aggregation function: rejected because boundary effects should remain at the HTTP/store edges.

## Decision 4: Represent unpriced costs as unknown

**Decision**: Report zero for a model ID with the `:free` suffix. Report `null` for any route/model group containing paid or unknown-model records when no price is configured; report overall cost as `null` if any included record makes the total unknowable. An empty time window has cost zero.

**Rationale**: There is no model price catalog in the repository. `null` distinguishes unknown paid usage from a measured zero and avoids fabricated costs while retaining the user's explicit free-model rule.

**Alternatives considered**:

- Treat every missing price as zero: rejected because that would understate cost for paid models.
- Fetch prices dynamically from a provider: rejected because runtime price lookup is not part of the feature request and would add a network dependency and new failure mode.
- Add configurable paid rates now: rejected because no price source, currency, or ownership for maintaining rates was specified.

## Decision 5: Keep the response metadata-only

**Decision**: Return only the time range and aggregate count/error/token/cost/latency values, grouped by route and model. Represent absent group keys as JSON `null`.

**Rationale**: Summary data requires no message, answer, metrics JSON, or trace payload. Keeping the projection minimal reduces both privacy exposure and SQLite I/O.

**Alternatives considered**:

- Include request IDs or sample traces for drill-down: rejected because the requested API is aggregate-only and request-level retrieval already exists separately.

## Decision 6: Validate a simple bounded duration grammar

**Decision**: Accept an integer followed by `m`, `h`, or `d`, default to `24h`, and restrict the range to one minute through 30 days inclusive.

**Rationale**: This directly supports the requested `since=24h` form, is simple to validate, and bounds query scope without adding date parsing ambiguity.

**Alternatives considered**:

- Accept arbitrary ISO date/time strings: rejected because arbitrary timestamps introduce timezone and range concerns not needed for this endpoint.
- Allow an unbounded interval: rejected because the request table grows over time and the feature defines a practical maximum.
