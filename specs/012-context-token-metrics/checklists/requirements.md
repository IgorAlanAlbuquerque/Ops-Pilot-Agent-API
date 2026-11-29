# Specification Quality Checklist: Context Token Metrics

**Purpose**: Validate specification completeness and quality before proceeding to planning
**Created**: 2026-11-29
**Feature**: [spec.md](../spec.md)

## Content Quality

- [x] No implementation details (languages, frameworks, APIs)
- [x] Focused on user value and business needs
- [x] Written for non-technical stakeholders
- [x] All mandatory sections completed

## Requirement Completeness

- [x] No [NEEDS CLARIFICATION] markers remain
- [x] Requirements are testable and unambiguous
- [x] Success criteria are measurable
- [x] Success criteria are technology-agnostic (no implementation details)
- [x] All acceptance scenarios are defined
- [x] Edge cases are identified
- [x] Scope is clearly bounded
- [x] Dependencies and assumptions identified

## Feature Readiness

- [x] All functional requirements have clear acceptance criteria
- [x] User scenarios cover primary flows
- [x] Feature meets measurable outcomes defined in Success Criteria
- [x] No implementation details leak into specification

## Notes

- **Resolved (2026-11-29)**: Q1 → B. `promptTokens` is the usage of the turn's first model call,
  the one that carries the assembled context. This changed:
  - FR-003 and FR-004;
  - User Story 1, scenario 2;
  - the "Partial usage" and "Reflection enabled" edge cases;
  - the "Prompt tokens (turn)" entity;
  - SC-002, and the new SC-007, which says the first call and `contextBreakdown.total` can be
    compared.
- Some names stay in the spec on purpose, because they are the externally visible contract the
  user asked for: `/chat`, `promptTokens`, `contextBreakdown`, `scripts/conversa-longa.sh` and the
  chars/4 rule. The module path (`src/context/tokens.ts`) and the LangChain usage field are left to
  the plan.
