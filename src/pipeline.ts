/** Funil Kanban de acompanhamento de editais no D1. */
import { consultaFts, ORDEM_JANELA } from "./editais";
import { ErroHttp } from "./util";

export const ETAPAS_FUNIL = ["triagem", "analisando", "proposta", "enviada", "arquivada"] as const;
export type EtapaFunil = (typeof ETAPAS_FUNIL)[number];

export interface RegistroFunil {
  edital_id: number;
  stage: EtapaFunil;
  priority: 1 | 2 | 3;
  deadline_date: string;
  notes: string;
  updated_at: string;
  updated_by: string;
}

export interface AtualizacaoFunil {
  stage?: EtapaFunil;
  priority?: 1 | 2 | 3;
  deadline_date?: string;
  notes?: string;
}

export interface ItemFunil {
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
  updated_at: string;
  pipeline_stage: EtapaFunil;
  pipeline_priority: 1 | 2 | 3;
  pipeline_deadline: string;
  pipeline_notes: string;
  pipeline_updated_at: string;
  pipeline_explicit: boolean;
}

export interface ResumoFunil {
  totalEditais: number;
  totalPropostas: number;
  contagens: Record<EtapaFunil, number>;
  valorEmAndamentoBrl: number;
}

export interface RespostaFunil {
  items: ItemFunil[];
  entities: string[];
  resumo: ResumoFunil;
  migracaoPendente: boolean;
}

export interface FiltrosFunil {
  q?: string;
  axis?: string;
  modality?: string;
  entity?: string;
  limitTriagem?: number;
}

const COLUNAS_FUNIL = `e.id, e.entity, e.year, e.axis, e.modality, e.status_window, e.score,
  e.title, e.filename, e.source_url, e.r2_key, e.max_value_brl,
  e.max_value_str, e.deadline_hint, substr(e.objeto, 1, 320) AS objeto, e.updated_at`;

export function tabelaFunilAusente(err: unknown): boolean {
  return /no such table:\s*pipeline/i.test(String(err));
}

function dataCalendarioValida(ano: number, mes: number, dia: number): boolean {
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return false;
  const d = new Date(Date.UTC(ano, mes - 1, dia));
  return d.getUTCFullYear() === ano && d.getUTCMonth() === mes - 1 && d.getUTCDate() === dia;
}

/** Encontra datas DD/MM/AAAA em deadline_hint e devolve a maior em AAAA-MM-DD (ou ""). */
export function extrairPrazoIso(deadlineHint: string): string {
  if (!deadlineHint) return "";
  let maior = "";
  for (const m of deadlineHint.matchAll(/\b(\d{2})\/(\d{2})\/(\d{4})\b/g)) {
    const dia = Number(m[1]);
    const mes = Number(m[2]);
    const ano = Number(m[3]);
    if (!dataCalendarioValida(ano, mes, dia)) continue;
    const iso = `${String(ano).padStart(4, "0")}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
    if (iso > maior) maior = iso;
  }
  return maior;
}

export function validarAtualizacaoFunil(bruto: unknown): AtualizacaoFunil {
  if (!bruto || typeof bruto !== "object" || Array.isArray(bruto)) {
    throw new ErroHttp(400, "Corpo da requisição inválido.");
  }
  const obj = bruto as Record<string, unknown>;
  const out: AtualizacaoFunil = {};
  let temCampo = false;

  if ("stage" in obj && obj.stage !== undefined) {
    if (typeof obj.stage !== "string" || !(ETAPAS_FUNIL as readonly string[]).includes(obj.stage)) {
      throw new ErroHttp(400, `Etapa inválida. Use: ${ETAPAS_FUNIL.join(", ")}.`);
    }
    out.stage = obj.stage as EtapaFunil;
    temCampo = true;
  }

  if ("priority" in obj && obj.priority !== undefined) {
    const ehNumeroValido =
      (typeof obj.priority === "number" && Number.isInteger(obj.priority)) ||
      (typeof obj.priority === "string" && /^\d+$/.test(obj.priority.trim()));
    const p = ehNumeroValido ? Number(obj.priority) : NaN;
    if (p !== 1 && p !== 2 && p !== 3) {
      throw new ErroHttp(400, "Prioridade inválida (use 1, 2 ou 3).");
    }
    out.priority = p;
    temCampo = true;
  }

  if ("deadline_date" in obj && obj.deadline_date !== undefined) {
    if (typeof obj.deadline_date !== "string") {
      throw new ErroHttp(400, "Campo 'deadline_date' deve ser texto.");
    }
    const d = obj.deadline_date.trim();
    if (d !== "") {
      const m = d.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (!m || !dataCalendarioValida(Number(m[1]), Number(m[2]), Number(m[3]))) {
        throw new ErroHttp(400, "Data de prazo inválida (use AAAA-MM-DD).");
      }
    }
    out.deadline_date = d;
    temCampo = true;
  }

  if ("notes" in obj && obj.notes !== undefined) {
    if (typeof obj.notes !== "string") {
      throw new ErroHttp(400, "Campo 'notes' deve ser texto.");
    }
    out.notes = obj.notes.slice(0, 4000);
    temCampo = true;
  }

  if (!temCampo) {
    throw new ErroHttp(400, "Informe ao menos um campo para atualizar.");
  }
  return out;
}

function montarFiltrosSql(filtros: FiltrosFunil): {
  fromClause: string;
  condicoes: string[];
  valores: Array<string | number>;
} {
  const condicoes: string[] = [];
  const valores: Array<string | number> = [];

  const fts = filtros.q ? consultaFts(filtros.q) : "";
  const fromClause = fts
    ? "editais_fts JOIN editais e ON e.id = editais_fts.edital_id"
    : "editais e";
  if (fts) {
    condicoes.push("editais_fts MATCH ?");
    valores.push(fts);
  }

  const pares: Array<[keyof FiltrosFunil, string]> = [
    ["axis", "e.axis"],
    ["modality", "e.modality"],
    ["entity", "e.entity"],
  ];
  for (const [campo, coluna] of pares) {
    const v = filtros[campo];
    if (typeof v === "string" && v.trim()) {
      condicoes.push(`${coluna} = ?`);
      valores.push(v.trim());
    }
  }

  return { fromClause, condicoes, valores };
}

function normalizarItemFunil(row: Record<string, unknown>): ItemFunil {
  const stageRaw = String(row.pipeline_stage || "triagem");
  const stage: EtapaFunil = (ETAPAS_FUNIL as readonly string[]).includes(stageRaw)
    ? (stageRaw as EtapaFunil)
    : "triagem";
  const prioRaw = Number(row.pipeline_priority);
  const priority: 1 | 2 | 3 = prioRaw === 1 || prioRaw === 2 || prioRaw === 3 ? prioRaw : 2;
  return {
    id: Number(row.id),
    entity: String(row.entity || ""),
    year: String(row.year || ""),
    axis: String(row.axis || ""),
    modality: String(row.modality || ""),
    status_window: String(row.status_window || ""),
    score: Number(row.score || 0),
    title: String(row.title || ""),
    filename: String(row.filename || ""),
    source_url: String(row.source_url || ""),
    r2_key: String(row.r2_key || ""),
    max_value_brl: Number(row.max_value_brl || 0),
    max_value_str: String(row.max_value_str || ""),
    deadline_hint: String(row.deadline_hint || ""),
    objeto: String(row.objeto || ""),
    updated_at: String(row.updated_at || ""),
    pipeline_stage: stage,
    pipeline_priority: priority,
    pipeline_deadline: String(row.pipeline_deadline || ""),
    pipeline_notes: String(row.pipeline_notes || ""),
    pipeline_updated_at: String(row.pipeline_updated_at || ""),
    pipeline_explicit: Boolean(row.pipeline_explicit),
  };
}

export async function obterFunil(db: D1Database, filtros: FiltrosFunil = {}): Promise<RespostaFunil> {
  const limitTriagem = Math.min(200, Math.max(1, Math.trunc(filtros.limitTriagem ?? 40)));
  const { fromClause, condicoes, valores } = montarFiltrosSql(filtros);
  const whereComFiltros = condicoes.length ? `WHERE ${condicoes.join(" AND ")}` : "";
  const andFiltros = condicoes.length ? ` AND ${condicoes.join(" AND ")}` : "";

  try {
    const sqlPipeline = `SELECT ${COLUNAS_FUNIL},
        p.stage AS pipeline_stage, p.priority AS pipeline_priority,
        p.deadline_date AS pipeline_deadline, p.notes AS pipeline_notes,
        p.updated_at AS pipeline_updated_at, 1 AS pipeline_explicit
      FROM ${fromClause}
      JOIN pipeline p ON p.edital_id = e.id
      ${whereComFiltros}
      ORDER BY p.priority ASC, p.updated_at DESC`;

    const sqlTriagem = `SELECT ${COLUNAS_FUNIL},
        'triagem' AS pipeline_stage, 2 AS pipeline_priority,
        '' AS pipeline_deadline, '' AS pipeline_notes,
        '' AS pipeline_updated_at, 0 AS pipeline_explicit
      FROM ${fromClause}
      LEFT JOIN pipeline p ON p.edital_id = e.id
      WHERE p.edital_id IS NULL${andFiltros}
      ORDER BY ${ORDEM_JANELA}, e.year DESC, e.score DESC, e.updated_at DESC
      LIMIT ?`;

    const [resPipe, resTriagem, resEntities, resTotalEditais, resTotalProps, resContagens, resValor] = await Promise.all([
      db.prepare(sqlPipeline).bind(...valores).all<Record<string, unknown>>(),
      db.prepare(sqlTriagem).bind(...valores, limitTriagem).all<Record<string, unknown>>(),
      db.prepare("SELECT DISTINCT entity FROM editais ORDER BY entity ASC").all<{ entity: string }>(),
      db.prepare("SELECT COUNT(*) AS total FROM editais").first<{ total: number }>(),
      db.prepare("SELECT COUNT(*) AS total FROM proposals").first<{ total: number }>(),
      db.prepare("SELECT stage, COUNT(*) AS n FROM pipeline GROUP BY stage").all<{ stage: string; n: number }>(),
      db
        .prepare(
          `SELECT COALESCE(SUM(e.max_value_brl), 0) AS total
           FROM pipeline p JOIN editais e ON e.id = p.edital_id
           WHERE p.stage IN ('analisando', 'proposta', 'enviada')`
        )
        .first<{ total: number }>(),
    ]);

    const contagens: Record<EtapaFunil, number> = {
      triagem: 0,
      analisando: 0,
      proposta: 0,
      enviada: 0,
      arquivada: 0,
    };
    let foraTriagem = 0;
    for (const row of resContagens.results ?? []) {
      if ((ETAPAS_FUNIL as readonly string[]).includes(row.stage)) {
        const etapa = row.stage as EtapaFunil;
        const n = Number(row.n || 0);
        contagens[etapa] = n;
        if (etapa !== "triagem") foraTriagem += n;
      }
    }
    const totalEditais = Number(resTotalEditais?.total ?? 0);
    contagens.triagem = Math.max(0, totalEditais - foraTriagem);

    const items = [...(resPipe.results ?? []), ...(resTriagem.results ?? [])].map(normalizarItemFunil);
    return {
      items,
      entities: (resEntities.results ?? []).map((r) => r.entity).filter(Boolean),
      resumo: {
        totalEditais,
        totalPropostas: Number(resTotalProps?.total ?? 0),
        contagens,
        valorEmAndamentoBrl: Number(resValor?.total ?? 0),
      },
      migracaoPendente: false,
    };
  } catch (err) {
    if (!tabelaFunilAusente(err)) throw err;

    const sqlFallback = `SELECT ${COLUNAS_FUNIL},
        'triagem' AS pipeline_stage, 2 AS pipeline_priority,
        '' AS pipeline_deadline, '' AS pipeline_notes,
        '' AS pipeline_updated_at, 0 AS pipeline_explicit
      FROM ${fromClause}
      ${whereComFiltros}
      ORDER BY ${ORDEM_JANELA}, e.year DESC, e.score DESC, e.updated_at DESC
      LIMIT ?`;

    const [resTriagem, resEntities, resTotalEditais, resTotalProps] = await Promise.all([
      db.prepare(sqlFallback).bind(...valores, limitTriagem).all<Record<string, unknown>>(),
      db.prepare("SELECT DISTINCT entity FROM editais ORDER BY entity ASC").all<{ entity: string }>(),
      db.prepare("SELECT COUNT(*) AS total FROM editais").first<{ total: number }>(),
      db.prepare("SELECT COUNT(*) AS total FROM proposals").first<{ total: number }>(),
    ]);
    const totalEditais = Number(resTotalEditais?.total ?? 0);
    return {
      items: (resTriagem.results ?? []).map(normalizarItemFunil),
      entities: (resEntities.results ?? []).map((r) => r.entity).filter(Boolean),
      resumo: {
        totalEditais,
        totalPropostas: Number(resTotalProps?.total ?? 0),
        contagens: { triagem: totalEditais, analisando: 0, proposta: 0, enviada: 0, arquivada: 0 },
        valorEmAndamentoBrl: 0,
      },
      migracaoPendente: true,
    };
  }
}

export async function salvarFunil(
  db: D1Database,
  editalId: number,
  dados: AtualizacaoFunil,
  quem: string,
  agora = new Date()
): Promise<RegistroFunil> {
  const existe = await db.prepare("SELECT id FROM editais WHERE id = ?").bind(editalId).first<{ id: number }>();
  if (!existe) throw new ErroHttp(404, "Edital não encontrado.");

  try {
    const atual = await db
      .prepare("SELECT edital_id, stage, priority, deadline_date, notes, updated_at, updated_by FROM pipeline WHERE edital_id = ?")
      .bind(editalId)
      .first<RegistroFunil>();

    const registro: RegistroFunil = {
      edital_id: editalId,
      stage: dados.stage ?? atual?.stage ?? "triagem",
      priority: dados.priority ?? atual?.priority ?? 2,
      deadline_date: dados.deadline_date !== undefined ? dados.deadline_date : (atual?.deadline_date ?? ""),
      notes: dados.notes !== undefined ? dados.notes : (atual?.notes ?? ""),
      updated_at: agora.toISOString(),
      updated_by: quem,
    };

    await db
      .prepare(
        `INSERT INTO pipeline (edital_id, stage, priority, deadline_date, notes, updated_at, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(edital_id) DO UPDATE SET
           stage = excluded.stage,
           priority = excluded.priority,
           deadline_date = excluded.deadline_date,
           notes = excluded.notes,
           updated_at = excluded.updated_at,
           updated_by = excluded.updated_by`
      )
      .bind(
        registro.edital_id,
        registro.stage,
        registro.priority,
        registro.deadline_date,
        registro.notes,
        registro.updated_at,
        registro.updated_by
      )
      .run();

    return registro;
  } catch (err) {
    if (tabelaFunilAusente(err)) {
      throw new ErroHttp(503, "Tabela do funil ainda não foi migrada. Execute: npm run db:remote:0004");
    }
    throw err;
  }
}
