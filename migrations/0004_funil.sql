-- 0004: funil Kanban de acompanhamento de editais.
CREATE TABLE IF NOT EXISTS pipeline (
  edital_id INTEGER PRIMARY KEY,
  stage TEXT NOT NULL DEFAULT 'triagem' CHECK (stage IN ('triagem', 'analisando', 'proposta', 'enviada', 'arquivada')),
  priority INTEGER NOT NULL DEFAULT 2 CHECK (priority IN (1, 2, 3)),
  deadline_date TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_pipeline_stage ON pipeline(stage, priority, updated_at DESC);
