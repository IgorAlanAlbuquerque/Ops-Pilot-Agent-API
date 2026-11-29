# Implementation Plan: Persistent Conversation

**Branch**: `009-persistent-conversation` | **Date**: 2026-11-28 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/009-persistent-conversation/spec.md`

**Note**: This template is filled in by the `/speckit-plan` command; its definition describes the execution workflow.

## Summary

Make `/chat` conversational.

- **Store**: a new `ConversationStore` contract (`create`, `exists`, `append`, `lastMessages`) with a
  `SqliteConversationStore` built like `SqliteOpsStore`:
  - idempotent DDL for the `conversations` and `messages` tables;
  - a `CHECK` on the role and a foreign key to the conversation;
  - prepared statements, and transactional appends.
- **Request**: `/chat` gains an optional `conversationId` (UUID).
- **Chat service**: it resolves or creates the conversation, then loads the 12 most recent messages.
  It wraps the chosen strategy with a pure decorator, `withConversationHistory`, which composes the
  history into the input text, so no strategy changes.
- **After a successful turn**: the user message and the final answer are stored together. The
  response returns `conversationId` and `metrics.historyMessages`.
- **Timeouts**: an `AbortSignal` from the HTTP deadline prevents a timed-out turn from being stored
  later.
- **Tests**: everything runs on `:memory:` with fake strategies.

## Technical Context

**Language/Version**: TypeScript ESM, `strict: true`, Node.js 22 LTS (verified on 24.15)

**Primary Dependencies**: Existing Express, Zod (`z.uuid()`), `node:sqlite`, LangChain/LangGraph
strategies (unchanged). No new packages.

**Storage**: SQLite. New tables `conversations` and `messages` live in the same database as the
operations data (`OPSPILOT_DB`, default `data/opspilot.db`), through a second connection. Tests use
`:memory:`.

**Testing**: `node:test` via `tsx`. The store, composition and chat service tests use `:memory:` and
fake strategies; HTTP tests reuse the existing `server.test.ts` harness.

**Target Platform**: The existing Node.js HTTP service (Windows and Linux)

**Project Type**: The existing single Node.js project

**Performance Goals**: History loading is one indexed query returning at most 12 rows. Prompt growth
is bounded by 12 messages (SC-002).

**Constraints**:

- Strategies and reflection are not modified (FR-006).
- Failed or timed-out turns are never stored (FR-007).
- Existing response fields are unchanged (FR-010).
- Prepared statements and idempotent DDL only.
- No `.env` reads.

**Scale/Scope**:

- **New**: 3 modules (contract, SQLite store, history decorator) and 3 test files.
- **Changed**: `chat.ts`, `server.ts`, `index.ts`, and `server.test.ts`.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Gate | Result |
|---|---|---|
| I. Explicit layers and boundary validation | Model (`ConversationStore` contract) → Store (`SqliteConversationStore`) → Service (chat service orchestrates) → Controller (HTTP validates `conversationId` with Zod, maps errors). The decorator is pure composition in the agents layer | ✅ PASS |
| II. Explicit errors, side effects at the edges | `ConversationNotFoundError` is a domain error mapped to 404 at the edge. Formatting the history is a pure function. Database I/O lives in the store and is injected into the chat service | ✅ PASS |
| III. Tests and types are part of delivery | New tests for the store, the composition, the chat service and HTTP. `npm run test` and `npm run typecheck` stay green | ✅ PASS (planned) |
| IV. Security by default | No secrets. Conversation content is operational chat, not production data copied into fixtures. Tests use synthetic messages | ✅ PASS |
| V. Specs and controlled changes | spec → plan → tasks → implement in `specs/009-persistent-conversation/`. The change is additive and bounded | ✅ PASS |
| Stack: SQLite rules | Idempotent `CREATE … IF NOT EXISTS`, prepared statements, no concatenated SQL, `data/` stays ignored | ✅ PASS |

**Post-design re-check (after Phase 1)**: ✅ PASS.

- **Known limitation** (research R4): Plan-and-Execute's `sev<N>` guard scans the whole composed
  input, so an earlier message mentioning "sev2" can block a later `open_incident` in that
  conversation. Fixing it needs a strategy change, which FR-006 excludes. It is documented and
  deferred.
- There are no constitution violations, so Complexity Tracking is empty.

## Project Structure

### Documentation (this feature)

```text
specs/009-persistent-conversation/
├── plan.md                        # This file
├── research.md                    # Phase 0: R1–R8
├── data-model.md                  # Phase 1: Conversation, Message, store contract, window, lifecycle
├── quickstart.md                  # Phase 1: validation guide
├── contracts/
│   └── chat-conversation.md       # Phase 1: /chat request/response/errors + module interfaces
├── checklists/
│   └── requirements.md            # Spec quality checklist (16/16)
└── tasks.md                       # Phase 2 (/speckit-tasks; not created here)
```

### Source Code (repository root)

```text
src/
├── models/
│   └── conversation-store.ts              # NEW: ConversationRole, ConversationMessage, ConversationStore, Zod message schema
├── store/
│   ├── sqlite-conversation-store.ts       # NEW: SqliteConversationStore (DDL, prepared statements, transactions)
│   └── sqlite-conversation-store.test.ts  # NEW: :memory: + file reopen tests
├── agents/
│   ├── conversation-history.ts            # NEW: composeInputWithHistory (pure) + withConversationHistory (decorator)
│   └── conversation-history.test.ts       # NEW
├── services/
│   ├── chat.ts                            # CHANGED: conversations dependency, HISTORY_LIMIT, ConversationNotFoundError,
│   │                                      #          conversationId + historyMessages, signal-guarded append
│   └── chat.test.ts                       # NEW: fake strategy + :memory: store
├── http/
│   ├── server.ts                          # CHANGED: conversationId in request/response schemas, 404 mapping,
│   │                                      #          AbortSignal passed from the deadline
│   └── server.test.ts                     # CHANGED: existing tests get a :memory: store; new continuity/404/400/timeout tests
└── index.ts                               # CHANGED: create SqliteConversationStore, pass it in, close it on shutdown
```

**Structure Decision**: The feature stays in the existing single project and follows the established
model → store → service → controller layering. The history decorator sits next to `reflection.ts`,
the other strategy decorator.

## Complexity Tracking

No constitution violations; nothing to justify.
