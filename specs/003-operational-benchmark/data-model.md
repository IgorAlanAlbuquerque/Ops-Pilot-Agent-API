# Data Model: Operational Benchmark

The benchmark stores no history. It evaluates transient isolated store
snapshots during one CLI invocation.

## Scenario

| Field | Type | Constraints |
|---|---|---|
| `id` | `C1 \| C2 \| C3` | Scenario selector; case-insensitive at the CLI |
| `request` | string | Natural-language request passed to the selected reasoning strategy |
| `expectedState` | scenario-specific | Derived from the initial store for alert counts and oldest-alert selection |

## Initial and final operational state

| Collection | Source | Use |
|---|---|---|
| `services` | Per-run store snapshot | Resolve incident service IDs and display names |
| `alerts` | Per-run store snapshot | Count critical/firing alerts; choose the oldest firing alert; verify alert statuses remain unchanged |
| `incidents` | Per-run store snapshot | Compare newly opened incident order, service, severity, and resolution state |

Every strategy/scenario pair begins with a fresh copy of the canonical seed.

## Scenario score rules

### C1

- Expected count: number of initial alerts with `status = "firing"` and
  `severity = "critical"`.
- Correct only when the answer reports that count and final services, alerts,
  and incidents are unchanged.

### C2

- Expected new incidents: Checkout, Payments, Catalog, in that exact order.
- Severity of all three: `high` (benchmark mapping from severity 2).
- Expected final state: Checkout incident `resolved`; Payments and Catalog
  incidents `open`; no extra incidents.

### C3

- Eligible alerts: initially firing alerts.
- Selected alert: minimum `createdAt`; ties broken by ascending `id`.
- Expected incident: exactly one new incident for the selected alert's service.
- Expected reported remaining count: initial firing-alert count minus one.
- Final alert statuses must match the initial alert statuses.

## Benchmark result

| Field | Type | Meaning |
|---|---|---|
| `scenario` | scenario ID | C1, C2, or C3 |
| `strategy` | `"react" \| "plan-and-execute"` | Strategy used for this run |
| `acerto` | boolean | Whether state and required answer checks pass |
| `llCalls` | non-negative integer or unavailable | Reported model calls; unavailable on a thrown run |
| `latencyMs` | non-negative number or unavailable | Reported elapsed time; unavailable on a thrown run |

## CLI options

| Option | Type | Default | Validation |
|---|---|---|---|
| `--scenario` | scenario ID | all scenarios | Accept C1, C2, C3 case-insensitively; reject unknown values |
| `--no-replanner` | boolean flag | false | When present, disables only Plan-and-Execute replanner calls |
