# Quickstart: Context Token Metrics

**Feature**: [spec.md](./spec.md) | **Contract**: [contracts/chat-metrics.md](./contracts/chat-metrics.md)

## 1. Automated tests (no network, no real model)

```powershell
npm run test
npm run typecheck
```

Expected: all tests pass, including:

- **`estimateTokens`**:
  - `""` gives 0, `"abc"` gives 0, `"abcd"` gives 1, and 9 characters give 2;
  - `"decisão ação"` gives 3, because it has 12 code points;
  - an emoji counts as one character.
- **`readPromptTokens`**:
  - it reads `usage_metadata.input_tokens`;
  - it falls back to `llmOutput.tokenUsage.promptTokens`;
  - a value that is missing, negative or `NaN` gives `null`.
- **Recorder**:
  - it keeps the first `handleLLMEnd` and ignores later ones;
  - a first call without usage gives `null` even when later calls report usage.
- **Strategies**, with a scripted model that reports 111 and then 222:
  - ReAct with one tool call reports `promptTokens: 111`;
  - Plan-and-Execute reports the planner's usage;
  - `llmCalls` is unchanged;
  - with `reflect: true`, `promptTokens` stays the base value.
- **Breakdown**:
  - each entry equals the estimate of its block, and `total` is the sum of the entries;
  - a turn without history or `userId` has 0 for `history` and `memories`;
  - the result is deterministic.
- **Composition**: the format functions leave the composed input byte-identical.
- **HTTP**: both fields are validated, `promptTokens: null` is accepted, and the error responses are
  unchanged.

## 2. Manual check through `/chat` (real model)

Use a scratch database: `OPSPILOT_DB=<tmp>/e2e.db npm run dev`.

```bash
curl -sS localhost:3000/chat -H "Content-Type: application/json" \
  -d '{"message":"quais alertas estão disparando?"}' | jq .metrics
# → promptTokens is a number. contextBreakdown has all six entries plus method "chars/4", and its
#   total equals the sum of the entries.
```

For a turn that uses no tools (for example "oi, tudo bem?"), compare `promptTokens` with
`contextBreakdown.total`. The gap between them is the chars/4 error (SC-007).

## 3. Long conversation (30 turns)

```bash
bash scripts/conversa-longa.sh | tee <tmp>/conversa.log
# → 30 "turno NN" lines, each with promptTokens=<n> and ctx≈<n>
```

Expected:

- `promptTokens` grows over the first turns, while the history fills up;
- it levels off once the history reaches its 12-message cap (feature 009);
- no turn fails.

## Verified results (2026-11-29)

- **Automated**:
  - 192/192 tests pass: the 161 existing ones plus 31 new, with 0 skipped.
  - The typecheck is clean.
  - The `data/opspilot.db` fingerprint was `0fc4b3c25b19` before and after.
- **`/chat` with the real model**, on a scratch database (OpenRouter, free model):

  | Turn | Strategy | `llmCalls` | `promptTokens` (real) | `contextBreakdown.total` (estimate) |
  | --- | --- | --- | --- | --- |
  | "oi, tudo bem? …", no tools | react | 1 | 1236 | 1133 (instructions 80, tools 1039, message 14) |
  | "quais alertas estão disparando?", tool turn | react | 2 | 1525 | 1126 |
  | follow-up in the same conversation | react | 2 | 1590 | 1228 (history 101) |
  | the same message as row 1, with `reflect: true` | react | 2 | 1532 | 1133 |

  - **First-call semantics hold.**
    - The tool turn (1525) is not inflated by its tool result. It is within 7 tokens of the
      no-tool turn in row 4, and that difference matches their 7-token message difference.
    - With reflection, the critic's call adds 1 to `llmCalls` but not to `promptTokens`.
  - **The real count varies between identical requests.** Rows 1 and 4 send the same context but
    gave 1236 and 1532. The other three rows fit the 1532 level, which points to OpenRouter routing
    the free model to providers with different chat templates and tokenizers. This is expected for
    a provider-reported count, and it is why the estimate is never adjusted to match (FR-008).
  - **SC-007**: on the 1236 provider, chars/4 underestimates the no-tool turn by about 8%
    (1133 vs. 1236).
  - The `history` entry grew by 101 estimated tokens, and the real count grew by 65.
- **Plan-and-Execute: an intermittent planner failure, most likely pre-existing.**
  - 2 of 4 turns failed with `TypeError: Cannot read properties of undefined (reading 'steps')` in
    the planner. The other 2 answered normally.
  - Probable cause: when the model replies without calling the structured-output function,
    LangChain's `functionCalling` parser returns `undefined` instead of throwing.
    `invokeStructuredOutput` then never falls back to `jsonMode`.
  - The usage recorder only observes callbacks and cannot change outputs.
  - Not yet confirmed: the direct probe without callbacks hit the rate limit. This is left for a
    separate fix.
- **Not run: the 30-turn script.**
  - `jq`, which the script requires, is not installed on this machine.
  - OpenRouter then answered `429 free-models-per-day` for the rest of the day.
  - Pending: install `jq`, then run `bash scripts/conversa-longa.sh` once the quota resets.
