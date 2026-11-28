# Quickstart: External Provider Status Tool

**Feature**: [spec.md](./spec.md) | **Contract**: [contracts/provider-status-tool.md](./contracts/provider-status-tool.md)

## Prerequisites

- Node.js 22+ and dependencies installed (`npm install`).
- No credentials are needed for the status pages. The live end-to-end check (scenario 4) also needs the
  existing OpenRouter configuration for the agent.

## 1. Deterministic tests (no network)

```powershell
npm run test
npm run typecheck
```

Expected (verified 2026-11-28: **89/89 tests pass**, 68 existing + 21 new, in about 3.6 s; typecheck clean):
- The whole suite passes and `typecheck` is clean.
- The new tests in `src/services/provider-status.test.ts` and `src/agents/tools.test.ts` cover the
  following, all with a fake fetch:
  - success (`github: none — All Systems Operational`);
  - degraded passthrough;
  - default provider `github`;
  - timeout ×2 → `(2 attempts)`;
  - network failure then success → success line;
  - 5xx ×2 → `(2 attempts)`;
  - 4xx → `(1 attempt)`;
  - invalid JSON and missing fields → `invalid response (1 attempt)`;
  - multi-line or long description → one line of at most 200 characters;
  - invalid provider rejected before fetch;
  - tool registered for ReAct and Plan-and-Execute.

  The timeout tests use `timeoutMs` of a few milliseconds and finish in well under a second.

To confirm that the suite does not touch the network, preload a guard that wraps `globalThis.fetch` and
reports any request to `githubstatus.com` or `cloudflarestatus.com`, using
`node --import <guard>.mjs --import tsx --test "src/**/*.test.ts"`. On 2026-11-28 it recorded **0**
real status page requests. A probe test confirmed that the guard reaches the test workers.

## 2. Benchmark stays offline

```powershell
npm run bench
```

Expected: the benchmark runs as before. If a strategy calls `check_provider_status`, the observation
reads `… status indisponível — falha de rede: network disabled in benchmark (2 tentativas). …`, and no
request reaches the status pages. This is covered by a test in `src/bench.test.ts`.

## 3. Live smoke check of the checker (real network, optional)

Call the checker directly once per provider, outside the test suite:

```powershell
node --import tsx -e "const { createProviderStatusChecker } = await import('./src/services/provider-status.ts'); const c = createProviderStatusChecker(); console.log(await c.check('github')); console.log(await c.check('cloudflare'));"
```

Observed on 2026-11-28: `github: none — All Systems Operational` (313 ms) and
`cloudflare: minor — Partially Degraded Service` (364 ms). The values reflect the real status at that
moment.

## 4. End to end through the chat API (real network, optional)

```powershell
npm run dev
# in another terminal:
curl -s -X POST http://localhost:3000/chat -H "Content-Type: application/json" `
  -d '{"message":"O checkout está com erros. O problema é nosso ou da Cloudflare?"}'
```

Expected:
- The trace contains an `action` with `tool: "check_provider_status"` and
  `args: { "provider": "cloudflare" }`.
- The following `observation` is the one-line status.
- The answer uses it to separate an internal cause from a provider cause.
