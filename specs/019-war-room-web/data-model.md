# Phase 1 Data Model: War Room Web

## ApiConfiguration

- `baseUrl`: normalized origin plus `/opspilot/`
- `configuredAt`: optional local timestamp
- Validation: valid HTTP(S) URL, no embedded credentials or fragments
- Persistence: browser local storage

## Conversation

- `messages`: ordered chat messages
- `pendingRequest`: whether a chat call is active
- `error`: latest API/network error
- State transitions: `idle -> sending -> success/error`

## ChatMessage

- `id`: client-generated identifier
- `role`: `user` or `assistant`
- `content`: submitted text or API answer
- `conversationId`: server conversation ID when returned
- `trace`: ordered trace events
- `pendingDecision`: optional 202 card state

## TraceEvent

The UI models the existing server variants: `thought`, `action`, `observation`, `plan`, `critique`, `answer`, `summarize`, `route`, and `fallback`. Each known event includes `node`. Unknown event shapes use a safe generic view and never inject HTML.

## PendingDecision

- `requestId`: client or server identifier
- `status`: `pending`, `approved`, or `denied`
- `prompt`: review prompt
- State transitions: `pending -> approved` or `pending -> denied`; terminal states cannot transition again.

## Validation Rules

- Reject empty or whitespace-only chat input.
- Reject API URLs that are not valid HTTP(S) origins.
- Reject URLs containing credentials or fragments.
- Reject malformed chat responses at the browser adapter boundary.
- Render API text as text, never as HTML.
