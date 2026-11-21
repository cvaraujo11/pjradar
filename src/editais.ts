/** Consultas de editais no D1 (busca FTS5 e semelhantes). */

export interface EditalRow {
  id: number;
  entity: string;
  year: string;
  axis: string;
  modality: string;
  status_window: string;
  score: number;
  title: string;
  filename: string;
  source_url: string;
  r2_key: string;
  max_value_brl: number;
  max_value_str: string;
  deadline_hint: string;
  objeto: string;
  habilitacao: string;
  criterios: string;
  tables_json: string;
  full_text: string;
  updated_at: string;
}

const COLUNAS_RESUMO = `e.id, e.entity, e.year, e.axis, e.modality, e.status_window, e.score,
  e.title, e.filename, e.source_url, e.r2_key, e.max_value_brl,
  e.max_value_str, e.deadline_hint, substr(e.objeto, 1, 320) AS objeto, e.updated_at`;

/** Ordem de prioridade das janelas: novidades do radar e itens com prazo aberto primeiro. */
const ORDEM_JANELA = `CASE e.status_window
  WHEN 'NOVO_RADAR' THEN 0
  WHEN 'ABERTO_OU_PRAZO_NOV_DEZ_2026' THEN 1
  WHEN 'RECENTE_2026' THEN 2
  ELSE 3 END`;

/** Converte a busca digitada em consulta FTS5 segura (só letras e números, prefixo, AND). */
export function consultaFts(bruta: string): string {
  const termos = bruta
    .trim()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2)
    .slice(0, 8);
  return termos.map((t) => `"${t}"*`).join(" AND ");
}

const PALAVRAS_VAZIAS = new Set([
  "para", "com", "dos", "das", "que", "uma", "por", "sobre", "projeto", "edital", "termo", "referencia",
  "referência", "contratacao", "contratação", "servico", "serviço", "servicos", "serviços", "tecnico",
  "técnico", "tecnica", "técnica", "especializada", "especializado", "ambito", "âmbito", "brasil",
  "nacional", "processo", "seletivo", "chamada", "publica", "pública", "anexo", "anexos",
]);

export function palavrasParaSemelhantes(edital: Pick<EditalRow, "title" | "objeto">): string {
  const palavras = Array.from(
    new Set(
      `${edital.title} ${edital.objeto}`
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 4 && !PALAVRAS_VAZIAS.has(w))
    )
  ).slice(0, 7);
  return palavras.map((w) => `"${w}"`).join(" OR ");
}

export interface FiltrosBusca {
  q?: string;
  axis?: string;
  modality?: string;
  year?: string;
  entity?: string;
  status_window?: string;
  limit: number;
  offset: number;
}

export async function buscarEditais(db: D1Database, f: FiltrosBusca) {
  const condicoes: string[] = [];
  const valores: Array<string | number> = [];
  const filtros: Array<[keyof FiltrosBusca, string]> = [
    ["axis", "e.axis"],
    ["modality", "e.modality"],
    ["year", "e.year"],
    ["entity", "e.entity"],
    ["status_window", "e.status_window"],
  ];
  for (const [campo, coluna] of filtros) {
    const v = f[campo];
    if (typeof v === "string" && v) {
      condicoes.push(`${coluna} = ?`);
      valores.push(v);
    }
  }

  const fts = f.q ? consultaFts(f.q) : "";
  if (fts) {
    const sql = `SELECT ${COLUNAS_RESUMO}
      FROM editais_fts JOIN editais e ON e.id = editais_fts.edital_id
      WHERE editais_fts MATCH ?${condicoes.length ? ` AND ${condicoes.join(" AND ")}` : ""}
      ORDER BY ${ORDEM_JANELA}, bm25(editais_fts), e.score DESC
      LIMIT ? OFFSET ?`;
    return (await db.prepare(sql).bind(fts, ...valores, f.limit, f.offset).all()).results ?? [];
  }
  const sql = `SELECT ${COLUNAS_RESUMO}
    FROM editais e
    ${condicoes.length ? `WHERE ${condicoes.join(" AND ")}` : ""}
    ORDER BY ${ORDEM_JANELA}, e.year DESC, e.score DESC, e.updated_at DESC
    LIMIT ? OFFSET ?`;
  return (await db.prepare(sql).bind(...valores, f.limit, f.offset).all()).results ?? [];
}

export async function obterEdital(db: D1Database, id: number): Promise<EditalRow | null> {
  return db.prepare("SELECT * FROM editais WHERE id = ?").bind(id).first<EditalRow>();
}

export async function editaisSemelhantes(db: D1Database, alvo: EditalRow, limite = 5): Promise<EditalRow[]> {
  const colunas = `e.id, e.entity, e.year, e.axis, e.modality, e.status_window, e.score, e.title, e.filename,
    e.source_url, e.r2_key, e.max_value_brl, e.max_value_str, e.deadline_hint, e.objeto, e.habilitacao,
    e.criterios, e.tables_json, '' AS full_text, e.updated_at`;
  const consulta = palavrasParaSemelhantes(alvo);
  if (consulta) {
    try {
      const r = await db
        .prepare(
          `SELECT ${colunas}
           FROM editais_fts JOIN editais e ON e.id = editais_fts.edital_id
           WHERE editais_fts MATCH ? AND e.id != ?
           ORDER BY (e.axis = ?) DESC, (e.modality = ?) DESC, bm25(editais_fts)
           LIMIT ?`
        )
        .bind(consulta, alvo.id, alvo.axis, alvo.modality, limite)
        .all<EditalRow>();
      if (r.results?.length) return r.results;
    } catch (err) {
      console.error(JSON.stringify({ message: "semelhantes_fts_falhou", erro: String(err) }));
    }
  }
  const r = await db
    .prepare(
      `SELECT ${colunas} FROM editais e WHERE e.id != ?
       ORDER BY (e.axis = ?) DESC, (e.modality = ?) DESC, e.score DESC LIMIT ?`
    )
    .bind(alvo.id, alvo.axis, alvo.modality, limite)
    .all<EditalRow>();
  return r.results ?? [];
}

export async function editaisPorIds(db: D1Database, ids: number[]): Promise<EditalRow[]> {
  if (ids.length === 0) return [];
  const r = await db
    .prepare(
      `SELECT id, entity, year, axis, modality, title, max_value_str, deadline_hint, objeto, habilitacao,
              criterios, tables_json, substr(full_text, 1, 3500) AS full_text
       FROM editais WHERE id IN (${ids.map(() => "?").join(",")})`
    )
    .bind(...ids)
    .all<EditalRow>();
  return r.results ?? [];
}
