-- Schema D1 para PJRadar (Editais + FTS5 + Propostas + Newsletters)
CREATE TABLE IF NOT EXISTS editais (
  id INTEGER PRIMARY KEY,
  entity TEXT NOT NULL,
  year TEXT NOT NULL,
  axis TEXT NOT NULL,
  modality TEXT NOT NULL,
  status_window TEXT NOT NULL,
  score REAL NOT NULL DEFAULT 0,
  title TEXT NOT NULL,
  filename TEXT NOT NULL,
  source_url TEXT DEFAULT '',
  r2_key TEXT NOT NULL,
  max_value_brl REAL DEFAULT 0,
  max_value_str TEXT DEFAULT '',
  deadline_hint TEXT DEFAULT '',
  objeto TEXT DEFAULT '',
  habilitacao TEXT DEFAULT '',
  criterios TEXT DEFAULT '',
  tables_json TEXT DEFAULT '[]',
  full_text TEXT DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_editais_entity ON editais(entity);
CREATE INDEX IF NOT EXISTS idx_editais_axis ON editais(axis);
CREATE INDEX IF NOT EXISTS idx_editais_modality ON editais(modality);
CREATE INDEX IF NOT EXISTS idx_editais_year ON editais(year);
CREATE INDEX IF NOT EXISTS idx_editais_window ON editais(status_window);
CREATE INDEX IF NOT EXISTS idx_editais_score ON editais(score DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS editais_fts USING fts5(
  edital_id UNINDEXED,
  entity,
  year,
  axis,
  modality,
  title,
  objeto,
  habilitacao,
  full_text
);

CREATE TABLE IF NOT EXISTS proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  edital_id INTEGER,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL,
  model_used TEXT NOT NULL,
  proposal_markdown TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS newsletters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  week_label TEXT NOT NULL,
  created_at TEXT NOT NULL,
  new_count INTEGER NOT NULL DEFAULT 0,
  digest_markdown TEXT NOT NULL,
  items_json TEXT NOT NULL DEFAULT '[]'
);
