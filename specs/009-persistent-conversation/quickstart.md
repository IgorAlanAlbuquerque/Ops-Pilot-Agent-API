# Quickstart: Persistent Conversation

**Feature**: [spec.md](./spec.md) | **Contract**: [contracts/chat-conversation.md](./contracts/chat-conversation.md)

## 1. Automated tests (no model, no network)

```powershell
npm run test
npm run typecheck
```

Expected: the full suite passes, including the new store, composition and chat service tests and the
extended `/chat` HTTP tests. They all use `:memory:` and fake strategies; `data/opspilot.db` is never
modified.

## 2. Manual end-to-end check (uses the model)

```powershell
npm run dev
```

In another terminal (Git Bash; note the `Content-Type` header):

```bash
# Turn 1: no id, so a new conversation starts
curl -sS localhost:3000/chat -H "Content-Type: application/json" \
  -d '{"message":"Quais alertas estão disparando no checkout?"}'
# → note "conversationId" and "metrics.historyMessages": 0

# Turn 2: follow-up using the id
curl -sS localhost:3000/chat -H "Content-Type: application/json" \
  -d '{"message":"Abra um incidente medium para esse alerta.","conversationId":"<id from turn 1>"}'
# → same conversationId, historyMessages: 2, and the agent resolves "esse alerta" from turn 1
```

Expected errors:

- `conversationId` that is not a UUID → 400 `issues`.
- A valid UUID that was never issued → 404 `{"error":"Conversation not found", ...}`.

## 3. Restart check

Stop the API, run `npm run dev` again, and send a third turn with the same `conversationId`. The
expected result is `historyMessages: 4`: the earlier exchanges survived the restart.

## Verified results (2026-11-28)

- **Automated**: 114/114 tests pass (95 existing + 19 new); typecheck is clean. `react.ts`,
  `plan-and-execute.ts` and `reflection.ts` are unchanged (FR-006). The `data/opspilot.db` fingerprint
  was the same before and after.
- **Manual, real model**, against a scratch `OPSPILOT_DB` so the local database was not touched:
  - **Turn 1, no id**: a new `conversationId`, `historyMessages: 0`. The agent called `list_alerts`
    and found `alert-checkout-errors`.
  - **Turn 2, same id** ("Abra um incidente medium para esse alerta."): `historyMessages: 2`. The
    agent resolved "esse alerta" from the history and called `open_incident` with the alert's title
    and `svc-checkout`, without listing alerts again.
  - **API restarted on the same database. Turn 3** ("Qual o ID do incidente que você abriu?"):
    `historyMessages: 4`, and the answer gave the incident id created in turn 2.
  - `conversationId: "abc"` returned 400; a UUID that was never issued returned 404
    `Conversation not found`.
  - **Stored rows**: 1 conversation with 6 messages (user/assistant × 3) in order. The 400 and 404
    attempts stored nothing.
