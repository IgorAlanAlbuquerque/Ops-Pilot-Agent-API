# Research: Team Incident Orchestration

## Decisions

### 1. Keep team orchestration in a nested LangGraph with a per-turn blackboard

**Decision**: Implement the team strategy in `src/team/team-strategy.ts` as a state graph. Keep request, role findings, plan, operation outcomes, current brief, dispatch count, answer, and trace in its graph state. Do not persist the blackboard.

**Rationale**: The repository already uses `Annotation.Root` and `StateGraph` for bounded orchestration in `src/agents/plan-and-execute.ts`. The production graph treats strategies as a single unit, so a nested team graph preserves existing context/response ownership and isolates transient coordination state.

**Alternatives considered**:
- Persist the blackboard in SQLite: rejected because the spec scopes it to one turn and existing conversation/request persistence already stores the final result and trace.
- Expand the production graph with each role as a top-level node: rejected because it couples the generic request graph to team-only transitions and complicates the existing strategy interface.

### 2. Reuse the structured-output helper for supervisor decisions

**Decision**: Add `"Team supervisor"` to `StructuredOutputStage` and invoke `invokeStructuredOutput` with a Zod object containing `next: analista | planejador | executor | done` and a trimmed, non-empty `brief`.

**Rationale**: `src/agents/structured-output.ts` centralizes `withStructuredOutput` using function-calling with a JSON-mode retry only for parse failures, explicit errors, and model-call counts. Reusing it keeps supervisor behavior consistent with routing, planning, and reflection.

**Alternatives considered**:
- Call `model.withStructuredOutput` directly: rejected because it bypasses existing parse fallback and call accounting.
- Parse free-form model text: rejected because role dispatch must be restricted to a closed set and invalid decisions must fail explicitly.

For `next: "done"`, `brief` is the final user-facing synthesis based on the blackboard; no role is dispatched, but the supervisor decision still emits a handoff event to `done`.

### 3. Enforce role capabilities with closed schemas and tool allowlists

**Decision**:
- `analista` may invoke only read operations: `list_alerts`, `list_incidents`, `consult_runbook`, and `check_provider_status`. Its output is factual findings only; the user-provided prompt forbids solutions and unsupported assertions.
- `planejador` receives no tools and returns plan steps only.
- Executor may select only `list_incidents`, `open_incident`, or `resolve_incident`, and executes one operation per dispatch using `invokeOpsTool`.
- Do not pass generic per-run tools into any team role.

**Rationale**: Prompt instructions alone are not a security boundary. Existing tool schemas in `src/agents/tools.ts` validate arguments, and `invokeOpsTool` routes operations through the same operational services used by current strategies. The executor's single operation per dispatch ensures the supervisor and eight-dispatch budget remain the only path to additional work.

**Alternatives considered**:
- Give all roles the complete `createOpsTools` set and rely on role prompts: rejected because it permits accidental capability crossover.
- Let the executor call operational stores/services directly: rejected because it bypasses existing schemas and operation logic.
- Pass `ReasoningRunContext.extraTools` through: rejected because these are not part of the role-specific operational allowlists.

The existing incident tool/service path provides its current schema and domain validation. The repository does not expose a distinct human-approval API in this path; the feature will preserve existing controls without claiming or inventing an additional approval step.

### 4. Register `team` as a production strategy route

**Decision**: Register the strategy in `src/agents/index.ts`; include it in route availability, client override resolution, and automatic router instructions. Add `"team"` to the route/node Zod schemas used by the HTTP response, request persistence, request-state summaries, and operational logger.

**Rationale**: The `/chat` production graph owns route selection, trace node tagging, and request metrics. Its schemas are deliberately repeated at HTTP and persistence boundaries, so each must accept the new value to avoid rejecting otherwise valid team turns.

The SQLite request and trace tables use CHECK constraints, so existing databases require a transactionally rebuilt schema that copies existing request and trace rows before dropping the legacy tables. Runtime persistence validation also requires a handoff's event node and payload node to be exactly `team`.

**Alternatives considered**:
- Expose team only through an ad hoc HTTP path: rejected because it would bypass the established strategy override/router contract.
- Expose team as a selectable route in arena, bench, or MCP: not required by the spec; those tools continue invoking their existing strategies directly.
- Skip a SQLite migration and rely only on Zod: rejected because the existing table CHECK constraints would still reject a valid `team` route or node. The arena formatter handles the new trace event for exhaustive formatting, but the arena does not expose team as a selectable strategy.

### 5. Represent handoffs as strategy trace events

**Decision**: Add a typed `handoff` event to `ReasoningTraceEvent` with `from: "supervisor"`, `to: analista | planejador | executor | done`, and `brief`. Emit it for every supervisor decision, including `done`. The production graph tags the event with node `team`; HTTP and persistence validation require that node; the web viewer labels it “Transferência”.

**Rationale**: Handoffs originate inside the team strategy and already flow through the normal strategy trace, HTTP contract, persistence, and UI. No separate event channel is necessary.

**Alternatives considered**:
- Add a separate chat-only event type: rejected because it would require extra graph-level assembly while adding no value over the existing typed strategy trace.
- Put the handoff brief only in the role's thought text: rejected because the supervisor decision fields must be explicit, validated, and independently renderable.

### 6. Count role dispatches explicitly

**Decision**: Store a dispatch counter in team state and enforce the maximum of eight before entering each role. If a ninth role is selected, stop and return an explicit limit outcome. The supervisor may select `done` after the eighth role; `done` is not a role dispatch.

**Rationale**: The requirement counts role dispatches, not LangGraph node transitions or model calls. An explicit state guard directly tests the intended threshold and avoids tying behavior to framework recursion accounting.

**Alternatives considered**:
- Set LangGraph `recursionLimit` to eight: rejected because each role cycle includes supervisor and role nodes, so the framework would stop at a different number of role dispatches.
- Truncate the role list after execution: rejected because it does not prevent the ninth role from running.

### 7. Preserve per-turn metrics, fallback tracking, and existing boundaries

**Decision**: Add each supervisor/role structured-output attempt to the strategy's `llmCalls`; propagate the existing first-call usage callback through the team graph; keep the outer production graph's `ModelCallLog` as the owner of fallback events and model-used reporting. Continue to let the service assemble final conversation context and persist the turn.

**Rationale**: Existing metrics and fallback reporting are turn-scoped in the outer graph and AsyncLocalStorage. Adding an independent team logger or persistence path would split existing observability.

**Alternatives considered**:
- Maintain a separate team-only metrics/fallback system: rejected because it would duplicate turn-level observability and risk disagreement with the `/chat` response.

## Repository Evidence

- `src/agents/plan-and-execute.ts`: current `StateGraph`/annotation pattern, bounded execution, structured output, callbacks, and usage reporting.
- `src/agents/structured-output.ts`: reusable `withStructuredOutput` wrapper with JSON-mode parse fallback and explicit call accounting.
- `src/agents/tools.ts`: six operational tool schemas and `invokeOpsTool` validation/dispatch.
- `src/agents/production-graph.ts`: route availability, overrides, strategy invocation, node tagging, request-level model/fallback accounting.
- `src/agents/strategy-router.ts`: route table and structured automatic selection.
- `src/http/server.ts`, `src/models/request-store.ts`, `src/models/request-state.ts`, `src/store/sqlite-request-store.ts`, and `src/obs/logger.ts`: existing route/node/event validation boundaries and SQLite CHECK constraints.
- `web/src/types/trace.ts` and `web/src/components/TraceViewer.tsx`: frontend trace node type and event rendering.

## Documentation References

- [LangGraph Graph API overview](https://docs.langchain.com/oss/javascript/langgraph/graph-api): defines workflows in terms of shared state, nodes, and edges, including conditional transitions. This supports modeling the blackboard and explicit bounded loop as graph state and routing.
- [LangChain structured output](https://docs.langchain.com/oss/javascript/langchain/structured-output): describes schema-based structured responses and validation. The feature uses the repository's existing direct-model `withStructuredOutput` helper rather than introducing the agent-level `createAgent` API shown in that guide.
- [LangChain models guide](https://docs.langchain.com/oss/javascript/langchain/models.md#structured-output): documents standalone model invocation and structured model output; repository-specific fallback behavior remains owned by `src/agents/structured-output.ts`.

The research agent could not run because its requested model was unsupported. The design was completed from the repository's existing, directly inspected LangChain/LangGraph patterns and the official documentation above; no unresolved technical unknown remains.
