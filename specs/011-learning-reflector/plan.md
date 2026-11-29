# Implementation Plan: Learning Reflector

**Branch**: `011-learning-reflector` | **Date**: 2026-11-28 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/011-learning-reflector/spec.md`

**Note**: This template is filled in by the `/speckit-plan` command; its definition describes the execution workflow.

## Summary

After each successful `/chat` turn that has a `userId`, a background **learning reflector** runs on
that turn's user message.

- **Classification**: a structured-output call returning `{ hasLearning, fact }` decides whether the
  message has one durable fact or preference about the user. It reuses the existing
  `invokeStructuredOutput`.
- **Storage**: a valid, non-secret fact is stored with `memories.remember`, so feature 010's dedup
  (> 0.92) and per-user isolation apply.
  - A deterministic `looksLikeSecret` guard drops anything credential-like, on top of the prompt's
    "nunca segredo" instruction.
- **Timing**: the reflection is fire-and-forget. The response never waits for it, and failures are
  logged and swallowed. Shutdown drains it for up to 2 s.
- **Tools** (clarifications Q1 and Q2):
  - the reflector replaces 010's `remember_fact`;
  - `forget_preference` replaces `forget_fact`. It takes the fact **text** and removes the user's
    single most similar memory when the score is at least **0.6**, a value measured with the real
    model;
  - the memory block now lists facts without ids and tells the model to forget with the fact text.

## Technical Context

**Language/Version**: TypeScript ESM, `strict: true`, Node.js 22 LTS (verified on 24.15)

**Primary Dependencies**: Existing LangChain (`invokeStructuredOutput`, `tool`), Zod, the feature 010
memory module, and `@huggingface/transformers` through it. **No new packages.**

**Storage**: Feature 010's `memories` table. There are no schema changes.

**Testing**: `node:test` via `tsx`.

- `FakeListChatModel` stands in for the reflector model, and `createFakeEmbedder` /
  `createTableEmbedder` stand in for embeddings, with `:memory:` stores.
- A deferred fake reflector proves asynchrony.
- The existing real-model embedding test is unchanged.

**Target Platform**: The existing Node.js HTTP service

**Project Type**: The existing single Node.js project

**Performance Goals**:

- Chat response latency is unchanged (SC-003), because the reflection runs after the response is
  produced.
- Each turn with `userId` costs one extra background model call.

**Constraints**:

- Only the user message is analyzed.
- At most one fact per turn.
- No secrets stored; the guard is deterministic.
- Reflection failures never affect the turn.
- No reflection on failed or aborted turns, or without `userId`.
- `forget_preference` acts only on the bound user, and only at a score of at least 0.6, top-1.
- Learned facts are never logged.

**Scale/Scope**:

- **New**: `secret-guard.ts`, `learning-reflector.ts` and their tests.
- **Changed**: `memory-store.ts` (`forgetMostSimilar`), `memory-tools.ts` (now only
  `forget_preference`), `memory-context.ts` (header and lines), `structured-output.ts` (stage name),
  `chat.ts` (schedule), `index.ts` (wiring and drain), and the related tests.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Gate | Result |
|---|---|---|
| I. Explicit layers and boundary validation | The model output is re-validated with Zod (`learningSchema`, then `factSchema`). The tool input is a Zod schema. The reflector is a service behind the chat service, and persistence stays in `MemoryStore` | ✅ PASS |
| II. Explicit errors, side effects at the edges | The model and the store are injected. Outcomes are explicit values (`stored`, `duplicate`, `none`, `secret`, `invalid`), and thrown errors are caught and logged in `schedule`. The secret guard is a pure function | ✅ PASS |
| III. Tests and types are part of delivery | Deterministic tests for the guard, the reflector, the store, the tools, the composition and the chat service. `npm run test` and `npm run typecheck` stay green | ✅ PASS (planned) |
| IV. Security by default | **Secrets are never stored**: prompt rule plus deterministic guard, with the whole candidate dropped. Learned fact text is never logged. `userId` stays bound by the server (constitution 1.4.0) | ✅ PASS |
| V. Specs and controlled changes | spec → clarify (Q1/Q2) → plan → tasks → implement in `specs/011-learning-reflector/`. The change to 010's tool set is recorded in spec FR-009 and FR-012 | ✅ PASS |
| Stack (1.4.0 memory rules) | Memory tools receive the `userId` bound by the server. Memory tests use fake embedders. The transformers library is still imported dynamically only in `embeddings.ts`. No new dependency | ✅ PASS |

**Post-design re-check (after Phase 1)**: ✅ PASS. There are no violations, so Complexity Tracking is
empty.

- **Behavior change**: 010's `remember_fact` and `forget_fact` are removed, and the memory block no
  longer shows ids (research R5). This is intentional, per clarification Q1, and documented in the
  spec.

## Project Structure

### Documentation (this feature)

```text
specs/011-learning-reflector/
├── plan.md                        # This file
├── research.md                    # Phase 0: R1–R9 (forget threshold measured on the real model)
├── data-model.md                  # Phase 1: result schema, outcomes, lifecycle, store/tool/block changes
├── quickstart.md                  # Phase 1: validation guide
├── contracts/
│   └── learning-reflector.md      # Phase 1: tools, module interfaces, /chat (unchanged shape)
├── checklists/
│   └── requirements.md            # Spec quality checklist (16/16)
└── tasks.md                       # Phase 2 (/speckit-tasks; not created here)
```

### Source Code (repository root)

```text
src/
├── memory/
│   ├── secret-guard.ts               # NEW: looksLikeSecret (keywords + credential shapes)
│   ├── secret-guard.test.ts          # NEW
│   ├── learning-reflector.ts         # NEW: learningSchema, reflect/schedule/drain
│   ├── learning-reflector.test.ts    # NEW
│   ├── memory-store.ts               # CHANGED: FORGET_MIN_SCORE, forgetMostSimilar
│   ├── memory-store.test.ts          # CHANGED: forgetMostSimilar threshold/top-1/isolation
│   ├── memory-tools.ts               # CHANGED: only forget_preference (remember_fact/forget_fact removed)
│   └── memory-tools.test.ts          # CHANGED (rewritten for forget_preference)
├── agents/
│   ├── memory-context.ts             # CHANGED: header → forget_preference; lines without ids
│   ├── memory-context.test.ts        # CHANGED
│   └── structured-output.ts          # CHANGED: stage "Learning reflector"
├── services/
│   ├── chat.ts                       # CHANGED: reflector?; schedule after a successful append
│   └── chat.test.ts                  # CHANGED: async + failure isolation + no-schedule cases
└── index.ts                          # CHANGED: createLearningReflector; drain before closing stores
```

**Structure Decision**: Everything stays in `src/memory/`, which the constitution allows for memory,
next to the store and the tools.

## Complexity Tracking

No constitution violations; nothing to justify.
