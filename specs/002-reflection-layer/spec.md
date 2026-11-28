# Feature Specification: Camada Reflection

**Feature Branch**: `002-reflection-layer`

**Created**: 2026-11-16

**Status**: Draft

**Input**: User description: "Camada Reflection: withReflection(strategy, opts) decora qualquer ReasoningStrategy: executa a base; um critico (mesmo modelo, saida estruturada {approved, feedback}) avalia a resposta contra as observações do trace; se reprovar, regenera com o feedback no contexto; para em approved ou maxReflections (default 2). Evento "critique" no trace; metricas somam as chamadas extras. Arena: reflect:react e reflect:plan-and-execute"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Revisar e aprimorar uma resposta operacional (Priority: P1)

Como operador, quero que uma estratégia verifique sua resposta com base nas observações coletadas e a revise quando necessário, para reduzir conclusões não sustentadas pelos dados operacionais.

**Why this priority**: Respostas fundamentadas e corrigidas são o principal valor da camada Reflection.

**Independent Test**: Envolver uma estratégia simulada, fornecer observações e controlar as decisões do crítico e as respostas revisadas; verificar aprovação, revisão, encerramento no limite, trace e métricas sem rede.

**Acceptance Scenarios**:

1. **Given** uma estratégia base que retorna resposta, trace e métricas, **When** o crítico aprova a resposta com base nas observações, **Then** a resposta é retornada sem regeneração e o trace inclui a crítica.
2. **Given** uma resposta não aprovada, **When** ainda há ciclos de reflexão disponíveis, **Then** uma nova resposta é produzida com o feedback e as observações no contexto, sem repetir as ações da estratégia base.
3. **Given** uma resposta que continua não aprovada ao alcançar o limite, **When** a reflexão termina, **Then** a camada regenera uma última vez com o feedback, retorna essa resposta sem avaliação adicional e registra no trace que ela não foi aprovada.
4. **Given** uma estratégia base com chamadas ao modelo, **When** a reflexão termina, **Then** suas métricas incluem também cada chamada do crítico e da regeneração.

---

### User Story 2 - Comparar estratégias com reflexão na arena (Priority: P2)

Como operador ou desenvolvedor, quero escolher versões refletidas das estratégias na arena, para comparar seus resultados com as estratégias base.

**Why this priority**: A arena permite avaliar a melhoria sem alterar o comportamento das estratégias não refletidas.

**Independent Test**: Executar a arena com seleções simuladas e verificar a seleção independente de `reflect:react` e `reflect:plan-and-execute`, suas respostas, traces e métricas.

**Acceptance Scenarios**:

1. **Given** uma solicitação e `reflect:react` selecionada, **When** a arena executa a estratégia, **Then** executa ReAct e aplica a revisão Reflection.
2. **Given** uma solicitação e `reflect:plan-and-execute` selecionada, **When** a arena executa a estratégia, **Then** executa Plan-and-Execute e aplica a revisão Reflection.
3. **Given** uma estratégia não refletida selecionada, **When** a arena a executa, **Then** seu comportamento permanece inalterado.

### Edge Cases

- `maxReflections` ausente usa 2; o valor 0 retorna o resultado base sem chamar o crítico; valores negativos ou não inteiros são rejeitados.
- Se o crítico não aprovar no último ciclo permitido, a resposta é regenerada com o feedback, retornada sem nova avaliação e identificada no trace como não aprovada.
- Uma falha ou saída estruturada inválida do crítico ou da regeneração deve ser explícita, nunca considerada aprovação.
- A regeneração não deve repetir ações ou ferramentas da estratégia base.
- Se o trace não tiver observações, o crítico só pode avaliar o que estiver presente no resultado e não deve inventar evidências.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: O sistema MUST oferecer `withReflection(strategy, opts)` para decorar qualquer estratégia que satisfaça o contrato de raciocínio existente.
- **FR-002**: A camada MUST executar a estratégia base uma vez e avaliar sua resposta usando um crítico configurado com o mesmo modelo.
- **FR-003**: O crítico MUST produzir uma decisão estruturada `{ approved, feedback }` e avaliar a resposta contra as observações disponíveis no trace.
- **FR-004**: Se a resposta não for aprovada e houver ciclos disponíveis, o sistema MUST gerar uma resposta revisada usando o pedido original, as observações e o feedback, sem repetir as ações ou ferramentas da estratégia base.
- **FR-005**: A reflexão MUST parar quando o crítico aprovar ou quando atingir `maxReflections`, cujo padrão é 2.
- **FR-006**: Cada avaliação MUST gerar um evento `critique` ordenado no trace, contendo a decisão e o feedback; os eventos e ações já existentes MUST ser preservados.
- **FR-007**: As métricas MUST incluir as chamadas da estratégia base, do crítico e de cada regeneração.
- **FR-008**: A arena MUST aceitar `reflect:react` e `reflect:plan-and-execute` como seleções, mantendo inalterado o comportamento das seleções não refletidas.
- **FR-009**: Ao atingir `maxReflections` com uma crítica não aprovada, o sistema MUST regenerar uma última vez com o feedback recebido e retornar essa resposta sem uma avaliação adicional; ela MUST permanecer identificada como não aprovada.
- **FR-010**: O store, o crítico, a ordem de ciclos e as métricas MUST ser testáveis deterministicamente sem chamadas de rede.

### Key Entities

- **Estratégia refletida**: Uma estratégia base decorada com avaliação crítica e regeneração limitada.
- **Decisão de crítica**: Aprovação booleana e feedback que justifica aprovação ou orienta uma revisão.
- **Ciclo de reflexão**: Uma avaliação da resposta e, quando reprovada, a regeneração contextual correspondente.
- **Evento de crítica**: Um registro ordenado da decisão e feedback do crítico no trace da execução.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Em todas as execuções determinísticas aprovadas na primeira avaliação, a resposta base é retornada sem regeneração e o total inclui exatamente uma chamada de crítico.
- **SC-002**: Em todas as execuções determinísticas reprovadas, o número de avaliações e regenerações nunca ultrapassa `maxReflections`; o trace registra cada avaliação.
- **SC-003**: Em todas as execuções, `llmCalls` equivale à soma das chamadas da estratégia base, do crítico e das regenerações realizadas.
- **SC-004**: Em 100% dos testes, regenerar uma resposta não repete ações nem efeitos colaterais da estratégia base.
- **SC-005**: A arena executa corretamente as duas seleções refletidas e mantém as estratégias base disponíveis sem alteração.

## Assumptions

- `maxReflections` é um inteiro não negativo; zero desativa avaliações e regenerações e retorna diretamente o resultado da estratégia base.
- Crítico e regenerador usam a mesma configuração de modelo da estratégia decorada.
- Cada rejeição inicia uma regeneração contextual; `maxReflections` limita o número de avaliações e regenerações pareadas. Após a última regeneração no limite, não há nova avaliação.
- Uma resposta final que não tenha aprovação explícita não deve ser apresentada como aprovada.
