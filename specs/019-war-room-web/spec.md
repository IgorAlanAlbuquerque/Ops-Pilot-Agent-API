# Feature Specification: War Room Web

**Feature Branch**: `[019-war-room-web]`

**Created**: 2026-12-02

**Status**: Draft

**Input**: User description: "War room web com interface de chat, trace tipado de raciocinio, aprovacao ou negacao de respostas 202 e configuracao da URL da API."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Conversar com o OpsPilot (Priority: P1)

Um operador de plantao abre a interface de war room, envia uma mensagem e recebe a resposta correspondente ao estado atual dos alertas e incidentes. A conversa permanece compreensivel e oferece feedback imediato durante o envio e em casos de falha.

**Why this priority**: O chat e a principal forma de usar o OpsPilot durante um incidente e precisa funcionar antes das demais capacidades.

**Independent Test**: Pode ser testado iniciando uma conversa, enviando uma mensagem e verificando a exibicao da resposta, do estado de envio e das mensagens de erro sem usar outras areas da interface.

**Acceptance Scenarios**:

1. **Given** o operador esta na tela principal, **When** envia uma mensagem valida, **Then** a mensagem aparece na conversa e uma resposta ou estado de espera correspondente aparece em seguida.
2. **Given** a API nao esta acessivel, **When** o operador envia uma mensagem, **Then** a interface informa o erro sem perder a mensagem digitada.
3. **Given** uma resposta esta em andamento, **When** o operador tenta enviar outra mensagem, **Then** a interface informa que a operacao anterior ainda esta ativa ou evita envios duplicados.

---

### User Story 2 - Inspecionar o raciocinio da resposta (Priority: P2)

Um operador recebe uma resposta que pode ser acompanhada de um rastreamento de raciocinio. Ele seleciona a opcao "Ver raciocinio" e abre uma visualizacao tipada que mostra os eventos relevantes da resposta em uma ordem compreensivel.

**Why this priority**: O trace permite entender como a resposta foi formada e apoiar decisoes durante incidentes sem expor detalhes soltos ou inconsistentes.

**Independent Test**: Pode ser testado com uma resposta que contenha trace tipado, abrindo e fechando a visualizacao e verificando que todos os eventos sao identificaveis por tipo.

**Acceptance Scenarios**:

1. **Given** uma resposta contem um trace, **When** o operador seleciona "Ver raciocinio", **Then** o trace abre em uma visualizacao separada ou expansivel.
2. **Given** o trace esta aberto, **When** o operador seleciona fechar ou voltar, **Then** a conversa permanece visivel e o estado anterior da pagina e preservado.
3. **Given** uma resposta nao contem trace, **When** o operador visualiza a resposta, **Then** a opcao "Ver raciocinio" nao e exibida como disponivel.
4. **Given** o trace contem eventos de tipos diferentes, **When** o operador o consulta, **Then** cada evento e apresentado com seu tipo, conteudo seguro e ordem temporal.

---

### User Story 3 - Aprovar ou negar uma resposta pendente (Priority: P2)

Quando a API informa que uma resposta requer revisao humana com status 202, o operador recebe um cartão de aprovacao ou negacao em vez de tratá-la como uma resposta comum.

**Why this priority**: Respostas pendentes de decisao humana precisam ter uma interacao explicita para evitar confusao operacional.

**Independent Test**: Pode ser testado simulando uma resposta pendente de revisao e verificando que o operador consegue aprovar ou negar antes de concluir o fluxo.

**Acceptance Scenarios**:

1. **Given** a API informa uma resposta pendente com status 202, **When** a interface recebe a resposta, **Then** um cartão apresenta a decisao com opcoes aprovar e negar.
2. **Given** o cartão pendente esta visivel, **When** o operador aprova, **Then** a decisao fica registrada na conversa e o fluxo correspondente prossegue.
3. **Given** o cartão pendente esta visivel, **When** o operador nega, **Then** a decisao fica registrada na conversa e o fluxo correspondente e encerrado ou ajustado.
4. **Given** o operador ja decidiu sobre o cartão, **When** ele visualiza novamente a conversa, **Then** botoes repetidos nao permitem alterar a decisao acidentalmente.

---

### User Story 4 - Configurar a API (Priority: P3)

Um operador abre a configuracao por meio de uma engrenagem, informa a URL da API e confirma a alteracao. A interface usa essa configuracao nas chamadas seguintes e informa quando a URL invalida ou inalcançavel.

**Why this priority**: A configuracao permite apontar a interface para ambientes diferentes sem recompilar ou publicar novamente.

**Independent Test**: Pode ser testado abrindo a configuracao, salvando uma URL valida e uma URL invalida e verificando o resultado em ambos os casos.

**Acceptance Scenarios**:

1. **Given** o operador abre a configuracao, **When** informa uma URL valida e salva, **Then** a URL fica configurada para chamadas seguintes.
2. **Given** o operador informa uma URL com formato invalido, **When** tenta salvar, **Then** a interface mostra uma orientacao clara e nao aceita a configuracao.
3. **Given** uma URL configurada nao pode ser alcançada, **When** o operador envia uma mensagem, **Then** a interface mostra o erro de conexao sem substituir a configuracao.

---

### Edge Cases

- O trace recebido pode estar vazio, incompleto ou conter eventos nao reconhecidos.
- A API pode responder com erro de validacao, rede indisponivel, autorizacao ou servidor indisponivel.
- O usuario pode enviar uma mensagem vazia ou composta apenas por espacos.
- O usuario pode reabrir a pagina e precisar recuperar ou perder conscientemente a conversa conforme a configuracao vigente.
- A URL configurada pode conter barras finais ou um prefixo de implantacao.
- A interface pode ser aberta em tela estreita, em zoom elevado ou sem suporte a preferencia de tema.
- A resposta 202 pode chegar fora da ordem ou quando o usuário já iniciou outra operacao.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST permitir ao operador enviar mensagens de texto para o chat.
- **FR-002**: System MUST impedir o envio de mensagens vazias ou compostas somente por espacos.
- **FR-003**: System MUST indicar quando uma mensagem esta sendo enviada ou aguardando resposta.
- **FR-004**: System MUST apresentar respostas da API como partes legíveis da conversa.
- **FR-005**: System MUST manter a mensagem digitada e o contexto da conversa quando uma requisicao falha.
- **FR-006**: System MUST mostrar estados vazios, de carregamento e de erro de forma explicativa.
- **FR-007**: Responses with a typed reasoning trace MUST offer a "Ver raciocinio" action.
- **FR-008**: System MUST abrir o trace em uma visualizacao navegavel, ordenada e fechavel.
- **FR-009**: System MUST apresentar eventos desconhecidos do trace sem perder a resposta principal.
- **FR-010**: A response with HTTP status 202 MUST be rendered as an approval or denial card.
- **FR-011**: System MUST permitir que o operador aprove ou negue uma resposta pendente uma unica vez.
- **FR-012**: System MUST registrar visualmente a decisao escolhida apos aprovar ou negar.
- **FR-013**: System MUST offer a settings action accessible from the gear control.
- **FR-014**: System MUST permitir configurar e persistir a URL da API entre acessos.
- **FR-015**: System MUST validar o formato da URL antes de salvar.
- **FR-016**: System MUST preservar a ultima configuracao valida quando uma nova URL for inalcançavel.
- **FR-017**: System MUST usar o prefixo `/opspilot/` como base observavel das chamadas da API configurada.
- **FR-018**: System MUST permitir chamadas entre origens do navegador e da API por meio de configuracao de compartilhamento de origem.
- **FR-019**: System MUST respeitar hierarquia visual, escala de espacamento, tema escuro e acessibilidade definidos nas instruções de design.
- **FR-020**: System MUST manter a interface utilizavel por teclado e com foco visível.

### Key Entities *(include if feature involves data)*

- **Conversa**: Sequencia de mensagens do operador e respostas relacionadas.
- **Mensagem**: Texto enviado ou recebido, estado de processamento e metadados opcionais.
- **Raciocinio tipado**: Conjunto ordenado de eventos associados a uma resposta.
- **Evento de raciocinio**: Unidade com tipo, conteudo seguro e posicao na sequencia.
- **Decisao pendente**: Representacao de uma resposta aguardando aprovacao ou negacao.
- **Configuracao da API**: URL configurada pelo operador e estado de validade.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Pelo menos 95% dos operadores conseguem enviar uma mensagem e identificar a resposta em uma tentativa.
- **SC-002**: Pelo menos 90% dos operadores conseguem abrir o trace de uma resposta em menos de 10 segundos.
- **SC-003**: Pelo menos 95% das respostas pendentes exibem cartão aprovar/negar sem exigir recarregamento da pagina.
- **SC-004**: O operador consegue alterar e salvar a URL da API em menos de 30 segundos.
- **SC-005**: Mensagens vazias sao bloqueadas antes do envio em 100% das tentativas.
- **SC-006**: URLs invalidas sao rejeitadas com uma orientacao compreensivel em 100% dos casos testados.
- **SC-007**: Em falhas de rede ou servidor, pelo menos 95% dos operadores reconhecem o erro e encontram uma acao de nova tentativa.
- **SC-008**: A interface principal, o trace e o cartão de decisao passam pelos testes de teclado e zoom sem perda de conteudo.
- **SC-009**: Estados vazios, de carregamento e de erro nao reduzem a taxa de conclusao do fluxo primario para menos de 90%.

## Assumptions

- A API ja define os formatos das respostas, incluindo trace tipado e resposta pendente.
- O operador possui acesso a uma instancia da API que pode ser configurada pela interface.
- O tema escuro e o tema claro devem preservar o mesmo fluxo e disponibilidade de recursos.
- O navegador usado suporta recursos modernos de interface e persistencia local.
- A conversa nao exige colaboracao simultanea entre operadores nesta versao.
- A URL da API sera configurada por ambiente ou pelo operador, sem autenticação adicional especificada nesta feature.
