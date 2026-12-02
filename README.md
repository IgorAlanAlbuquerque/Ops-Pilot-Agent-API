# OpsPilot

OpsPilot é um assistente para resposta a incidentes. O cliente web War Room fica em `web/`.

## Publicação no GitHub Pages

A aplicação é compilada e publicada pelo workflow [`.github/workflows/deploy.yml`](./.github/workflows/deploy.yml):

- Pushes para `main` iniciam a publicação automaticamente.
- Pessoas mantenedoras também podem iniciar **Deploy to GitHub Pages** manualmente na aba Actions, usando **Run workflow**.
- O workflow compila a aplicação Vite em `web/` e publica somente `web/dist`.
- O build Vite usa o subcaminho do site de projeto, então a aplicação e seus recursos funcionam em `/<nome-do-repositório>/`.

### Configuração inicial

1. Abra **Settings → Pages**.
2. Em **Build and deployment**, selecione **GitHub Actions** como origem.
3. Confirme que Actions está habilitado para o repositório.

O workflow declara somente as permissões necessárias para `GITHUB_TOKEN`: `contents: read` para checkout e build; `pages: write` e `id-token: write` para publicação. Não são necessários secrets da aplicação nem tokens de acesso pessoal para publicar este site estático.

### Encontrar o site publicado

Abra a execução bem-sucedida mais recente na aba **Actions**. O job de deploy publica o site no ambiente `github-pages` e mostra a URL no link do ambiente e no output `page_url`.

### Diagnóstico de problemas

- **Workflow não iniciou**: confirme que a alteração foi enviada para `main` ou inicie o workflow manualmente pela aba Actions.
- **Build falhou**: consulte os logs do job de build; ele instala a partir de `web/package-lock.json` e executa typecheck, testes e build de produção.
- **Artefato não foi enviado**: confirme que o build passou e que o caminho do artefato é `web/dist`.
- **Erro de permissão ou Pages**: confirme que Pages está habilitado com **GitHub Actions** como origem e que as permissões de build e deploy estão presentes no workflow.
- **Página em branco ou recursos ausentes**: confirme que o `base` de produção do Vite corresponde ao nome do repositório na URL.
- **URL de publicação não aparece**: abra o ambiente `github-pages` no job de deploy e confirme que a etapa de publicação terminou com sucesso.

## Conectar à API local com Cloudflare Quick Tunnel

Este fluxo é apenas para desenvolvimento e testes. O Quick Tunnel cria uma URL pública temporária para a API local; qualquer pessoa que tenha essa URL pode acessá-la. A API ainda não tem autenticação da aplicação, então não use o túnel com dados ou operações de produção. CORS não substitui autenticação.

### Instalar o cloudflared no Windows

1. Baixe e instale o MSI de 64 bits pela página oficial de [downloads do Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/).
2. Abra um novo PowerShell e confirme a instalação:

   ```powershell
   cloudflared --version
   ```

### Iniciar API e túnel

Na raiz do repositório, abra um PowerShell para iniciar a API. Substitua `<owner>` pelo usuário/organização que hospeda o Pages; use somente a origem, sem o caminho `/Ops-Pilot-Agent-API/`:

```powershell
$env:OPSPILOT_CORS_ORIGINS = 'https://<owner>.github.io'
npm run dev
```

Mantenha esse terminal aberto. Em outro PowerShell, encaminhe o túnel para a API local:

```powershell
cloudflared tunnel --url http://localhost:3000
```

Copie a URL HTTPS `https://....trycloudflare.com` mostrada no terminal. No frontend publicado, abra **Configurações da API**, clique em **Colar URL copiada** e salve. Também é possível colar ou digitar a URL manualmente. A interface acrescenta `/opspilot/` à base da API.

A URL do Quick Tunnel é temporária e pode mudar quando o processo é reiniciado; nesse caso, copie a URL nova e atualize a configuração. Encerre a API e o túnel com `Ctrl+C` quando terminar.
