# PJRadar

Radar de Editais, Termos de Referência (TdRs) e Assistente de Propostas para serviços técnicos de **Gestão Ambiental / Caatinga** e **TI / Engenharia de Dados** (2024–2026).

## Estrutura Atual

- `_scraper_utils.py`: biblioteca compartilhada de coleta, detecção de ano (`2024`, `2025`, `2026`), download validado (magic bytes / deduplicação SHA-256) e geração de manifestos.
- `scripts/`:
  - `complement_all.py`: coletores específicos (FUNBIO, FINATEC, FUNPEC, FADESP, FEP, FGD, FUNETEC-PB, FADEX, PaqTcPB, FUNDEPES, FAPESE, ISPN, IEB, Associação Caatinga, IPE, WWF-Brasil, CI-Brasil, FBDS, ICMBio/MMA).
  - `fix_fapex.py`: coletor paginado para FAPEX (Editais e Portal da Licitação).
  - `audit_and_index.py`: auditoria de integridade e geração do índice geral.
  - `run_funnel.py`: funil de 4 etapas (`PyMuPDF` + `SQLite FTS5`) para triagem de ruído, classificação nos eixos (`HIBRIDO_TI_AMBIENTAL`, `TI_DADOS`, `AMBIENTAL_CAATINGA`) e extração de objetos/valores/prazos.
  - `build_funnel_html.py`: gerador do painel HTML offline interativo.
- `INDICE_GERAL_EDITAIS_2024_2026.md` / `.json`: catálogo consolidado das 28 entidades (15.068 itens auditados).
- `FUNIL_OPORTUNIDADES_FILTRADAS.md` / `.html` / `funil_oportunidades_filtradas.csv`: oportunidades filtradas (1.930 itens nos eixos-alvo).

## Aplicação na Cloudflare (`src/`, `public/`)

Worker com API + painel estático, D1 (SQLite + FTS5), R2, Cron semanal e LLMs.

| Arquivo | Papel |
|---|---|
| `src/index.ts` | Rotas da API e o handler do Cron |
| `src/auth.ts` | Controle de acesso: Cloudflare Access (JWT conferido) ou token Bearer |
| `src/llm/` | Provedores (Gemini, DeepSeek, Qwen, Workers AI) e roteamento com fallback |
| `src/radar/` | Fontes do radar semanal, classificação, gravação sem duplicatas e boletim |
| `src/editais.ts` | Busca FTS5 e editais semelhantes |
| `src/chat.ts` | Contexto do assistente (perfil + edital-alvo + semelhantes + histórico) |
| `src/perfil.ts` | Perfil técnico do proponente (sobrescrevível pelo segredo `PERFIL_PROPONENTE`) |
| `test/` | Testes (Vitest): `npm run verificar` roda tipos + testes, e o CI também |

### Acesso (obrigatório)

Nenhuma rota de `/api/*` responde sem identificação, exceto `/api/health`. Configure **pelo menos uma**:

1. **Cloudflare Access** (recomendado): Zero Trust → Access → Applications → *Self-hosted*, domínio
   `pjradar.terrasolta.eco.br`, política "e-mails permitidos". Depois:
   `wrangler secret put ACCESS_TEAM_DOMAIN` (ex.: `minhaequipe.cloudflareaccess.com`) e
   `wrangler secret put ACCESS_AUD` (o *Application Audience Tag*). O Worker confere a assinatura do JWT.
2. **Token**: `openssl rand -base64 32 | wrangler secret put PJRADAR_API_TOKEN` e cole o mesmo valor no
   botão **Token** do painel (ou use `Authorization: Bearer ...` em scripts).

Sem nenhum dos dois, a API responde 503. `workers_dev` e as URLs de prévia ficam desligados para que não
exista um endereço fora do Access.

### Provedores de LLM

| Provedor | Segredo | Modelos (padrão primeiro) | Observações |
|---|---|---|---|
| Google Gemini | `GEMINI_API_KEY` | `gemini-3.8-flash`, `-flash-lite`, `-pro`, `gemini-2.5-pro` | Em pico (503), tenta o flash-lite uma vez |
| DeepSeek | `DEEPSEEK_API_KEY` | `deepseek-flash`, `deepseek-v4-pro` | 1M de contexto; raciocínio desligado salvo a caixa "Raciocínio" |
| Alibaba Qwen | `DASHSCOPE_API_KEY` | `qwen3.7-plus`, `qwen4-max`, `qwen4-max-preview`, `qwen3.8-flash`, `qwen-plus` | Endpoint internacional (Singapura) em `DASHSCOPE_BASE_URL`; a chave precisa ser da mesma região |
| Workers AI | (nenhum) | Llama 3.3 70B, DeepSeek V4 Flash, Qwen 3.8 27B, gpt-oss-120b | Roda na conta Cloudflare; última rede de segurança |

- Ordem do fallback: o provedor escolhido na tela, depois `LLM_ORDEM` (padrão `gemini,deepseek,qwen,workers-ai`),
  pulando quem não tem chave. A resposta informa as tentativas.
- Chave própria digitada no painel vale só para o provedor escolhido; se for recusada, o erro aparece (não cai
  em silêncio para a chave do servidor).
- **AI Gateway (opcional)**: defina `AI_GATEWAY_ID` e `CF_ACCOUNT_ID` para Gemini e DeepSeek passarem pelo
  gateway (logs, cache, custos); `CF_AIG_TOKEN` se o gateway for autenticado.
- Modelos de cada provedor mudam com frequência: confira `deepseek` em `GET https://api.deepseek.com/models` e a
  lista do Model Studio antes de trocar os padrões em `wrangler.jsonc` (`DEEPSEEK_MODEL`, `QWEN_MODEL`).

### Radar semanal

Segunda às 08h BRT (`0 11 * * 1`) ou pelo botão do painel. Cada fonte roda isolada (timeout de 15 s), o boletim
mostra quais falharam, links repetidos são barrados pelo índice único de `source_url` e o FTS5 é gravado no mesmo
batch do edital. Para receber por e-mail: verifique o destinatário no Email Routing de `terrasolta.eco.br` e
descomente o bloco `send_email` em `wrangler.jsonc`.

### Banco (D1)

As migrações são aplicadas com `wrangler d1 execute --file` (o banco remoto não usa a tabela `d1_migrations`).
**Não rode `wrangler d1 migrations apply` no remoto**: a `0002_seed_kb.sql` apaga e recria a tabela `editais`.

```bash
npm run db:remote:0003      # migração 0003 (uma vez)
npm run db:remote:0004      # migração 0004 do funil Kanban (uma vez)
```

### Desenvolvimento local

```bash
npm ci
cp .dev.vars.example .dev.vars   # defina PJRADAR_API_TOKEN ou PERMITIR_SEM_AUTH=true
npm run db:local:init            # cria o D1 local com a base de 120 editais
npm run dev                      # o Workers AI só funciona em modo remoto
npm run verificar                # tipos + testes
```

### Ordem do deploy desta versão

1. Configurar o acesso (Access ou `PJRADAR_API_TOKEN`), **antes** do deploy, senão a API responde 503.
2. `npm run db:remote:0003` e `npm run db:remote:0004`
3. `npm run deploy`
4. Opcional: `wrangler secret put DEEPSEEK_API_KEY` / `DASHSCOPE_API_KEY`.

## Próximos passos

- Extração estruturada de editais novos do radar (hoje entram só título, trecho e link) com LlamaParse ou Workers AI.
- Busca semântica com Vectorize para "editais semelhantes".
- Respostas em streaming no chat para propostas longas.
- Arquivar os scripts Python antigos (`scripts/*_v2..v4.py`) que já não são usados.
