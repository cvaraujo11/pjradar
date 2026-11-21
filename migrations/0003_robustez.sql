-- 0003: robustez do radar, rastreio dos provedores de LLM e status das fontes.

-- Um mesmo link não entra duas vezes (o radar usa INSERT OR IGNORE contando com este índice).
CREATE UNIQUE INDEX IF NOT EXISTS idx_editais_source_url_unico
  ON editais(source_url) WHERE source_url != '';
CREATE INDEX IF NOT EXISTS idx_editais_filename ON editais(lower(filename));
CREATE INDEX IF NOT EXISTS idx_editais_updated ON editais(updated_at DESC);

-- Itens que o radar inseriu antes desta versão recebiam a janela fixa "ABERTO_OU_PRAZO_NOV_DEZ_2026"
-- e score 25. Passam a "NOVO_RADAR", que não vence no fim do ano.
UPDATE editais SET status_window = 'NOVO_RADAR'
  WHERE r2_key LIKE 'radar/%' AND status_window = 'ABERTO_OU_PRAZO_NOV_DEZ_2026';

-- Qual provedor e quantos tokens cada proposta usou.
ALTER TABLE proposals ADD COLUMN provider TEXT NOT NULL DEFAULT '';
ALTER TABLE proposals ADD COLUMN tokens_in INTEGER;
ALTER TABLE proposals ADD COLUMN tokens_out INTEGER;
ALTER TABLE proposals ADD COLUMN created_by TEXT NOT NULL DEFAULT '';

-- Resultado de cada fonte na varredura (para saber quando um portal mudou de formato).
ALTER TABLE newsletters ADD COLUMN sources_json TEXT NOT NULL DEFAULT '[]';
