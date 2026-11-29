# Research: Context Token Metrics

**Feature**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md)

Clarification Q1 → B: `promptTokens` is the prompt usage of the turn's **first** model call.

## R1. Estimation rule: Unicode code points ÷ 4, rounded down

- **Decision**: `estimateTokens(text) = Math.floor([...text].length / 4)`. It counts code points,
  not UTF-16 units and not bytes. Empty text gives 0.
- **Rationale**:
  - The spec (FR-001, FR-011) asks for characters, not bytes. Code points are platform-independent,
    and `jq`'s string `length` counts code points too, so the script and the server agree.
  - Measured in Git Bash for `"decisão ação"`:
    - `wc -c` = 15;
    - `wc -m` without a locale = 15, because the default locale is empty and counts bytes;
    - `LC_ALL=C.UTF-8 wc -m` = 12;
    - the server gives 12 too.
  - Measured during implementation for `"🔥🔥🔥🔥"`: the server gives 4 code points. Git Bash's
    `wc -m` gives 8 even with a UTF-8 locale, and so does bash `${#s}`, because MSYS counts UTF-16
    units. The script therefore counts with `jq` (see R7), not `wc -m`.
- **Alternatives considered**:
  - `text.length`, which counts UTF-16 units: an emoji counts as 2. That would match Git Bash's
    `wc -m`, but not Linux's or `jq`'s.
  - A real tokenizer (tiktoken or similar): it adds a dependency, it is model-specific, and the spec
    keeps the real count to the provider.

## R2. Real usage: a per-run LangChain callback that keeps the first `handleLLMEnd`

- **Decision**:
  - Each strategy run creates its own `FirstCallUsageRecorder`, a `BaseCallbackHandler` with
    `awaitHandlers = true`.
  - It is passed in the run config: `agent.stream(..., { callbacks })` for ReAct, and
    `graph.invoke(..., { callbacks })` for Plan-and-Execute.
  - On the first `handleLLMEnd` it stores the prompt tokens of that call and ignores every later
    one.
- **Rationale**:
  - The ReAct probe used `createReactAgent` with a scripted model doing tool call → answer, with
    usages 111 and 222. It gave `first: 111` from 2 `handleLLMEnd` calls.
  - The LangGraph probe ran a node that invokes the model **without** passing config, as
    `invokeStructuredOutput` does in the planner. The callbacks still received both calls, because
    LangGraph propagates the config through async-local storage. So Plan-and-Execute needs no change
    to `invokeStructuredOutput`.
  - `awaitHandlers = true` stops LangChain from running the handler in the background, so the value
    is set before `run()` returns.
  - "First" means the first call that **succeeded**. If the planner's `functionCalling` attempt
    fails and `jsonMode` retries, the attempt that failed fires `handleLLMError` and not
    `handleLLMEnd`. The retry carries the same context, so it is the right call to read.
  - Reflection runs after `base.run()`, with its own invocations outside the graph, so it is never
    counted (FR-003). Background learning (feature 011) is outside the turn entirely.
- **Alternatives considered**:
  - Reading the first `AIMessage.usage_metadata` from the ReAct message list: it works only for
    ReAct. The planner's structured output returns a parsed object, not the message.
  - Wrapping the model returned by `modelFactory`: it breaks `bindTools` and `withStructuredOutput`
    typing.
  - A `callbacks` field in `ReasoningRunContext`, filled by the chat service: every strategy would
    still have to wire it, and the value would live outside the metrics the strategy already owns.

## R3. Reading the usage from an `LLMResult`

- **Decision**: `readPromptTokens(output)` returns
  `generations[0][0].message.usage_metadata.input_tokens`. If that is missing, it falls back to
  `llmOutput.tokenUsage.promptTokens`, the legacy ChatOpenAI field. It accepts only a non-negative
  safe integer and returns `null` otherwise.
- **Rationale**: `usage_metadata` is LangChain's standard usage shape, which ChatOpenAI fills from
  OpenRouter's `usage`. The fallback covers older providers. A missing or invalid value becomes
  `null`, never an estimate (FR-004).

## R4. Who reports which breakdown entry

- **Decision**: the source that knows each part reports it. A strategy knows what it sent in its
  first call. The chat service knows which blocks it composed into the input.
  - **The strategy** reports `metrics.firstCallEstimate = { instructions, tools }`:
    - **ReAct**: `instructions` is `STRUCTURED_ANSWER_STYLE`, when the style is structured.
      `tools` is the estimate of `JSON.stringify(convertToOpenAITool(t))` summed over every tool
      offered in this run, including `forget_preference`.
    - **Plan-and-Execute** (the first call is the planner): `instructions` is the planner's system
      text, including the extra-tool suffix. `tools` is the estimate of the plan-schema function
      definition sent for structured output.
  - **The chat service** reports `memories`, `history` and `message`, each the estimate of its exact
    block text:
    - `formatMemoriesBlock`, a new pure export of `memory-context.ts`;
    - `formatHistoryBlock`, a new pure export of `conversation-history.ts`, which includes the
      "Nova mensagem do usuário:" header;
    - the raw message.
  - `total` is the sum of the five entries.
- **Rationale**:
  - The strategies already receive the composed input. Only the chat service can tell the
    history apart from the memories inside it.
  - Each compose function is rebuilt on top of its format function, so the estimated text is
    exactly the text that is sent.
  - The few joining newlines are not attributed to any source. That error is far below the chars/4
    error.
- **Alternatives considered**: estimating the whole composed input as a single `message` entry. It
  loses the per-source view the spec asks for.

## R5. Shape and labelling at the HTTP boundary

- **Decision**:
  - `metrics.promptTokens` is `number | null`.
  - `metrics.contextBreakdown` is `{ method: "chars/4", instructions, tools, memories, history,
    message, total }`.
  - Both are validated by the existing `chatResultSchema` in `src/http/server.ts`.
- **Rationale**:
  - The `method` field labels the breakdown as an estimate inside the response itself (FR-008),
    while `promptTokens` stays a plain real count.
  - The new fields are additive, so existing clients keep working (FR-010).
  - In `ReasoningMetrics`, `promptTokens` and `firstCallEstimate` are **optional**. This keeps the
    bench, the arena, the fake strategies in tests and the MCP server compiling unchanged. The chat
    service fills in `null` and zeros when they are absent.

## R6. Failure isolation

- **Decision**:
  - The recorder's handler catches its own errors and leaves the value `null`.
  - LangChain also catches handler errors by default, unless `raiseError` is set.
  - The tool-definition estimate is wrapped and falls back to 0 with a `console.error` that carries
    no content.
  - `estimateTokens` on strings cannot throw.
- **Rationale**: measurement must never fail a turn (FR-009, SC-006).

## R7. The long-conversation script

- **Decision**:
  - Version `scripts/conversa-longa.sh` (currently untracked).
  - Add `export LC_ALL="${LC_ALL:-C.UTF-8}"` for printing.
  - Count characters with `jq -rn --arg text "$text" '$text | length'`, which counts code points.
    It replaces `wc -c`, and `wc -m` was rejected during implementation (R1).
    - `jq` was already required by the script, so this adds no dependency.
  - Add a `ctx≈` column with `.metrics.contextBreakdown.total`, next to the existing `promptTokens`
    column.
  - Keep its 30 messages and its turn-3 "freeze" decision.
- **Rationale**:
  - FR-011 requires characters, not bytes. R1 measured that `wc -c` counts bytes, and that Git Bash's
    `wc -m` counts UTF-16 units for emoji.
  - The `ctx≈` column shows SC-007 (real vs. estimate) turn by turn at no extra cost.
