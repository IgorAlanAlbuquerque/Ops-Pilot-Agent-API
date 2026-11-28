# Feature Specification: Núcleo de Raciocínio do OpsPilot

**Feature Branch**: `001-reasoning-core`

**Created**: 2026-11-15

**Status**: Draft

**Input**: User description: "Criar um núcleo comum de raciocínio para o OpsPilot, com estratégias ReAct e Plan-and-Execute, ferramentas de incidentes, seed primário, limites de iteração, métricas e uma arena para comparação."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Executar uma estratégia de raciocínio (Priority: P1)

Como operador, quero submeter uma solicitação de operação a uma estratégia de raciocínio e receber uma resposta acompanhada do que ocorreu, para entender a conclusão e as ações tomadas.

**Why this priority**: Uma resposta verificável e consistente é o valor central do núcleo e permite que cada estratégia seja usada de forma independente.

**Independent Test**: Executar uma estratégia com uma solicitação que possa ser respondida consultando alertas; verificar resposta, eventos tipados e métricas sem depender de outra estratégia.

**Acceptance Scenarios**:

1. **Given** uma solicitação e dados de incidentes disponíveis, **When** uma estratégia termina, **Then** ela retorna resposta, sequência ordenada de eventos e métricas de chamadas de modelo e latência.
2. **Given** uma execução com raciocínio, ferramenta e resultado de ferramenta, **When** seus eventos são examinados, **Then** os tipos correspondem a pensamento, ação, observação, plano, crítica ou resposta, e cada ação identifica a ferramenta e seus argumentos.
3. **Given** um limite de iterações configurado, **When** a estratégia alcança esse limite antes de concluir, **Then** encerra sem excedê-lo e informa a interrupção na resposta ou no trace.

---

### User Story 2 - Consultar alertas e operar incidentes (Priority: P1)

Como operador, quero consultar alertas e abrir ou resolver incidentes usando ferramentas validadas, para executar ações sobre o estado operacional de forma previsível.

**Why this priority**: As estratégias precisam de ferramentas comuns e de um cenário inicial conhecido para produzir e verificar ações úteis.

**Independent Test**: Inicializar o cenário, consultar alertas por estado, abrir um incidente para um serviço existente e resolvê-lo por identificador; confirmar os resultados e a validação de entradas inválidas.

**Acceptance Scenarios**:

1. **Given** o cenário inicial, **When** um operador lista alertas por `firing`, `resolved` ou `all`, **Then** recebe apenas alertas correspondentes ao filtro; quando o estado é omitido, recebe alertas `firing`.
2. **Given** um serviço existente, **When** um operador abre um incidente com título, serviço e severidade válidos, **Then** o incidente é criado e pode ser identificado para operações posteriores.
3. **Given** um incidente aberto, **When** um operador o resolve pelo identificador, **Then** o estado do incidente passa a resolvido; um identificador inválido gera erro explícito e não altera outros incidentes.
4. **Given** o seed primário é executado, **When** o cenário fica pronto, **Then** existem seis serviços e sete alertas, dos quais quatro estão disparando e três resolvidos; o cenário inclui um alerta disparando para Catalog.
5. **Given** dados inválidos para qualquer ferramenta, **When** a ferramenta recebe a solicitação, **Then** rejeita a entrada segundo seu schema e não aplica mutação parcial.

---

### User Story 3 - Comparar estratégias na arena (Priority: P2)

Como desenvolvedor ou operador, quero executar uma ou mais estratégias sobre a mesma solicitação e comparar seus traces e métricas, para avaliar suas decisões sob os mesmos dados e limites.

**Why this priority**: A comparação torna diferenças entre estratégias observáveis sem alterar a solicitação nem o cenário de incidentes.

**Independent Test**: Executar a arena com ambas as estratégias, a mesma solicitação e limite definido; verificar uma saída separada por estratégia contendo resposta, trace e métricas.

**Acceptance Scenarios**:

1. **Given** uma solicitação e uma ou mais estratégias selecionadas, **When** a arena é executada, **Then** cada estratégia recebe a mesma solicitação e o resultado identifica sua resposta, trace e métricas.
2. **Given** uma seleção de estratégias e um limite de iterações definidos por opções da arena, **When** a execução termina, **Then** somente as estratégias selecionadas são executadas e nenhuma ultrapassa o limite.
3. **Given** uma execução da estratégia Plan-and-Execute, **When** o fluxo é observado, **Then** o planejador fornece passos, um passo é executado por vez e o replanejador atualiza os passos restantes após cada execução; o fluxo termina quando não restam passos ou quando um limite é alcançado.
4. **Given** o Plan-and-Execute recebe um plano, **When** esse plano é executado, **Then** não são executados mais de oito passos.

## Edge Cases

- Uma lista de alertas pode estar vazia para o estado solicitado; a ferramenta retorna uma lista vazia, não um erro.
- Uma ferramenta pode rejeitar argumentos ausentes, inválidos ou referências a serviços e incidentes inexistentes; a falha deve ser explícita e não produzir mutação parcial.
- O modelo pode não retornar uma saída estruturada válida; o sistema tenta uma vez uma forma alternativa de saída estruturada e, se ela também falhar, informa a etapa que falhou sem simular passos concluídos nem executar argumentos inválidos.
- `sev2` não é uma severidade válida; o sistema deve rejeitá-la explicitamente, sem presumir equivalência com outra severidade.
- Uma estratégia pode atingir seu limite antes de produzir uma resposta final; ela deve encerrar dentro do limite e preservar o trace e as métricas parciais.
- O replanejador pode concluir que não há passos restantes; nesse caso, o fluxo encerra sem executar uma etapa adicional.
- A repetição do seed não deve criar serviços ou alertas duplicados nem alterar os totais definidos para o cenário primário.
- Falhas de persistência ou de provedor de modelo devem ser apresentadas como falhas, sem resultados de sucesso fabricados.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: O sistema MUST oferecer uma interface comum para estratégias, com nome e execução que retorne uma resposta, um trace ordenado e métricas.
- **FR-002**: O sistema MUST representar no trace eventos tipados de pensamento, ação, observação, plano, crítica e resposta; eventos de ação MUST identificar ferramenta e argumentos.
- **FR-003**: O sistema MUST informar em cada execução a quantidade de chamadas de modelo e a latência em milissegundos.
- **FR-004**: Todas as estratégias MUST usar uma configuração comum de modelo, de modo que possam ser comparadas sob as mesmas condições.
- **FR-005**: O sistema MUST disponibilizar ferramentas para listar alertas por estado (`firing`, `resolved` ou `all`, com `firing` como padrão), abrir incidente com título, serviço e severidade, e resolver incidente por identificador. Os argumentos MUST ser validados antes de qualquer operação.
- **FR-006**: O sistema MUST oferecer uma estratégia ReAct que use as ferramentas operacionais e capture o trace completo, incluindo ações e observações.
- **FR-007**: O sistema MUST oferecer uma estratégia Plan-and-Execute com planejamento estruturado em passos, execução de um passo por vez e replanejamento após cada passo; o fluxo MUST parar quando não restarem passos.
- **FR-008**: O Plan-and-Execute MUST limitar cada plano a no máximo oito passos.
- **FR-009**: Todas as estratégias MUST respeitar o limite de iterações recebido, contar chamadas de modelo e encerrar sem exceder o limite configurado.
- **FR-010**: Nesta fase, o sistema MUST carregar dados operacionais iniciais de um arquivo JSON versionado e executar operações em um store em memória isolado, sem conexão MySQL.
- **FR-011**: O seed primário MUST preparar seis serviços e sete alertas variados, com quatro alertas disparando e três resolvidos, incluindo um alerta disparando associado a Catalog, e MUST poder ser repetido sem gerar duplicatas.
- **FR-012**: A arena MUST permitir a seleção de uma ou mais estratégias e de um limite de iterações, executar todas sobre a mesma solicitação e imprimir para cada execução a resposta, o trace e as métricas.
- **FR-013**: O sistema MUST permitir testar o store e a formação do trace de modo determinístico, sem chamadas de rede.
- **FR-014**: Quando uma resposta estruturada do modelo estiver vazia ou inválida, o sistema MUST tentar uma única forma alternativa de saída estruturada; todas as tentativas MUST contar em `llmCalls`, e uma falha final MUST identificar a etapa que falhou sem executar uma operação não validada.
- **FR-015**: A ferramenta de abertura de incidentes MUST aceitar somente as severidades `low`, `medium`, `high` ou `critical`; valores como `sev2` MUST ser rejeitados explicitamente e não podem ser convertidos por inferência.

### Key Entities *(include if feature involves data)*

- **Estratégia de raciocínio**: Uma abordagem nomeada que recebe uma solicitação e retorna resposta, trace e métricas.
- **Evento de trace**: Registro ordenado de pensamento, ação, observação, plano, crítica ou resposta; uma ação inclui ferramenta e argumentos.
- **Métrica de execução**: Quantidade de chamadas ao modelo e latência observada durante uma execução.
- **Serviço**: Componente operacional ao qual um alerta ou incidente pode estar associado.
- **Alerta**: Sinal operacional associado a um serviço e a um estado, incluindo disparando ou resolvido.
- **Incidente**: Registro operacional aberto para um serviço, com título, severidade e estado, que pode ser resolvido por identificador.
- **Plano**: Lista ordenada de passos proposta e revisada durante uma execução Plan-and-Execute, com limite de oito passos.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Em testes determinísticos, 100% das execuções de estratégia retornam resposta, trace ordenado e os dois campos de métricas definidos.
- **SC-002**: O trace identifica corretamente todos os tipos de evento previstos e inclui ferramenta e argumentos em cada evento de ação.
- **SC-003**: Em 100% dos testes com limite configurado, nenhuma estratégia excede o limite de iterações e nenhuma execução Plan-and-Execute executa mais de oito passos.
- **SC-004**: O seed produz exatamente seis serviços e sete alertas, com a distribuição de quatro disparando e três resolvidos, incluindo Catalog, inclusive quando executado repetidamente.
- **SC-005**: A arena imprime um resultado separado com resposta, trace e métricas para cada estratégia selecionada, todas usando a mesma solicitação.
- **SC-006**: Os testes de store e trace podem ser executados sem acesso à rede ou a credenciais do provedor de modelo.
- **SC-007**: Em testes determinísticos, saídas estruturadas vazias ou inválidas acionam no máximo uma tentativa alternativa, contam cada chamada e, se ambas falharem, identificam a etapa sem executar argumentos inválidos.

## Assumptions

- O arquivo JSON é a fonte de dados operacionais iniciais; cada execução hidrata uma cópia em memória. Alterações feitas por ferramentas são visíveis durante a execução atual, mas não alteram o arquivo nem persistem após o término.
- A arena executa as estratégias sequencialmente sobre a mesma solicitação e cenário de dados, evitando que uma estratégia altere o estado observado pela seguinte durante a comparação.
- O limite de iterações é fornecido à estratégia pela arena; quando não informado, a arena usa um valor padrão documentado no plano da feature.
- A duração medida é a latência total da execução da estratégia, em milissegundos; a contagem de chamadas considera cada chamada ao modelo, inclusive planejamento e replanejamento.
- A ferramenta `list_alerts` aceita `all` para retornar ambos os estados e usa `firing` quando `status` é omitido.
- A lista inicial de seis serviços e sete alertas é um cenário de demonstração e teste, não uma afirmação sobre dados de produção.
- `sev2` não possui equivalência definida no domínio; o operador deve usar uma das severidades aceitas.
- O diretório `specs/002-reflection-layer/plan.md`, indicado como contexto do projeto, não existe no workspace atual; as decisões técnicas serão definidas no plano desta feature.
