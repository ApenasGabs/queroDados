# QueroDados v2

Worker Docker de coleta de imóveis em **Campinas/SP** (**Compra** e **Aluguel**), priorizando anúncios **mais recentes** dentro da faixa de preço configurada, para alimentar o [`ApenasGabs/querocasa`](https://github.com/ApenasGabs/querocasa).

## Arquitetura

- **Browserless CDP (`playwright-core`)**: conecta ao Browserless do Homelab Dell sem rodar Chromium dentro do worker.
- **Fontes plugáveis**:
  - **OLX** (`sale` e `rent`) — cards estruturados com `aria-label` e datas relativas.
  - **ZAP Imóveis** (`sale`; trata bloqueios Cloudflare graciosamente sem tentativa de bypass) — extração via `JSON-LD ItemList`.
  - **VivaReal** (`rent` e `sale`) — mesmo formato `JSON-LD ItemList`, ótima cobertura para aluguel.
  - **Chaves na Mão** (`sale` e `rent`) — extração via `JSON-LD RealEstateListing` enriquecida com atributos estruturados dos cards DOM.
- **Ingestão HTTP**: envia lotes para `POST /api/ingest/*` do `querocasa` com Bearer token (`INGEST_API_KEY`), retry exponencial e **zero links sintéticos `house-item-N`**.
- **Agendamento + Controle**: daemon `node-cron` + HTTP na porta `3014`:
  - `GET /healthz`: status, último ciclo, cron e fontes ativas.
  - `POST /trigger` (Bearer): dispara coleta sob demanda (aceita `?sources=olx&modes=rent&maxPages=2`), com lock anti-concorrência.

## Uso local

```bash
npm install
npm run check
npm test
npm run scrape:dry
```

## Deploy no Homelab Dell (ZimaOS)

```bash
mkdir -p /DATA/AppData/querodados
# Configure /DATA/AppData/querodados/.env com INGEST_API_KEY (chmod 600)
docker compose up -d --build
```
