# Feature Specification: GitHub Pages Deploy

**Feature Branch**: `[020-github-pages-deploy]`

**Created**: 2026-12-02

**Status**: Draft

**Input**: User description: "Deploy do web/ no Pages via Actions: upload-pages-artifact + deploy-pages, permissions, README"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Publicar a aplicação web (Priority: P1)

Uma pessoa mantenedora integra uma alteração à branch principal e espera que a versão atual do War Room seja compilada e publicada no GitHub Pages sem etapas manuais. Também pode iniciar uma publicação manual quando necessário.

**Why this priority**: A publicação automática é o objetivo principal e torna a interface web acessível aos operadores.

**Independent Test**: Executar o workflow de publicação numa branch de teste e confirmar que o build é gerado, enviado como artefato do Pages e publicado na URL do projeto.

**Acceptance Scenarios**:

1. **Given** uma alteração válida foi integrada à branch principal, **When** o workflow de publicação é executado, **Then** a aplicação é compilada e publicada no Pages.
2. **Given** uma pessoa mantenedora precisa republicar sem novo commit, **When** inicia o workflow manualmente, **Then** o mesmo processo de build e publicação é executado.
3. **Given** a compilação falha, **When** o workflow é executado, **Then** a publicação não prossegue e a execução informa falha.
4. **Given** a publicação termina com sucesso, **When** o operador abre a URL publicada, **Then** a aplicação e seus recursos estáticos carregam sob o caminho do Pages do repositório.

---

### User Story 2 - Configurar e compreender a publicação (Priority: P2)

Uma pessoa mantenedora consulta o README para ativar o Pages com GitHub Actions, entender o endereço publicado e diagnosticar falhas comuns da publicação.

**Why this priority**: A documentação reduz erros de configuração e permite que outra pessoa mantenedora opere o processo sem conhecimento prévio da implementação.

**Independent Test**: Seguir as instruções do README num repositório habilitado para Pages e verificar que a pessoa encontra a configuração necessária, a URL e o estado do workflow.

**Acceptance Scenarios**:

1. **Given** Pages ainda não está configurado, **When** a pessoa lê o README, **Then** encontra a configuração de Pages para publicação via Actions e as permissões necessárias.
2. **Given** a publicação terminou, **When** a pessoa consulta o README, **Then** encontra como determinar a URL publicada e verificar o resultado no workflow.
3. **Given** uma publicação falhou, **When** a pessoa consulta o README, **Then** encontra verificações para build, artefato e configuração do Pages.
4. **Given** uma pessoa revisa o workflow, **When** verifica suas permissões, **Then** encontra somente `contents: read`, `pages: write` e `id-token: write`, sem secrets desnecessários.

### Edge Cases

- O build falha ou não produz o diretório de saída esperado.
- O workflow não possui permissões suficientes para publicar no Pages.
- O Pages do repositório não está habilitado para receber publicações por Actions.
- Uma execução antiga e uma nova publicação coincidem; a mais recente não deve ser substituída por um deploy atrasado.
- A aplicação e os recursos estáticos devem funcionar no subcaminho do site de projeto do GitHub Pages.
- O README não deve exigir nem recomendar credenciais secretas para publicar um site estático público.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST build the web application from the `web/` project when changes are integrated into the default branch.
- **FR-002**: System MUST allow a maintainer to start the same build and publish process manually.
- **FR-003**: System MUST publish only after a successful production build.
- **FR-004**: System MUST upload the generated static site using the official `actions/upload-pages-artifact` action.
- **FR-005**: System MUST deploy the uploaded artifact using the official `actions/deploy-pages` action.
- **FR-006**: The publishing workflow MUST request only `contents: read`, `pages: write`, and `id-token: write` permissions.
- **FR-007**: The publishing workflow MUST target the GitHub Pages deployment environment and expose the resulting site URL in the workflow result.
- **FR-008**: Concurrent publishing runs MUST not allow an older run to replace a newer deployment.
- **FR-009**: The deployed application and its static assets MUST resolve under the repository's GitHub Pages project-site path.
- **FR-010**: The README MUST explain how to enable Pages with GitHub Actions, how publication is triggered, where to find the published URL, and how to troubleshoot common failures.
- **FR-011**: The README MUST identify required workflow permissions and MUST NOT instruct maintainers to add unnecessary secrets for a public static-site deployment.
- **FR-012**: The workflow MUST report build or deployment failures as failed runs and MUST NOT report success when publication did not complete.

### Key Entities *(include if feature involves data)*

- **Execução de publicação**: Um workflow acionado por integração à branch padrão ou manualmente, com estado, origem e resultado.
- **Artefato Pages**: O conjunto estático gerado pelo build e transferido para o serviço de publicação.
- **Ambiente Pages**: O destino GitHub Pages que recebe o artefato e fornece a URL publicada.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% das integrações elegíveis à branch padrão iniciam o workflow de publicação sem ação manual.
- **SC-002**: 100% das execuções com build malsucedido terminam sem executar uma publicação.
- **SC-003**: Após um workflow bem-sucedido, a URL de Pages fica disponível no resultado da execução e carrega a aplicação.
- **SC-004**: Uma pessoa mantenedora consegue localizar as etapas para habilitar o Pages e encontrar a URL publicada em menos de 5 minutos usando apenas o README.
- **SC-005**: Publicações concorrentes não fazem uma versão anterior substituir uma versão posterior já publicada.
- **SC-006**: Nenhum segredo de aplicação ou credencial pessoal é necessário para publicar a aplicação estática.

## Assumptions

- A branch padrão do repositório é `main`; caso seja renomeada, o gatilho do workflow e a documentação serão atualizados em conjunto.
- O site será publicado como GitHub Pages de projeto, no subcaminho que contém o nome do repositório.
- GitHub Pages está disponível e habilitado para o repositório; uma pessoa com permissão administrativa configura o source como GitHub Actions uma vez.
- A aplicação web é estática e sua compilação não exige credenciais ou acesso a dados de produção.
- A URL da API continua configurável na própria interface e não é embutida como segredo durante a compilação.
