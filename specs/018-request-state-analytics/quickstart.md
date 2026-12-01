# Quickstart: Request State Analytics

## Prerequisites

- Node.js 22 LTS and the repository's installed dependencies.
- A local SQLite database containing request records. Tests use an in-memory database and fixed clock; no model-provider call is needed.
- Operational network access to the API service.

## Validation scenarios

1. **Default and explicit window**
   - Call `GET /state` and `GET /state?since=24h`.
   - Confirm both select the default duration and return a coherent `from`/`to` range.
   - Seed requests exactly at both boundaries, another just before the lower boundary, and another just after the captured current time; confirm only requests in the inclusive `[from, to]` range are included.

2. **Counts, tokens, and cost**
   - Seed successful and failed records with recorded and null prompt-token values.
   - Include a free model, paid model, and unknown model.
   - Confirm request/error counts and prompt-token contributor counts match persisted rows; free-only group cost is zero and unpriced costs are `null`.

3. **Percentiles and groups**
   - Seed known durations across multiple routes and models, including a failed request and a null route/model.
   - Confirm nearest-rank p50/p95, deterministic lexical group order, explicit final null groups, and totals that reconcile to the included records.

4. **Validation, empty window, and privacy**
   - Try malformed, too-short, and over-30-day `since` values; confirm 400 responses.
   - Query an empty window; confirm zero counts, empty group arrays, cost zero, and null percentiles.
   - Confirm the response contains no request IDs, user IDs, messages, answers, metrics JSON, or trace payloads.

## Commands

Run the repository checks after implementation:

```powershell
npm run typecheck
npm run test
```

Focused deterministic coverage should exercise the request-store window query, the pure state-aggregation service, and the HTTP endpoint contract. See [contracts/http-api.md](./contracts/http-api.md) for request and response semantics and [data-model.md](./data-model.md) for field definitions.
