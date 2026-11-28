# Research: Chat HTTP API

## Decision: Preserve Model/Service/Controller boundaries

- **Rationale**: The project constitution requires explicit layers. The strategy catalog belongs under agents, selection and Reflection composition belong in a chat service, and parsing/status mapping belong in the HTTP controller.
- **Alternatives considered**: Putting lookup and strategy orchestration entirely inside the route would make the controller responsible for domain workflow and harder to test independently.

## Decision: Reuse the installed Express and Zod dependencies

- **Rationale**: Both are already project dependencies and match the constitution's HTTP and boundary-validation requirements.
- **Alternatives considered**: Adding a second HTTP framework or a new validation library would duplicate existing capabilities and increase setup surface.

## Decision: Build an injectable Express application and keep listening in the entrypoint

- **Rationale**: `src/index.ts` is the current `npm run dev` entrypoint, while an exported app factory lets tests invoke the real middleware and route without opening a production listener or initializing MySQL. Keep the runtime store alive for the lifetime of the listener; the existing `withRuntimeOpsStore` helper closes its connection when its callback resolves.
- **Alternatives considered**: Starting the listener as an import side effect would make integration tests harder to isolate. Reusing the runtime-store callback and returning immediately after `listen` would close the database connection while requests may still be running.

## Decision: Validate request shape before strategy lookup and distinguish HTTP failures

- **Rationale**: Zod handles field-level request validation and supplies the `issues` payload. Resolve strategy names separately so an otherwise valid unknown name maps to 422 rather than 400. Normalize malformed JSON parser errors into the same client-error envelope rather than exposing Express's default HTML response.
- **Alternatives considered**: Putting registered strategy names in the request schema would conflate structural validation with catalog resolution and make the required 422 behavior less direct.

## Decision: Validate strategy results before serializing HTTP success

- **Rationale**: The project constitution requires Zod validation at HTTP boundaries. Validate the answer, typed trace events, and metrics before returning 200; malformed strategy output is an internal failure and must not be presented as a successful response.
- **Alternatives considered**: Trusting the TypeScript return type alone would not validate runtime values from strategies.

## Decision: Use a request-level deadline with one response owner

- **Rationale**: Race strategy execution against an explicit timeout, clear the timer when either settles, and let the route send only the winning outcome. This supports a short injected timeout in tests and avoids sending a second response when execution finishes after 504.
- **Alternatives considered**: Relying on generic server socket timeouts does not reliably produce the specified JSON 504 response. Waiting indefinitely violates the request contract.
- **Known limitation**: `ReasoningStrategy.run` currently has no cancellation signal. A timeout can stop the HTTP handler from returning a late result, but cannot guarantee that an in-flight model request or operational tool call stops. Adding cancellation would require a separate cross-cutting change to strategy and tool execution and is outside this endpoint contract.

## Decision: Use existing strategy defaults and injection seams

- **Rationale**: Existing implementations expose `react` and `plan-and-execute`, accept an `OpsStore`, and allow model factories to be injected. Use the existing arena default of 10 iterations for the request; Plan-and-Execute already enforces its own eight-step cap. Inject base strategies and the Reflection model factory in tests so no OpenRouter call is made.
- **Alternatives considered**: Adding a new request field for iteration limits changes the specified body. Hard-coding test-only behavior in production strategies would weaken the existing dependency-injection pattern.

## Decision: Use Node's built-in HTTP client primitives in integration tests

- **Rationale**: The repository already uses `node:test`, and Node 22 supplies an HTTP server and `fetch`. An ephemeral listener exercises JSON parsing, routing, status codes, and response serialization without adding dependencies.
- **Alternatives considered**: A third-party HTTP test client is not necessary for this single route and would add a dependency solely for test transport.
