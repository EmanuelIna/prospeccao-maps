# Prospecção Maps

Aplicação local em **Node.js + SQLite (`better-sqlite3`) + Playwright** para prospecção e extração de leads locais qualificados do Google Maps, com deduplicação automática, exportação em CSV e interface web local de alto contraste.

> **Privacidade:** Este repositório contém apenas o código-fonte, a interface e os scripts do motor. Nenhum banco de dados (`leads.db`), CSV ou dado de cliente é versionado aqui — todos os dados gerados ficam exclusivamente na máquina local (`.gitignore` bloqueia `*.db` e `*.csv`).

## Recursos principais

- **Banco SQLite local indexado (`leads.db`)**: índices em `place_id`, `telefone_limpo`, `status` e `nicho` para buscas instantâneas em milhares de registros.
- **Deduplicação automática**: ignora estabelecimentos já cadastrados por `place_id` ou telefone e continua rolando o feed do Google Maps até atingir a meta de novos leads inéditos.
- **Motor Playwright com seletores semânticos**: evita classes CSS ofuscadas, usando `div[role="feed"]`, `a[href*="/maps/place/"]`, `button[data-item-id^="phone:tel:"]` e `a[data-item-id="authority"]`.
- **Filtros configuráveis**:
  - Localização (cidade, estado ou bairro)
  - Lista editável de termos de busca + slug de demonstração (`/demo/[slug]?empresa=...`)
  - Mínimo e máximo de avaliações
  - Filtro de empresas **sem site próprio** (aceita sem website ou apenas Instagram, Facebook, Linktree, `wa.me`, etc.)
  - Validação de celular/WhatsApp brasileiro (`DDD + 9 + 8 dígitos`)
- **Interface web local (`http://localhost:3333`)**:
  - Configuração persistente com atualização automática dos links de WhatsApp ao salvar o template
  - Telemetria em tempo real via Server-Sent Events (SSE)
  - Busca instantânea com debounce, filtros por status/nicho e botão 1-clique para abrir WhatsApp (marcando o lead como `Contatado` com data/hora)
  - Exportação de `leads_novos.csv` (última rodada) e CSV filtrado (UTF-8 com BOM, separador `;`, pronto para Excel)
  - **Backup opcional no seu próprio repositório Git privado (ou fork privado)**: informe a URL do seu repositório na interface para salvar `leads.db` e `leads_novos.csv` de forma isolada (`.leads-backup/`, ignorado pelo `.gitignore`), sem nunca enviar dados para o repositório público do código.

## Pré-requisitos

- **Node.js 20+**
- **Chromium do Playwright** (`npx playwright install chromium`)

## Como rodar localmente

```bash
# 1. Instale as dependências
npm install

# 2. Instale o navegador Chromium do Playwright (caso ainda não tenha)
npx playwright install chromium

# 3. (Opcional) Defina a URL base do seu portfólio de demos
# Windows PowerShell:
$env:DEMO_BASE_URL = "https://seu-portfolio.exemplo.com"
# Linux / macOS:
export DEMO_BASE_URL="https://seu-portfolio.exemplo.com"

# 4. Inicie a interface local
npm start
```

Abra [http://localhost:3333](http://localhost:3333) no navegador.

> **Nota para npm 12+ (Windows/macOS/Linux):** caso o `better-sqlite3` informe que o script de build nativo foi bloqueado, execute:
> ```bash
> npm install-scripts approve better-sqlite3
> npm rebuild better-sqlite3
> ```

## Estrutura do projeto

```text
prospeccao-maps/
├── public/
│   ├── index.html       # Interface editorial de alto contraste
│   ├── styles.css       # Design system limpo (#F6F5F1 / #111210 / #C83E2B)
│   └── app.js           # Estado da UI, SSE ao vivo e tabela paginada
├── src/
│   ├── db.js            # SQLite (WAL), índices, queries e exportação CSV
│   ├── extractor.js     # Motor Playwright com deduplicação e filtros
│   ├── git-sync.js      # Backup opcional de leads.db/CSV para o repo privado do usuário
│   ├── server.js        # API REST + SSE + servidor estático (Express)
│   ├── utils.js         # Normalização, validação BR e geração de links
│   └── cli-extract.js   # Execução direta via linha de comando
├── scripts/
│   └── self-test.js     # Validação automatizada de ponta a ponta
├── .env.example
└── package.json
```

## Scripts

- `npm start` — sobe a interface web em `http://localhost:3333`
- `npm run extract` — executa uma rodada de extração diretamente pelo terminal
- `npm run verify` — executa o teste automatizado de UI + extração + auditoria do banco

## Licença

MIT
