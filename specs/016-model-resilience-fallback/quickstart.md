# Quickstart: Validating Model Resilience with Reserve Fallback

**Feature**: [spec.md](./spec.md) | **Contract**: [contracts/model-resilience.md](./contracts/model-resilience.md)

## Prerequisites

- Node.js 22 and `npm install` done.
- A `.env` that holds `OPENROUTER_API_KEY` and `OPENROUTER_MODEL`. Agents never read this file
  (Principle IV); only you edit it.
- For the manual scenarios, a second model id that the same OpenRouter key can call, used as the
  reserve.

Node's `--env-file-if-exists` never overrides a variable that is already set in the shell. The
scenarios below therefore set model ids inline and leave `.env` alone.

## 1. Automated checks (no network)

```bash
npm run typecheck
npm run test
```

Both must pass. The new tests never read `process.env` for model settings: `npm run test` loads
`.env`, so the tests pass `env` to `createModel` explicitly and use a scripted `fetch` (R10).

| Area | What is checked | Spec |
| --- | --- | --- |
| `readModelConfig` | Required key and primary errors unchanged; a blank, missing or same-as-primary reserve becomes `undefined` | FR-001, FR-011 |
| `isTransientModelError` / `fallbackReasonOf` | Abort → not transient. `getRetryable` wins. 408/429/5xx/no status → transient. 4xx → not. Each reason category is mapped | FR-002, FR-012 |
| `ResilientChatOpenAI` (fake `fetch`) | Primary 200 → one request, no fallback record, `served = [primary]` | FR-004, SC-002 |
| | Primary 500 once, then 200 → two requests to the primary, no record (one real backoff wait) | SC-006 |
| | Primary 401 → one primary request, then the reserve; record `attempts: 1`, `reason: "request_rejected"` | edge: non-transient |
| | Primary 404, reserve 200 → `succeeded: true`, `served = [reserve]` | FR-003, FR-006 |
| | Primary and reserve both fail → `ModelUnavailableError` with `models: [primary, reserve]`, record `succeeded: false` | FR-009 |
| | No reserve and the primary fails → `ModelUnavailableError([primary])`, no record | FR-011 |
| | Aborted signal → the original abort error is rethrown; no reserve request, no record | FR-010 |
| | `bindTools` tool calls and `withStructuredOutput` (`functionCalling` and `jsonMode`) work through the subclass. A parse failure does **not** trigger a failover | FR-005 |
| `ModelCallLog` | Records go to the current log only. Writes after `close()` are ignored. No log outside a turn | R6 |
| Production graph | `fallback` events are tagged with their `node` and come first in their segment. `modelUsed` is the strategy node's last served id. The log is closed after the turn | FR-006–FR-008 |
| HTTP | `StructuredOutputError({ cause: ModelUnavailableError })` → 503 `{ "error": "Model unavailable" }`. 400/404/422/504 unchanged, and 504 wins. The schema accepts `fallback` and `modelUsed` | FR-009, FR-010 |

## 2. Manual scenarios (real OpenRouter)

Start the server in one terminal for each scenario, then send the same request from another:

```bash
curl -s localhost:3000/chat -H 'content-type: application/json' \
  -d '{"message":"Quais alertas críticos estão abertos?"}'
```

`RESERVE` below is your working second model id.

### A. Healthy primary: no failover

```bash
OPENROUTER_MODEL_FALLBACK=RESERVE npm run dev
```

**Expected**:

- 200;
- no `"type":"fallback"` in `trace`;
- `metrics.modelUsed` equals your `OPENROUTER_MODEL`.

### B. Primary down: the reserve answers

Use a model id that does not exist, so OpenRouter rejects it with a non-transient error and the
failover happens without retry waits:

```bash
OPENROUTER_MODEL=opspilot/does-not-exist OPENROUTER_MODEL_FALLBACK=RESERVE npm run dev
```

**Expected**:

- 200 with a normal answer.
- `trace` has `fallback` events:
  - `from` is `opspilot/does-not-exist` and `to` is `RESERVE`;
  - `reason` is `request_rejected`, `attempts` is `1` and `succeeded` is `true`;
  - one event at the start of the `router` segment, and others at the start of the strategy
    segment, one per model call.
- `metrics.modelUsed` is `RESERVE`.
- The server's stderr shows `Model fallback: opspilot/does-not-exist → RESERVE (request_rejected).`

### C. Every model down: 503

```bash
OPENROUTER_MODEL=opspilot/does-not-exist OPENROUTER_MODEL_FALLBACK=opspilot/also-missing npm run dev
```

**Expected**:

- HTTP 503 with body `{"error":"Model unavailable"}`;
- the server's stderr shows `Chat request failed: no model available.`;
- the stderr line contains no prompt or answer text.

Check the status with `curl -s -o /dev/null -w '%{http_code}\n' …`.

### D. No reserve configured: 503, and no fallback

```bash
OPENROUTER_MODEL=opspilot/does-not-exist OPENROUTER_MODEL_FALLBACK= npm run dev
```

**Expected**: HTTP 503. No `Model fallback:` line appears, because no reserve exists to fail over
to.

### E. Reserve equal to the primary

Set `OPENROUTER_MODEL_FALLBACK` to the same value as `OPENROUTER_MODEL`, with an invalid id:

```bash
OPENROUTER_MODEL=opspilot/does-not-exist OPENROUTER_MODEL_FALLBACK=opspilot/does-not-exist npm run dev
```

**Expected**: the same result as D. The reserve is ignored, and there are no `fallback` events.

## 3. Done when

- §1 passes.
- Scenarios A–E behave as described.
- `.github/copilot-instructions.md` describes `OPENROUTER_MODEL_FALLBACK`, the `fallback` event,
  `metrics.modelUsed` and the 503.
