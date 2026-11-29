# Implementation Plan: Semantic Memory

**Branch**: `010-semantic-memory` | **Date**: 2026-11-28 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/010-semantic-memory/spec.md`

**Note**: This template is filled in by the `/speckit-plan` command; its definition describes the execution workflow.

## Summary

Add per-user semantic memory to OpsPilot.

- **Embeddings**: `src/memory/embeddings.ts` is a lazy singleton over `@huggingface/transformers`
  (`Xenova/all-MiniLM-L6-v2`, fp32, `pooling: "mean"`, `normalize: true`).
  - It produces 384-dimension normalized vectors, cached in `data/models`.
  - It forces IPv4 first so the first download also works on networks without IPv6.
- **Store**: `src/memory/memory-store.ts` stores facts in a `memories` table
  (`id, user_id, fact, embedding BLOB, created_at`). It has three operations:
  - `remember` skips a fact with a dot product > 0.92 to an existing one of the same user;
  - `recall` returns the top 3 with a score of at least 0.3;
  - `forget` only removes the owner's memory.
- **`/chat`**: gains `userId`.
  - The chat service recalls memories for the message and composes them before the conversation
    history, using a decorator.
  - It offers `remember_fact` and `forget_fact`, bound to that user, through a new **generic**
    per-run `extraTools` context that both strategies accept.
  - The response reports `metrics.recalledMemories`.
- **Failure handling**: if embedding fails, the turn still answers without memory.
- **Tests**: a deterministic fake embedder for everything else, and one real-model test showing
  recall with zero shared words.

## Technical Context

**Language/Version**: TypeScript ESM, `strict: true`, Node.js 22 LTS (verified on 24.15, Windows)

**Primary Dependencies**:

- **New**: `@huggingface/transformers@^4.3.2`, which brings `onnxruntime-node` and `sharp`.
- **Existing**: Zod, `@langchain/core/tools`, `node:sqlite`, Express.

**Storage**:

- SQLite table `memories` in the same `OPSPILOT_DB` (default `data/opspilot.db`); tests use
  `:memory:`.
- Model cache in `data/models` (90 MB, ignored by git).

**Testing**: `node:test` via `tsx`.

- A fake embedder covers the store, tools, composition, chat, strategies and HTTP tests.
- One real-model test (`embeddings.test.ts`) skips with an explicit reason when the model is
  unavailable or when `OPSPILOT_SKIP_MODEL_TESTS=1`.

**Target Platform**: The existing Node.js HTTP service on Windows and Linux

**Project Type**: The existing single Node.js project

**Performance Goals**: Measured: one embedding takes about 7–9 ms, and a model load takes 0.3–3 s
warm or about 6 s on first download. Recall is one indexed scan per user plus dot products, well
under SC-006's 1 s.

**Constraints**:

- Thresholds 0.92 (strictly greater) / 0.3 (inclusive) / top 3.
- Memory is strictly isolated per user.
- The tools cannot choose the `userId`.
- No memory-specific code in the strategies.
- Requests without `userId` are unchanged.
- No external embedding service; no `.env` reads.
- The ONNX runtime is not loaded unless an embedding is actually needed.

**Scale/Scope**:

- **New**: 5 modules (`embeddings`, `fake-embedder`, `memory-store`, `memory-tools`,
  `memory-context`) and their tests.
- **Changed**: `types.ts`, `react.ts`, `plan-and-execute.ts`, `reflection.ts`,
  `conversation-history.ts`, `chat.ts`, `server.ts`, `index.ts`, and the related tests.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Gate | Result |
|---|---|---|
| I. Explicit layers and boundary validation | `userId` is validated with Zod at the HTTP edge. Tool inputs (`fact`, `memoryId`) are validated with Zod. The store owns persistence and the chat service orchestrates. The decorators are pure composition | ✅ PASS |
| II. Explicit errors, side effects at the edges | The embedder is an injected dependency. Recall failure is logged and degrades to no memory. Tool failures are returned as observations. Composition is pure | ✅ PASS |
| III. Tests and types are part of delivery | Store, tools, composition, chat, strategies and HTTP tests use the fake embedder. One semantic test uses the real model | ✅ PASS (planned) |
| IV. Security by default | No secrets, and the model is public. User facts stay local in the ignored `data/`. **`userId` is unauthenticated**, a known privacy limitation recorded in the spec Assumptions | ✅ PASS (limitation documented) |
| V. Specs and controlled changes | spec → clarify (Q1 → A) → plan → tasks → implement in `specs/010-semantic-memory/` | ✅ PASS |
| Stack: SQLite rules | Idempotent DDL, prepared statements, `CHECK` constraints, `data/` stays ignored | ✅ PASS |
| Stack and commands | **New dependency** `@huggingface/transformers`, not listed in "Stack e comandos". **Layout**: `src/memory/` puts the contract and the SQLite implementation together, as the request asked, instead of the `models/` + `store/` split | ⚠️ JUSTIFIED (see Complexity Tracking); constitution amendment is a follow-up |

**Post-design re-check (after Phase 1)**: ✅ PASS, with the two justified items below.

- The strategy change is a generic `extraTools` context and is not memory-specific (spec FR-007).
- Isolation is enforced by binding the tools to the `userId` on the server (FR-013).
- **Recorded limitation**: the English-centric model gives Portuguese paraphrases scores around
  0.30–0.47 (research R2).

## Project Structure

### Documentation (this feature)

```text
specs/010-semantic-memory/
├── plan.md                     # This file
├── research.md                 # Phase 0: R1–R10 (measured on the real model)
├── data-model.md               # Phase 1: Memory, Embedder, MemoryStore, tools, prompt block
├── quickstart.md               # Phase 1: validation guide
├── contracts/
│   └── chat-memory.md          # Phase 1: /chat userId + metric, tools, extension point, modules
├── checklists/
│   └── requirements.md         # Spec quality checklist (16/16)
└── tasks.md                    # Phase 2 (/speckit-tasks; not created here)
```

### Source Code (repository root)

```text
src/
├── memory/
│   ├── embeddings.ts              # NEW: Embedder, getEmbedder() lazy singleton (dynamic import, ipv4first, data/models)
│   ├── embeddings.test.ts         # NEW: real-model semantic test (skips with reason if unavailable)
│   ├── fake-embedder.ts           # NEW: deterministic test embedder
│   ├── memory-store.ts            # NEW: MemoryStore + SqliteMemoryStore (memories table, dedup/recall/forget)
│   ├── memory-store.test.ts       # NEW
│   ├── memory-tools.ts            # NEW: remember_fact / forget_fact bound to userId
│   └── memory-tools.test.ts       # NEW
├── agents/
│   ├── types.ts                   # CHANGED: ReasoningRunContext { extraTools }; run(input, context?)
│   ├── react.ts                   # CHANGED: append context.extraTools
│   ├── plan-and-execute.ts        # CHANGED: dynamic executor enum + dispatch for extra tools
│   ├── reflection.ts              # CHANGED: forward context
│   ├── conversation-history.ts    # CHANGED: forward context
│   ├── memory-context.ts          # NEW: composeInputWithMemories (pure) + withRecalledMemories
│   ├── memory-context.test.ts     # NEW
│   └── strategies.test.ts         # CHANGED: extra tools reach ReAct and Plan-and-Execute
├── services/
│   ├── chat.ts                    # CHANGED: memories?, userId, recall (fail-soft), extraTools, recalledMemories
│   └── chat.test.ts               # CHANGED
├── http/
│   ├── server.ts                  # CHANGED: userId in request, recalledMemories in response
│   └── server.test.ts             # CHANGED
└── index.ts                       # CHANGED: SqliteMemoryStore wired in and closed
package.json                       # + @huggingface/transformers ^4.3.2
```

**Structure Decision**: The feature stays in the existing single project. `src/memory/` follows the
request's explicit file locations. Agent decorators sit next to `reflection.ts` and
`conversation-history.ts`.

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|---|---|---|
| New dependency `@huggingface/transformers`, which adds about 480 MB to `node_modules` (native `onnxruntime-node`, `sharp`) and a 90 MB model cache, and is not listed in the constitution's stack | Spec FR-003 requires local embeddings with no external service. The request names this library and model | A remote embeddings API violates FR-003 and needs credentials. A hand-rolled embedding cannot produce semantic recall (SC-001). **Follow-up**: amend the constitution (MINOR) with `/speckit-constitution` to list the dependency and the `data/models` cache |
| `src/memory/memory-store.ts` holds both the contract and the SQLite implementation, instead of `src/models/` + `src/store/` | The request asked for this exact file location | Splitting it would contradict the explicit request. The contract stays an interface, so it can still be split later |
