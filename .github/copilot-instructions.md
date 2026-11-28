# OpusPilot

OpusPilot é um copiloto de plantão para gerenciar alertas e incidentes de produção. A APO é um agente LangChain/LangGraph que usa OpenRouter.

## Stack
- Node.js 22 LTS; TypeScript ESM com `strict: true`.
- Zod valida entradas e saídas nas fronteiras HTTP e CLI.
- Express e SQLite via `node:sqlite`.
- Testes com `node:test` via `tsx`.

## Comandos
- `npm run dev` — inicia `src/index.ts`.
- `npm run arena` — inicia `src/arena.ts`.
- `npm run bench` — inicia `src/bench.ts`.
- `npm run test` — executa os testes em `src/**/*.test.ts`.
- `npm run typecheck` — executa `tsc --noEmit`.

## Convenções
- Organize a aplicação em Model, Service e Controller.
- Valide entradas externas com Zod e traduza erros de domínio na borda.
- Prefira funções puras e mantenha efeitos colaterais nas bordas.
- Toda lógica nova deve ter teste; mantenha testes e `typecheck` verdes.
- Nunca comite segredos nem leia `.env`.

## Fluxo de desenvolvimento

Seguir o **Spec Kit** do GitHub Copilot em quatro etapas obrigatórias e em ordem:

```
speckit.specify → speckit.plan → speckit.tasks → speckit.implement
```

1. **`speckit.specify`** — escreve ou atualiza a spec da feature (markdown versionado em `specs/`).
2. **`speckit.plan`** — gera o plano de design e decisões técnicas a partir da spec.
3. **`speckit.tasks`** — decompõe o plano em tarefas ordenadas por dependência.
4. **`speckit.implement`** — executa as tarefas: código, testes verdes, typecheck verde, commit.

Specs são artefatos de primeira classe — criadas, revisadas e versionadas junto com o código. Nenhuma implementação começa sem spec aprovada.

<!-- SPECKIT START -->
For additional context about technologies to be used, project structure,
shell commands, and other important information, read the current plan
at `specs/002-reflection-layer/plan.md`.
<!-- SPECKIT END -->
