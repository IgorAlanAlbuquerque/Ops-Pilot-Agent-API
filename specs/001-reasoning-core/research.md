# Research: Núcleo de Raciocínio do OpsPilot

**Date**: 2026-11-15  
**Feature**: [spec.md](./spec.md)

## Decisions

### Prebuilt ReAct strategy

- **Decision**: Use `createReactAgent` from `@langchain/langgraph/prebuilt` with the shared model and validated tools, as explicitly requested.
- **Rationale**: The installed API exposes the requested `llm`/`tools` interface and produces message state suitable for an observable tool-call trace.
- **Alternatives considered**: Use the newer `createAgent` from `langchain`; rejected because the latest implementation request explicitly asks for `createReactAgent`. Build the ReAct loop as a custom graph; rejected because the requested prebuilt agent is available.
- **Compatibility caveat**: The installed LangGraph version marks `createReactAgent` as deprecated in favor of `langchain`'s `createAgent`. Keep the dependency on this API localized so a later migration is contained.
- **Sources**: [LangGraph prebuilt agent API](https://reference.langchain.com/javascript/langchain-langgraph/prebuilt/createReactAgent), [LangChain agents](https://docs.langchain.com/oss/javascript/langchain/agents).

### ReAct iteration limit

- **Decision**: Use the graph's `recursionLimit: 12` safety guard and set a run-specific graph bound derived from `maxIterations`. Tool execution also checks the configured iteration budget before invoking a domain operation.
- **Rationale**: The prebuilt API exposes graph recursion control, while the tool-side guard prevents the ReAct loop from performing more operational actions than requested.
- **Alternatives considered**: Use `toolCallLimitMiddleware`; rejected because it belongs to the newer `createAgent` API, not the requested prebuilt interface. Use only a fixed recursion limit; rejected because that would ignore the run-specific setting.
- **Caveat**: Graph recursion counts graph steps rather than tool actions. Tests must exercise the installed version's graph boundary and verify that the application-side guard prevents excess operations.

### Plan-and-Execute graph and structured output

- **Decision**: Use an explicit LangGraph `StateGraph` with string plan steps, a `done` list of `[step, observation]`, and planner, executor, and replanner nodes. The executor asks the shared model to select a tool and validated arguments, then invokes that tool against the current store. The replanner returns `follow`, `adjust`, or `end` after every action.
- **Rationale**: Explicit state and conditional flow make step order, tool effects, replanning decisions, termination, the eight-step cap, and user iteration cap testable. Zod validates planner, executor, replanner, and tool input before operational effects.
- **Alternatives considered**: LangGraph orchestrator-worker for parallel work; rejected because this feature requires one sequential step at a time. Rely solely on the graph recursion limit; rejected because it does not express the business step limit.
- **Sources**: [LangGraph graph API](https://docs.langchain.com/oss/javascript/langgraph/graph-api), [control flow](https://docs.langchain.com/oss/javascript/langgraph/graph-api-control-flow), [workflows and agents](https://docs.langchain.com/oss/javascript/langgraph/workflows-agents), [Zod parsing](https://zod.dev/basics).

### Structured-output recovery for OpenRouter

- **Decision**: Explicitly use function-calling structured output as the primary mode instead of relying on the model-name heuristic. If an invocation returns an empty or unparsable result, retry the same schema and messages exactly once using JSON mode. On a second failure, throw a stage-specific error for planner, executor, or replanner. Count every attempt in `llmCalls`.
- **Rationale**: OpenRouter routes to models/providers with differing structured-output behavior. A bounded fallback allows compatible JSON-mode providers to complete the same operation without risking an unvalidated tool invocation. A final explicit failure preserves error visibility.
- **Alternatives considered**: Always use JSON mode; rejected because it is not supported by every routed model. Retry indefinitely or switch modes repeatedly; rejected because it can incur unbounded calls and costs. Execute on partially parsed output; rejected because tool arguments must pass Zod validation first.
- **Sources**: [LangChain ChatOpenAI structured-output methods](https://docs.langchain.com/oss/javascript/integrations/chat/openai), [OpenRouter provider routing](https://openrouter.ai/docs/guides/routing/provider-selection).

### Shared OpenRouter model factory

- **Decision**: Construct `ChatOpenAI` from the existing `@langchain/openai` dependency in one factory, using `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, `configuration.baseURL: "https://openrouter.ai/api/v1"`, and `temperature: 0`.
- **Rationale**: This follows the requested OpenAI-compatible OpenRouter configuration and provides one shared model configuration for both strategies. Missing variables must fail explicitly.
- **Alternatives considered**: Add `@langchain/openrouter` and construct `ChatOpenRouter`; rejected because the latest implementation request provides the `ChatOpenAI` factory example.
- **Caveat**: Temperature zero does not guarantee identical live model results. Routing may select different upstream providers unless constrained; deterministic tests must use fake models.
- **Sources**: [ChatOpenAI integration](https://docs.langchain.com/oss/javascript/integrations/chat/openai), [OpenRouter API base URL](https://openrouter.ai/docs/api-reference/overview), [OpenRouter provider routing](https://openrouter.ai/docs/guides/routing/provider-selection).

### Zod and tool schemas

- **Decision**: Define tools with LangChain's `tool` helper and Zod schemas; validate tool output/domain state before returning it. Preserve snake_case tool names.
- **Rationale**: LangChain's current tools accept Zod schemas, and the locked Zod 4.6.7 is in the range declared by the current `langchain` package. Application-side validation remains necessary even when requesting schema-constrained model output.
- **Alternatives considered**: Trust provider-side structured output without validation; rejected because provider/model support varies.
- **Sources**: [LangChain tools](https://docs.langchain.com/oss/javascript/langchain/tools), [OpenRouter tool calling](https://docs.langchain.com/oss/javascript/integrations/chat/openrouter#tool-calling), [LangChain package metadata](https://registry.npmjs.org/langchain/latest).

### JSON seed and in-memory operational state

- **Decision**: Keep the canonical fixture in `src/data/ops-seed.json`, validate it when loaded, and hydrate a fresh in-memory store for each strategy run. The fixture has six services and seven alerts (four firing, three resolved), including a firing Catalog alert. Store mutations are available to later steps in the same run but never modify the seed file. Sequelize/MySQL remains available for a later persistence phase; current strategy defaults, arena, and seed script do not connect to it.
- **Rationale**: The immediate requirement is for the model to inspect seeded services and alerts and add or resolve run-local incidents without an external database. Fresh in-memory state also keeps tests deterministic and arena strategies isolated.
- **Alternatives considered**: Connect strategies and seeding to MySQL; deferred until persistent operations are requested. Write runtime operations back into the fixture; rejected to keep the canonical seed stable and repeatable.
- **Severity note**: `sev2` has no domain mapping and remains invalid; only `low`, `medium`, `high`, and `critical` are accepted.

### Deterministic tests and trace

- **Decision**: Inject a scripted fake model and a new memory store per test. Build traces from visible agent messages and tool results; do not expose private model reasoning.
- **Rationale**: This tests tool selection, validation, ordering, and limit behavior without credentials or network. A final message state can reconstruct the trace required by the arena.
- **Alternatives considered**: Call a live model in unit tests; rejected because results and network availability are nondeterministic. Capture private chain-of-thought; rejected because the feature needs an observable operational trace, not private reasoning.
- **Sources**: [LangChain unit testing](https://docs.langchain.com/oss/javascript/langchain/test/unit-testing), [Node ESM](https://nodejs.org/api/esm.html), [Node test runner](https://nodejs.org/api/test.html), [LangChain streaming](https://docs.langchain.com/oss/javascript/langchain/streaming).

## Compatibility Notes

- The lockfile currently resolves `@langchain/core` 1.4.0, `@langchain/langgraph` 1.7.4, `@langchain/openai` 1.8.4, Sequelize 6.37.8, Zod 4.6.7, and TypeScript 7.0.2. The planning host has Node 24.15 while the project target remains Node 22 LTS.
- Add `umzug`; replace `mysql` with `mysql2`. No new package is needed for `ChatOpenAI` or the installed `createReactAgent` API. Confirm the resolved lockfile and Node 22 typecheck after manifest changes.
- The requested `createReactAgent` is deprecated in the installed LangGraph release but remains available; retain it for this implementation and isolate it in one strategy module.
