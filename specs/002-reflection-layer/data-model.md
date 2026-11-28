# Data Model: Camada Reflection

Reflection is an in-process transformation of a `ReasoningResult`. It adds no
database tables, persistent state, or external API resource.

## Reflection options

| Field | Type | Constraints | Default |
|---|---|---|---|
| `maxReflections` | integer | Non-negative; invalid values are rejected | `2` |
| `modelFactory` | `() => BaseChatModel` | Optional dependency-injection seam; caller supplies a compatible model factory | shared `createModel` |

`modelFactory` is an implementation/test seam; normal arena usage relies on
the shared OpenRouter configuration.

## Critic decision

| Field | Type | Constraints |
|---|---|---|
| `approved` | boolean | Required |
| `feedback` | string | Required; non-empty after trimming when `approved` is false |

The decision is parsed as structured output. An invalid or failed response is
an error, not an implicit rejection or approval.

## Reflection cycle

Each cycle includes:

1. The current candidate answer.
2. A critic evaluation against the original request and available visible
   observations from the trace.
3. If rejected, one answer regeneration using the original request,
   observations, prior candidate, and critic feedback.

The base strategy is run once before cycles begin. The regenerating model call
does not receive operational tools. If the last allowed critique rejects its
candidate, its feedback is used for one final regeneration; that answer is
returned without another evaluation and is marked unapproved.

## Trace events

The ordered `TraceEvent` union contains the existing event types and these
Reflection-related shapes:

```ts
type ReflectionCritiqueTraceEvent = {
  type: "critique";
  source: "reflection";
  content: string;
  approved: boolean;
  feedback: string;
  reflection: number;
};

type PlanCritiqueTraceEvent = {
  type: "critique";
  source: "replanner";
  content: string;
  decision: "follow" | "adjust" | "end";
  remainingSteps: string[];
};

type AnswerTraceEvent = {
  type: "answer";
  content: string;
  approved?: boolean;
};
```

The `source` discriminator separates the two critique semantics. The optional
answer approval field is populated by the Reflection decorator; non-reflected
strategy traces remain valid without it. On approval, the decorator marks the
last answer event approved (or appends one if none exists). Every regenerated
candidate is appended as an answer event; the final candidate is marked
unapproved when it is returned without a final evaluation.

## Metrics

| Field | Type | Meaning |
|---|---|---|
| `llmCalls` | non-negative integer | Base strategy model calls plus all critic and regeneration attempts, including structured-output fallback attempts |
| `latencyMs` | non-negative number | Wall-clock duration of the entire decorated run |

At most `2 * maxReflections` additional model invocations occur when every
critic rejects. Approval can only reduce that number.
