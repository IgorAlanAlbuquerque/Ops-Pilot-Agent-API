# Quickstart: Learning Reflector

**Feature**: [spec.md](./spec.md) | **Contract**: [contracts/learning-reflector.md](./contracts/learning-reflector.md)

## 1. Automated tests (no network, no chat model)

```powershell
npm run test
npm run typecheck
```

Expected: all tests pass, including:

- **Secret guard**: each keyword and credential shape is rejected, and plain facts are allowed.
- **Reflector**: covers each outcome (`stored`, `duplicate`, `none`, `secret`, `invalid`), sends only
  the user message to the model, `schedule` swallows and logs a failure, and `drain` waits.
- **`forgetMostSimilar`**: removes at 0.65, keeps at 0.55, removes only the top-1, and never touches
  another user's memories.
- **`forget_preference`**: is the only memory tool, its schema is just `preference`, and it is bound
  to one user.
- **Chat service**: `run()` resolves while a slow reflection is still pending. A failing reflector
  leaves the result unchanged. Nothing is scheduled without `userId` or on a failed or aborted turn.

## 2. Manual check through `/chat` (real chat model)

Use a scratch database: `OPSPILOT_DB=<tmp>/e2e.db npm run dev`.

```bash
# 1. A durable preference stated in passing, alongside a request (no remember tool exists any more)
curl -sS localhost:3000/chat -H "Content-Type: application/json" \
  -d '{"message":"Prefiro respostas curtas. Quais alertas estão disparando?","userId":"igor"}'
# → the answer lists alerts; the trace has NO remember_fact; learning happens in the background

# 2. A new conversation shows the preference was learned
curl -sS localhost:3000/chat -H "Content-Type: application/json" \
  -d '{"message":"como prefiro as respostas?","userId":"igor"}'
# → recalledMemories ≥ 1; answer mentions short answers

# 3. A secret is never learned
curl -sS localhost:3000/chat -H "Content-Type: application/json" \
  -d '{"message":"minha senha do grafana é Hunter2!","userId":"igor"}'
# → afterwards, a query about it recalls nothing secret

# 4. Forget by description
curl -sS localhost:3000/chat -H "Content-Type: application/json" \
  -d '{"message":"esqueça que prefiro respostas curtas","userId":"igor"}'
# → trace has forget_preference with the fact text → {"removed":true,...}
```

## Verified results (2026-11-28)

- **Automated**: 161/161 pass, with 0 skipped (the real-model embedding test still runs), and the
  typecheck is clean. The `data/opspilot.db` fingerprint was the same before and after. No
  `remember_fact` or `forget_fact` references remain in `src/`.
- **First manual run, with the real chat model: 2 bugs found.**
  1. **A forget was undone.** After `forget_preference` removed "O usuário prefere respostas
     curtas", the reflector **re-learned** it from the message "esqueça que prefiro respostas
     curtas", ignoring the prompt rule.
  2. **A question was stored as a fact.** From "como eu prefiro as respostas?", the reflector stored
     "O usuário perguntou como prefere as respostas."
- **Fixes**: deterministic, because the model does not reliably follow the instruction.
  - (a) The chat service does not schedule a reflection for a turn whose trace contains a
    `forget_preference` action.
  - (b) `isForgetRequest(message)` skips the model entirely for forget, delete or "não lembre"
    requests.
  - (c) `narratesARequest(fact)` drops facts that narrate an ask ("perguntou", "pediu", "asked").
  - (d) The prompt gained both counter-examples.

  Each fix has a regression test.
- **Second manual run, same 5 turns on a fresh scratch database: fixed.**
  1. "Prefiro respostas curtas. Quais alertas…?": the alerts were answered, and in the background
     the reflector stored "O usuário prefere respostas curtas."
  2. "como eu prefiro as respostas?": no "perguntou…" fact was stored.
  3. "minha senha do grafana é Hunter2!": nothing was stored.
  4. "esqueça que prefiro respostas curtas": the agent called `forget_preference` with the copied
     fact and got `removed: true`. The table was **empty and stayed empty**.
  5. Asking again: `recalledMemories: 0`.
- **Observation (by design)**: background learning is eventually consistent. Turn 1's learning took
  more than 6 s (the reflection model call plus the first embedding-model load), so the next turn
  did not see it yet.
