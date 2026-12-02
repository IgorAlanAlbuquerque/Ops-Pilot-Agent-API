---
applyTo: "web/**"
---

# Diretrizes de interface web

## Hierarquia visual

- Estabeleça uma hierarquia clara com títulos, subtítulos, rótulos, conteúdo e ações.
- Use uma única hierarquia de títulos por página e mantenha a ordem semântica de `h1` a `h6`.
- Destaque o conteúdo principal e reduza o peso visual de metadados e informações secundárias.
- Agrupe elementos relacionados e separe grupos de informações com espaçamento ou divisores discretos.
- Priorize uma ação principal por área ou fluxo; ações secundárias devem ser menos destacadas.
- Use listas e tabelas para dados repetitivos, mantendo alinhamento, legibilidade e comparação fácil.
- Em telas pequenas, preserve o conteúdo essencial antes de recomendações, detalhes e ações secundárias.

## Escala de espaçamento

- Use uma escala consistente, preferencialmente baseada em múltiplos de 4 px.
- Exemplo de escala: `4`, `8`, `12`, `16`, `24`, `32`, `48` e `64 px`.
- Use espaçamento menor dentro de componentes e maior entre seções ou grupos distintos.
- Reutilize tokens de espaçamento existentes em vez de criar valores arbitrários.
- Não use espaçamento negativo, margens ou larguras fixas que quebrem o layout responsivo.
- Defina larguras máximas legíveis para textos e componentes; evite linhas excessivamente longas.
- Preserve respiro visual em formulários, cards, tabelas e navegação sem produzir áreas vazias sem propósito.

## Estados vazios

- Todo estado vazio deve explicar o que aconteceu e o que o usuário pode fazer em seguida.
- Use uma mensagem curta, um título claro e uma ação útil quando houver uma próxima etapa.
- Diferencie corretamente: ausência inicial de dados, filtro sem resultados, busca sem correspondências e falha de carregamento.
- Não use apenas imagens decorativas ou texto genérico como “Sem dados”.
- Preserve o mesmo layout principal da página e evite saltos visuais abruptos.

## Estados de carregamento

- Use `aria-busy="true"` em áreas que estejam sendo atualizadas.
- Prefira skeletons próximos ao formato real do conteúdo para carregamentos previsíveis.
- Use indicadores de progresso quando houver duração ou progresso estimável.
- Preserve o tamanho do layout durante o carregamento para evitar deslocamentos indevidos.
- Desabilite ações que poderiam repetir uma operação já em andamento e informe o motivo.

## Estados de erro

- Apresente erros próximos ao campo ou conteúdo afetado.
- Explique o problema em linguagem clara, indique como corrigir e ofereça uma ação de recuperação.
- Não use apenas cor para comunicar erro; inclua texto e, quando apropriado, ícones com significado acessível.
- Associe mensagens de validação aos campos por meio de `aria-describedby`.
- Marque campos inválidos com `aria-invalid="true"`.
- Falhas de rede ou servidor devem permitir nova tentativa sem perder dados inseridos pelo usuário.
- Concentre o foco no início da notificação ou no primeiro campo inválido quando uma validação falhar.

## Dark mode

- Use tokens semânticos para cores, superfícies, texto, bordas, estados e foco.
- Não use apenas a inversão automática de cores para implementar dark mode.
- Garanta contraste adequado em fundos, textos, ícones, campos e estados interativos.
- Evite sombras fortes e fundos muito contrastantes em dark mode; preserve profundidade por meio de superfícies e bordas.
- Inclua suporte completo aos estados hover, active, focus, disabled, selecionado e de erro.
- Respeite `prefers-color-scheme` e permita que a preferência do usuário seja persistida quando houver seletor manual.
- Use a mesma hierarquia visual e os mesmos componentes nos dois temas.

## Acessibilidade

- Use HTML semântico e elementos nativos antes de atributos ou componentes customizados.
- Todo controle interativo deve ser operável por teclado e ter ordem de foco lógica.
- Exiba foco visível com contraste suficiente e nunca remova o outline sem fornecer substituto equivalente.
- Botões devem ser usados para ações; links devem representar navegação.
- Use rótulos persistentes e associados em campos de formulário.
- Forneça alternativas textuais para imagens com significado e marque imagens decorativas adequadamente.
- Mantenha nomes acessíveis claros e únicos para controles, links e áreas interativas.
- Use `aria-live="polite"` para atualizações não urgentes e `aria-live="assertive"` apenas para alertas críticos.
- Não mova o foco, exceto em resposta a uma ação explícita ou mudança de contexto necessária.
- Garanta contraste WCAG AA para texto, ícones funcionais e estados de interação.
- Forneça área de toque adequada, preferencialmente com pelo menos `44 × 44 px`.
- Não comunique estado apenas por cor, posição ou movimento.
- Respeite `prefers-reduced-motion`; remova animações não essenciais para usuários que ativarem essa preferência.
- Teste navegação por teclado, zoom, leitores de tela e layouts responsivos.
