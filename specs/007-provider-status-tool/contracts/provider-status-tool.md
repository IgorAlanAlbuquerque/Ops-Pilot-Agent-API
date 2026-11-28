# Contract: `check_provider_status` Tool and Provider Status Checker

**Feature**: [../spec.md](../spec.md) | **Data model**: [../data-model.md](../data-model.md)

## 1. Agent-facing tool

**Name**: `check_provider_status`

**Input schema**:

```text
{
  provider?: "github" | "cloudflare"   // default "github"
}
```

**Field description (`.describe`, Portuguese like the other tools)**: it must say that this is the
external provider whose public status page will be consulted, that the accepted values are `github`
and `cloudflare`, and that `github` is the default.

**Tool description (Portuguese, the same six-rule format as spec 006 tools)** must cover:

1. **Purpose**: check the public status page of an external provider.
2. **When to use**: an external problem is suspected; deciding "is it ours or the provider's?"; a
   dependency appears to be down.
3. **Field**: `provider`, with its accepted values.
4. **Default**: `github`.
5. **Result**: one line with indicator and description, or one readable error line.
6. **Side effects**: read-only; operational state is not changed.

**Output**: always a string of exactly one line, at most 200 characters.

| Case | Output |
|---|---|
| Success | `github: none — All Systems Operational` |
| Degraded | `cloudflare: minor — Partially Degraded Service` |
| Timeout ×2 | `github: status indisponível — timeout após 5s (2 tentativas). <guidance>` |
| Network ×2 | `github: status indisponível — falha de rede: fetch failed (2 tentativas). <guidance>` |
| 5xx ×2 | `github: status indisponível — HTTP 503 (2 tentativas). <guidance>` |
| 4xx | `github: status indisponível — HTTP 404 (1 tentativa). <guidance>` |
| Invalid body | `github: status indisponível — resposta inválida (1 tentativa). <guidance>` |
| Iteration limit | `{"error":"Iteration limit reached; operation not executed."}` (same guard as the other tools) |

`<guidance>` is the fixed sentence "Responda com base nos alertas internos e avise o plantonista da
limitação." It comes from the user's implementation reference (added during `/speckit-implement`).
The error reason is shortened when needed so the guidance is never cut, and the whole line stays at
most 200 characters.

**Guarantees**:

- The tool never rejects or throws on a provider failure (FR-008).
- An invalid `provider` is rejected by the input schema before any network access, consistent with
  how the other tools reject invalid enums.

## 2. Provider status checker (service)

**Module**: `src/services/provider-status.ts`

```text
type FetchLike = (url: string, init: { signal: AbortSignal; headers: Record<string, string> })
  => Promise<Response>

createProviderStatusChecker(options?: {
  fetch?: FetchLike        // default: globalThis.fetch
  timeoutMs?: number       // default: 5000; tests use a few ms
}): {
  check(provider: "github" | "cloudflare"): Promise<string>   // never rejects
}
```

**Behavior**:

- Each attempt uses a new `AbortSignal.timeout(timeoutMs)`, sent with the header
  `Accept: application/json`.
- There are at most two attempts. The second happens only after a transient outcome (timeout, network
  error, 5xx), and the body of a failed response is cancelled first.
- 2xx: the body is parsed as JSON and validated (`status.indicator`, `status.description` are
  non-empty strings). A parse or schema failure is permanent.
- Output is formatted and normalized as described in the data model.

## 3. Dependency threading

| Layer | Change |
|---|---|
| `OpsToolOptions` (`src/agents/tools.ts`) | Optional `fetch?: FetchLike` that builds the checker |
| `ReactStrategyDependencies`, `PlanAndExecuteDependencies` | Optional `fetch?: FetchLike` passed to `createOpsTools` |
| `createStrategyRegistry` (production) | Unchanged; uses the default `globalThis.fetch` |
| `src/bench.ts` default strategy factory | Passes an offline fetch that always rejects ("network disabled in benchmark") |

## 4. Toolset registration

The tool must be registered everywhere the toolset is listed:

| Place | Change |
|---|---|
| `OperationalToolName` (`src/agents/types.ts`) | Add `"check_provider_status"` |
| `createOpsTools` | Return value includes `checkProviderStatus` (ReAct receives it through `Object.values`) |
| `invokeOpsTool` | Add a dispatch case that validates input with `checkProviderStatusInputSchema` |
| Plan-and-Execute (`src/agents/plan-and-execute.ts`) | Add the tool to the executor `tool` enum and the `ExecutorOutput` type, to the planner's list of allowed tools, and to the executor's tool and argument hints (`provider: "github\|cloudflare"`) |
