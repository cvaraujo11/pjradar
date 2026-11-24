/** Consultas de editais no D1 (busca FTS5 e semelhantes). */
import { ETAPAS_FUNIL, tabelaFunilAusente } from "./pipeline";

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
  pipeline_stage?: string;
  pipeline_priority?: number;
  pipeline_deadline?: string;
  pipeline_notes?: string;
  pipeline_updated_at?: string;
}

const COLUNAS_RESUMO = `e.id, e.entity, e.year, e.axis, e.modality, e.status_window, e.score,
  e.title, e.filename, e.source_url, e.r2_key, e.max_value_brl,
  e.max_value_str, e.deadline_hint, substr(e.objeto, 1, 320) AS objeto, e.updated_at`;

const COLUNAS_PIPELINE = `COALESCE(p.stage, 'triagem') AS pipeline_stage,
  COALESCE(p.priority, 2) AS pipeline_priority,
  COALESCE(p.deadline_date, '') AS pipeline_deadline,
  COALESCE(p.notes, '') AS pipeline_notes,
  COALESCE(p.updated_at, '') AS pipeline_updated_at`;

const COLUNAS_PIPELINE_PADRAO = `'triagem' AS pipeline_stage,
  2 AS pipeline_priority,
  '' AS pipeline_deadline,
  '' AS pipeline_notes,
  '' AS pipeline_updated_at`;

/** Ordem de prioridade das janelas: novidades do radar e itens com prazo aberto primeiro. */
export const ORDEM_JANELA = `CASE e.status_window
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
  stage?: string;
  limit: number;
  offset: number;
}

async function executarBusca(db: D1Database, f: FiltrosBusca, comPipeline: boolean) {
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

  if (comPipeline && typeof f.stage === "string" && f.stage) {
    if (f.stage === "ativos") {
      condicoes.push("p.stage IN ('analisando', 'proposta', 'enviada')");
    } else if (f.stage === "triagem") {
      condicoes.push("(p.stage IS NULL OR p.stage = 'triagem')");
    } else if ((ETAPAS_FUNIL as readonly string[]).includes(f.stage)) {
      condicoes.push("p.stage = ?");
      valores.push(f.stage);
    }
  }

  const colunas = `${COLUNAS_RESUMO}, ${comPipeline ? COLUNAS_PIPELINE : COLUNAS_PIPELINE_PADRAO}`;
  const joinPipeline = comPipeline ? " LEFT JOIN pipeline p ON p.edital_id = e.id" : "";
  const fts = f.q ? consultaFts(f.q) : "";
  if (fts) {
    const sql = `SELECT ${colunas}
      FROM editais_fts JOIN editais e ON e.id = editais_fts.edital_id${joinPipeline}
      WHERE editais_fts MATCH ?${condicoes.length ? ` AND ${condicoes.join(" AND ")}` : ""}
      ORDER BY ${ORDEM_JANELA}, bm25(editais_fts), e.score DESC
      LIMIT ? OFFSET ?`;
    return (await db.prepare(sql).bind(fts, ...valores, f.limit, f.offset).all()).results ?? [];
  }
  const sql = `SELECT ${colunas}
    FROM editais e${joinPipeline}
    ${condicoes.length ? `WHERE ${condicoes.join(" AND ")}` : ""}
    ORDER BY ${ORDEM_JANELA}, e.year DESC, e.score DESC, e.updated_at DESC
    LIMIT ? OFFSET ?`;
  return (await db.prepare(sql).bind(...valores, f.limit, f.offset).all()).results ?? [];
}

export async function buscarEditais(db: D1Database, f: FiltrosBusca) {
  try {
    return await executarBusca(db, f, true);
  } catch (err) {
    if (!tabelaFunilAusente(err)) throw err;
    if (f.stage && f.stage !== "triagem") return [];
    return executarBusca(db, f, false);
  }
}

export async function obterEdital(db: D1Database, id: number): Promise<EditalRow | null> {
  try {
    return await db
      .prepare(`SELECT e.*, ${COLUNAS_PIPELINE} FROM editais e LEFT JOIN pipeline p ON p.edital_id = e.id WHERE e.id = ?`)
      .bind(id)
      .first<EditalRow>();
  } catch (err) {
    if (!tabelaFunilAusente(err)) throw err;
    return db
      .prepare(`SELECT e.*, ${COLUNAS_PIPELINE_PADRAO} FROM editais e WHERE e.id = ?`)
      .bind(id)
      .first<EditalRow>();
  }
}

export async function listarEntidades(db: D1Database): Promise<string[]> {
  const r = await db.prepare("SELECT DISTINCT entity FROM editais ORDER BY entity ASC").all<{ entity: string }>();
  return (r.results ?? []).map((row) => row.entity).filter(Boolean);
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
