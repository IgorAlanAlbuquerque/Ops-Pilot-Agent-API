# Quickstart: Human-Readable Ops Output

## Prerequisites

- Node.js 22 LTS and the project's existing dependencies.
- No OpenRouter credentials or MySQL database are required for formatter and fake-model tests.

## Validate presentation behavior

Run the test suite without loading `.env`, then type-check:

```powershell
node --import tsx --test "src/**/*.test.ts"
npm run typecheck
```

Expected outcomes:

1. Arena output starts with `Resultados da Arena`; each strategy has a `Resposta`, `Métricas`, and complete ordered `Trace` section. Action arguments and empty traces are rendered explicitly.
2. Benchmark output starts with `Resultado do benchmark` and keeps the five columns `Cenário`, `Estratégia`, `Acerto`, `Chamadas de LLM`, and `Latência (ms)`. `Sim`, `Não`, and `Erro` distinguish outcomes; `—` means unavailable, not zero.
3. Deterministic strategy tests verify the structured answer guidance is included only for API calls, and that ReAct, Plan-and-Execute, and Reflection receive it at their final-answer generation points. HTTP integration tests verify the successful response still contains only `answer`, `trace`, and `metrics`.
4. No validation test connects to MySQL or makes an OpenRouter request.

See [presentation-output.md](./contracts/presentation-output.md) for examples and [data-model.md](./data-model.md) for formatting rules.

## Optional live inspection

To visually inspect live arena, benchmark, or API output, use the existing commands with the required runtime configuration:

```powershell
npm run arena -- --input "Resuma o estado do plantão e recomende o próximo passo"
npm run bench
```

Live inspection requires OpenRouter configuration; it is not part of deterministic validation.
