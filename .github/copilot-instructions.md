# OpusPilot

OpusPilot é um copiloto de plantão para gerenciar alertas e incidentes de produção. A APO é um agente LangChain/LangGraph que usa OpenRouter.

## Stack
- Node.js 22 LTS; TypeScript ESM com `strict: true`.
- Zod valida entradas e saídas nas fronteiras HTTP e CLI.
- Express e SQLite via `node:sqlite`.
- Testes com `node:test` via `tsx`.
- Memória semântica por usuário (`/chat` com `userId` opcional) em `src/memory/`: embeddings locais com `@huggingface/transformers` (all-MiniLM-L6-v2, fp32), carregados sob demanda; o modelo fica em cache em `OPSPILOT_MODEL_CACHE` (padrão `data/models`, ignorado pelo git). Importe a biblioteca só de forma dinâmica em `src/memory/embeddings.ts`. Testes usam `fake-embedder.ts`; o teste do modelo real pode ser pulado com `OPSPILOT_SKIP_MODEL_TESTS=1`.
- Fatos são aprendidos automaticamente por um refletor em segundo plano (`src/memory/learning-reflector.ts`) depois de cada turno com `userId`: ele lê só a mensagem do usuário, nunca aprende pedidos pontuais e nunca grava segredos (`secret-guard.ts`). A única tool de memória é `forget_preference`, que remove a memória mais parecida do usuário só se a similaridade for ≥ 0.6. A reflexão nunca atrasa nem altera a resposta, e o texto dos fatos nunca vai para o log.
- As métricas do `/chat` trazem `promptTokens` (real, informado pelo provedor para a **primeira** chamada ao modelo do turno, ou `null`), `contextBreakdown` (estimativa chars/4 por fonte: `instructions`, `tools`, `memories`, `summary`, `history`, `message` e `total`, com `method: "chars/4"`; conta só o que foi enviado) e `contextTrim` (`historyMessagesDropped`, `memoriesDropped`, `summaryTruncated`: o que os tetos cortaram no turno). As funções de tokens ficam em `src/context/tokens.ts` (`estimateTokens` conta code points); nunca substitua o valor real por uma estimativa. `scripts/conversa-longa.sh` (requer `jq`) imprime os três por turno.
- Sumarização de histórico (`src/agents/conversation-summary.ts`): a janela recente é de **8** mensagens (`RECENT_WINDOW`), e toda mensagem ainda não resumida é elegível ao prompt palavra por palavra — 8 a 15 no caminho normal. As mensagens continuam armazenadas e são resumidas no ritmo normal, mas o teto da janela (feature 014) pode deixar de fora do prompt de um turno as não resumidas que não couberem. Quando 8 mensagens saem da janela, elas são MESCLADAS ao resumo anterior em **uma** chamada ao modelo (`src/agents/history-summarizer.ts`) e o resultado é persistido na tabela `conversation_summaries` (um registro por conversa, upsert protegido: `covered_count` nunca retrocede). O resumo é cortado para no máximo 150 tokens estimados (`truncateToTokens`, `SUMMARY_TOKEN_BUDGET`) antes de ser gravado. Em 30 turnos isso dá 6 chamadas (turnos 9, 13, 17, 21, 25 e 29) — nunca uma por request.
- O prompt de TODO turno é montado só pelo `buildContext` em `src/context/context-builder.ts` (função pura), na ordem memórias → resumo → histórico recente → nova mensagem, igual para ReAct, Plan-and-Execute e a reflexão. Cada seção que cresce tem um teto em tokens estimados, configurável por env `CONTEXT_BUDGET_SUMMARY`/`CONTEXT_BUDGET_WINDOW`/`CONTEXT_BUDGET_MEMORIES` (padrões: resumo 200, janela 1200, memórias 300), lido uma vez em `src/index.ts` por `readContextBudgets`. Corte por seção: histórico corta as mais antigas primeiro (mensagem inteira, sem buraco), memórias cortam o menor score primeiro (empate: a recuperada por último), o resumo é encurtado por `truncateToTokens`. `system`, as tool definitions e a nova mensagem NUNCA são cortados (não chegam ao builder). `metrics.contextTrim` diz o que foi cortado. O turno que gravou um resumo novo põe um evento `summarize` (`coveredMessages`, `summarizedMessages`, `content`) no **início** do trace (antes do evento `route`); é um evento de chat, fora de `ReasoningTraceEvent`. A chamada do sumarizador entra em `llmCalls`, nunca em `promptTokens`. Falha, timeout ou resumo vazio nunca quebram o turno: o resumo anterior é mantido, o log não leva conteúdo da conversa e o mesmo lote é tentado no turno seguinte. `src/agents/fake-summarizer.ts` é só para testes; código de produção nunca o importa.
- Grafo unificado (`src/agents/production-graph.ts`, feature 015): TODO turno do `/chat` passa por um `StateGraph` LangGraph `context` → `router` → `react`/`plan-and-execute`/`reflection` → `response`. Os nós `context` (histórico+sumarização+recall+`buildContext`) e `response` (checagem de abort, gravação do turno, aprendizado, montagem do resultado) são injetados por `src/services/chat.ts` — a camada `agents/` nunca importa de `services/` (o `UnknownStrategyError` vive no grafo e é reexportado pelo serviço). O grafo só carrega dados entre nós; o `signal` do deadline e as tools por usuário ficam em closures.
- Roteador (`src/agents/strategy-router.ts`): uma chamada de structured output (`withStructuredOutput` via `invokeStructuredOutput`, com o fallback function-calling→JSON) devolve `{ route, reason }`. O system prompt traz uma tabela (`ROUTE_TABLE`) de quando usar cada rota; a entrada é só a nova mensagem (nunca histórico/resumo/memórias). Timeout próprio de 15 s combinado ao `signal` do turno. Qualquer falha, timeout ou decisão inválida cai para `react` sem quebrar o turno (`ROUTER_FALLBACK_REASON`); o log não leva conteúdo. O abort do deadline do turno é reerguido (não é fallback). As chamadas do roteador entram em `llmCalls` (0 em override).
- `strategy` no `/chat` é **opcional**: ausente → o roteador escolhe; presente → override (`override: true` no evento `route`, sem chamada ao modelo do roteador). `reflect: true` é override para `reflection` (base = a `strategy` nomeada, senão `react`). Nome desconhecido ou em branco → 422 como antes. Todo turno emite exatamente um evento `route` (`route`, `reason`, `override`), logo após o `summarize` (se houver) e antes dos eventos da estratégia. Todo evento de trace do `/chat` ganha um campo `node` (`context`/`router`/`react`/`plan-and-execute`/`reflection`/`response`), validado pelo schema em `src/http/server.ts`. Arena, bench e MCP chamam as estratégias direto, sem grafo, sem `route` e sem `node`.
- Resiliência de modelo (`src/agents/model.ts`, feature 016): `createModel()` devolve um `ResilientChatOpenAI` (subclasse de `ChatOpenAI`) que, dentro de `_generate`, repete o modelo primário (`withRetry`, 2 tentativas por padrão, **só** para erros transitórios — abort nunca, depois `getRetryable`, depois status 408/429/≥500) e, esgotado o primário, faz **um** fallback para `OPENROUTER_MODEL_FALLBACK` (`withFallbacks`). `OPENROUTER_MODEL_FALLBACK` é **opcional**: em branco, ausente ou igual a `OPENROUTER_MODEL` → sem reserva. Retry e fallback ficam **sob** `bindTools`/`withStructuredOutput` (as duas continuam herdadas; `withConfig` é sobrescrito para clonar preservando a resiliência), então um erro de parsing NUNCA cai para a reserva, e o abort do deadline nunca repete nem faz fallback. `ChatOpenAI` roda com `maxRetries: 0` (o `withRetry` é a única camada) e `disableStreaming: true`.
- Observabilidade do fallback (feature 016): cada turno tem um `ModelCallLog` por request via `AsyncLocalStorage` (`src/agents/model-call-log.ts`), criado e fechado pelo grafo; callbacks do LangChain não alcançam toda chamada, por isso o log. Cada troca para a reserva vira um evento de chat `fallback` (`from`, `to`, `reason` em categoria fixa — `timeout`/`rate_limit`/`server_error`/`request_rejected`/`network` —, `attempts`, `succeeded`), posto no **início** do segmento do nó cuja chamada caiu (fora de `ReasoningTraceEvent`). `metrics.modelUsed` traz o id do modelo que respondeu (o último servido no passo da estratégia), ou `null`. Esgotar o sumarizador ou o roteador NÃO quebra o turno (o sumarizador é pulado, o roteador cai para `react`).
- 503 (feature 016): quando nenhum modelo responde no passo da estratégia, o `ResilientChatOpenAI` lança `ModelUnavailableError` (reexportado por `src/services/chat.ts`); a borda HTTP a encontra em qualquer ponto da cadeia de `cause`/`AggregateError` (`findModelUnavailable`) e responde `503 { "error": "Model unavailable" }`, depois do 400/422/404/504 (o 504 do deadline prevalece). O corpo e o log nunca levam credenciais nem texto do provedor; cada fallback escreve no **stderr** `Model fallback: <de> → <para> (<motivo>).` (nunca conteúdo da conversa), inclusive na arena e no bench.

## Comandos
- `npm run dev` — inicia `src/index.ts`.
- `npm run arena` — inicia `src/arena.ts`.
- `npm run bench` — inicia `src/bench.ts`.
- `npm run mcp` — inicia o MCP server `opspilot` (stdio) em `src/mcp/server.ts`. Em clientes MCP use `npm run --silent mcp` (ou o comando `node` direto): sem `--silent` o npm imprime o banner no stdout e corrompe o protocolo. No server, nunca escreva no stdout; diagnóstico vai para o stderr.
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
