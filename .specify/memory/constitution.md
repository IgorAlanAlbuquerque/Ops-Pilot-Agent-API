# OpusPilot Constitution

## Core Principles

### I. Camadas Explícitas e Validação nas Fronteiras
A aplicação MUST ser organizada em Model, Service e Controller. As dependências fluem das bordas
HTTP/CLI/MCP para os serviços e destes para os modelos e a persistência; o domínio MUST NOT
realizar I/O diretamente. Entradas e saídas nas fronteiras HTTP, CLI e MCP MUST ser validadas com
Zod antes de serem encaminhadas ao domínio.

### II. Erros Explícitos e Efeitos Colaterais nas Bordas
Falhas previsíveis MUST ser representadas como erros de domínio e traduzidas em respostas HTTP ou
saídas de CLI apropriadas na borda. A lógica de domínio MUST ser composta por funções puras sempre
que possível; acesso a serviços externos, banco de dados, rede e relógio MUST ficar nas bordas ou
ser injetado como dependência.

Racional: domínio puro é testável sem mocks de infraestrutura e mantém os erros previsíveis.

### III. Testes e Tipos São Parte da Entrega
Toda lógica nova MUST ter testes com `node:test` via `tsx`. Nenhuma alteração é considerada
concluída enquanto `npm run test` ou `npm run typecheck` estiverem falhando.

### IV. Segurança por Padrão
Segredos MUST NOT ser comitados, e o arquivo `.env` MUST NOT ser lido por agentes ou ferramentas
de desenvolvimento. Credenciais MUST ser obtidas apenas de variáveis de ambiente, e dados de
produção MUST NOT ser copiados para fixtures, logs ou specs.

### V. Especificações e Mudanças Controladas
Toda feature MUST seguir o fluxo Spec Kit nesta ordem: `/speckit-specify` → `/speckit-plan` →
`/speckit-tasks` → `/speckit-implement`. As etapas `/speckit-clarify`, `/speckit-checklist`,
`/speckit-analyze` e `/speckit-converge` são opcionais e complementares. As especificações MUST
ser versionadas em `specs/`. O trabalho MUST ser dividido em alterações focadas, fáceis de revisar
e reverter.

## Stack e comandos do projeto

- Node.js 22 LTS.
- TypeScript ESM com `strict: true`.
- Express para HTTP.
- SQLite via `node:sqlite` para persistência operacional local; MySQL, Sequelize e servidores de
  banco tradicionais não fazem parte da arquitetura padrão.
- Consultas persistentes MUST usar prepared statements e DDL idempotente; SQL dinâmico ou
  concatenado é proibido.
- Dados locais gerados em `data/` são artefatos não versionados e MUST estar cobertos pelo
  `.gitignore`.
- Zod para validação.
- LangChain/LangGraph para a APO, usando OpenRouter.
- `@modelcontextprotocol/sdk` para o MCP server `opspilot` (transporte stdio, `src/mcp/server.ts`).
  Suas tools MUST reutilizar o mesmo `OpsStore` (uma instância por processo) e os mesmos schemas
  Zod e descrições das tools do agente; definições paralelas são proibidas.
- No MCP server stdio, o stdout é exclusivo do protocolo: o código MUST NOT escrever nele
  (`console.log`, `console.info`, `process.stdout.write`) e todo diagnóstico MUST ir para o stderr.
  O server MUST NOT importar entrypoints que escrevem no stdout (`src/index.ts`, `src/seed.ts`,
  `src/arena.ts`, `src/bench.ts`).
- `@huggingface/transformers` para memória semântica local por usuário (`src/memory/`): embeddings
  all-MiniLM-L6-v2 em fp32, com `pooling: "mean"` e `normalize: true`, num lazy singleton. A
  biblioteca MUST ser importada somente de forma dinâmica em `src/memory/embeddings.ts`, para não
  carregar o runtime ONNX em entrypoints e testes que não geram embeddings.
- O cache do modelo fica em `OPSPILOT_MODEL_CACHE` (padrão `data/models`), não é versionado e MUST
  estar coberto pelo `.gitignore` (regra `/data/`).
- A tabela `memories` vive no mesmo SQLite e segue as mesmas regras (DDL idempotente, prepared
  statements). Memórias MUST ser isoladas por `userId`, e as tools de memória MUST receber o
  `userId` vinculado pelo servidor, nunca como entrada do modelo.
- Exceção registrada (feature 010): `src/memory/memory-store.ts` reúne o contrato e a
  implementação SQLite, em vez do padrão `src/models/` + `src/store/`.
- `node:test` via `tsx` para testes. Testes de memória MUST usar um embedder determinístico falso.
  O único teste com o modelo real pode ser pulado com `OPSPILOT_SKIP_MODEL_TESTS=1` e, quando o
  modelo estiver indisponível, MUST ser pulado com o motivo explícito, nunca falhar em silêncio.

Comandos:

- `npm run dev` — inicia `src/index.ts`.
- `npm run arena` — inicia `src/arena.ts`.
- `npm run bench` — inicia `src/bench.ts`.
- `npm run seed` — executa `src/seed.ts`.
- `npm run mcp` — inicia o MCP server `opspilot` (stdio). Clientes MCP MUST usar
  `npm run --silent mcp` ou o comando `node` direto, pois sem `--silent` o npm imprime o banner no
  stdout e corrompe o protocolo.
- `npm run test` — executa os testes em `src/**/*.test.ts`.
- `npm run typecheck` — executa `tsc --noEmit`.

## Fluxo de desenvolvimento

1. **`/speckit-specify`** — escreve ou atualiza a especificação da feature.
2. **`/speckit-plan`** — define o plano e as decisões técnicas a partir da especificação.
3. **`/speckit-tasks`** — decompõe o plano em tarefas ordenadas por dependência.
4. **`/speckit-implement`** — executa as tarefas, incluindo código e testes; `npm run test` e
   `npm run typecheck` MUST permanecer verdes.

Os comandos estão disponíveis tanto para Claude Code (`.claude/skills/`) quanto para GitHub
Copilot (`.github/skills/`). As especificações MUST ser mantidas em `specs/` e versionadas junto
com o código.

## Governance

Esta constituição prevalece sobre outras práticas e orienta specs, planos, tarefas e código do
OpusPilot. Os arquivos de orientação dos agentes (`CLAUDE.md`, quando existir, e
`.github/copilot-instructions.md`) MUST permanecer consistentes com ela.

- **Emendas**: alterações MUST ser feitas via `/speckit-constitution`, registradas em commit
  próprio e acompanhadas da atualização dos arquivos de orientação afetados.
- **Versionamento**: segue SemVer. MAJOR para remoção ou redefinição incompatível de princípios;
  MINOR para novo princípio/seção ou expansão material de orientação; PATCH para esclarecimentos
  e correções de redação.
- **Conformidade**: todo `plan.md` MUST passar pelo Constitution Check antes da implementação, e
  revisões de código MUST verificar aderência aos princípios. Desvios MUST ser justificados por
  escrito no plano da feature.

**Version**: 1.4.0 | **Ratified**: 2026-11-12 | **Last Amended**: 2026-11-28
