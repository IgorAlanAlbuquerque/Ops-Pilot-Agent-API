# Contract: `/chat` with Persistent Conversation

**Feature**: [../spec.md](../spec.md) | **Data model**: [../data-model.md](../data-model.md) |
**Extends**: [004 chat-http](../../004-chat-http-api/contracts/chat-http.md)

## 1. Request: `POST /chat` (`Content-Type: application/json`)

```text
{
  message: string            // required, trimmed, non-empty (unchanged)
  strategy?: string          // default "react" (unchanged)
  reflect?: boolean          // default false (unchanged)
  conversationId?: string    // NEW: optional UUID returned by an earlier response
}
```

## 2. Successful response: 200

```text
{
  conversationId: string,    // NEW: always present; new or echoed
  answer: string,            // unchanged
  trace: TraceEvent[],       // unchanged
  metrics: {
    llmCalls: number,        // unchanged
    latencyMs: number,       // unchanged
    historyMessages: number  // NEW: earlier messages given as context, 0–12
  }
}
```

## 3. Errors

| Case | Status | Body |
|---|---|---|
| Malformed body or invalid `conversationId` (not a UUID) | 400 | `{ "issues": [...] }` (unchanged shape) |
| Unknown `conversationId` | **404** (NEW) | `{ "error": "Conversation not found", "conversationId": "<id>" }` |
| Unknown strategy | 422 | unchanged |
| Deadline exceeded | 504 | unchanged; **the turn is not stored** |
| Other failure | 500 | unchanged; the turn is not stored |

## 4. History semantics

- With no `conversationId`, a new conversation is created and `historyMessages` is 0. The message
  reaches the strategy **unchanged**.
- With an existing `conversationId`, up to the 12 most recent stored messages are composed into the
  strategy input, oldest first:

  ```text
  Histórico recente da conversa (do mais antigo para o mais recente):
  Usuário: <message>
  Assistente: <answer>
  …

  Nova mensagem do usuário:
  <message>
  ```

- After a 200 response, the user message and the final answer are stored together. Nothing is stored
  for 4xx, 5xx or 504.

## 5. Module interfaces

```text
src/models/conversation-store.ts
  ConversationRole = "user" | "assistant"
  ConversationMessage { id, conversationId, role, content, createdAt }
  ConversationStore { create(), exists(id), append(id, ...messages), lastMessages(id, limit), close() }

src/store/sqlite-conversation-store.ts
  class SqliteConversationStore implements ConversationStore   // path: OPSPILOT_DB | data/opspilot.db | ":memory:"

src/agents/conversation-history.ts
  composeInputWithHistory(message, history): string             // pure
  withConversationHistory(strategy, history): ReasoningStrategy // decorator

src/services/chat.ts
  HISTORY_LIMIT = 12
  class ConversationNotFoundError extends Error { conversationId }
  ChatRequest { message, strategy, reflect, conversationId? }
  ChatResult = ReasoningResult & { conversationId, metrics: { llmCalls, latencyMs, historyMessages } }
  createChatService({ strategies, conversations, reflectionOptions? }): { run(request, { signal? }) }
```
