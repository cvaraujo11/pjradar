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

## Próxima Fase — Plataforma na Cloudflare

1. **Extração Estruturada (`.json`)**: processar editais finalistas via **LlamaParse** para JSON padronizado (objeto, entregáveis, habilitação PJ, atestados, barema, orçamento).
2. **Armazenamento & Busca**: **Cloudflare R2** (`.json` e PDFs novos) + **Cloudflare D1** (SQLite + FTS5) + **Vectorize** (busca semântica por editais semelhantes).
3. **Assistente de Propostas**: **Cloudflare Workers** + Gemini API (Google AI Studio) para chat e geração de propostas técnicas a partir dos JSONs semelhantes e do portfólio técnico.
4. **Raspagem Semanal & Newsletter**: **Cron Triggers** + **Cloudflare Workflows** varrendo as 26 fontes ativas semanalmente e enviando resumo via **Cloudflare Email Service**, protegido por **Cloudflare Access**.
