import { describe, expect, it } from "vitest";
import { extrairPrazoIso, obterFunil, salvarFunil, validarAtualizacaoFunil } from "../src/pipeline";

interface LinhaPipeline {
  edital_id: number;
  stage: string;
  priority: number;
  deadline_date: string;
  notes: string;
  updated_at: string;
  updated_by: string;
}

function criarMockDb({ semTabela = false, editaisIds = [10, 20] }: { semTabela?: boolean; editaisIds?: number[] } = {}) {
  const registros = new Map<number, LinhaPipeline>();
  const editais = editaisIds.map((id) => ({
    id,
    entity: "FUNBIO",
    year: "2026",
    axis: "HIBRIDO_TI_AMBIENTAL",
    modality: "PJ",
    status_window: "ABERTO_OU_PRAZO_NOV_DEZ_2026",
    score: 50,
    title: `Edital ${id}`,
    filename: `edital_${id}.pdf`,
    source_url: `https://exemplo/${id}`,
    r2_key: `editais/${id}.json`,
    max_value_brl: 40_000,
    max_value_str: "R$ 40.000,00",
    deadline_hint: "30/11/2026",
    objeto: "Objeto teste",
    updated_at: "2026-11-20T10:00:00Z",
  }));

  const db = {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...params: unknown[]) {
          args = params;
          return stmt;
        },
        async first<T>() {
          if (semTabela && /\bpipeline\b/i.test(sql)) {
            throw new Error("D1_ERROR: no such table: pipeline");
          }
          if (/SELECT id FROM editais WHERE id = \?/i.test(sql)) {
            const id = Number(args[0]);
            return (editais.some((e) => e.id === id) ? { id } : null) as T | null;
          }
          if (/FROM pipeline WHERE edital_id = \?/i.test(sql)) {
            return (registros.get(Number(args[0])) ?? null) as T | null;
          }
          if (/SELECT COUNT\(\*\) AS total FROM editais/i.test(sql)) {
            return { total: editais.length } as T;
          }
          if (/SELECT COUNT\(\*\) AS total FROM proposals/i.test(sql)) {
            return { total: 2 } as T;
          }
          if (/COALESCE\(SUM\(e\.max_value_brl\), 0\)/i.test(sql)) {
            let total = 0;
            for (const p of registros.values()) {
              if (["analisando", "proposta", "enviada"].includes(p.stage)) {
                const ed = editais.find((e) => e.id === p.edital_id);
                if (ed) total += ed.max_value_brl;
              }
            }
            return { total } as T;
          }
          return null as T | null;
        },
        async all<T>() {
          if (semTabela && /\bpipeline\b/i.test(sql)) {
            throw new Error("D1_ERROR: no such table: pipeline");
          }
          if (/SELECT DISTINCT entity FROM editais/i.test(sql)) {
            return { results: [{ entity: "FUNBIO" }] as T[] };
          }
          if (/SELECT stage, COUNT\(\*\) AS n FROM pipeline GROUP BY stage/i.test(sql)) {
            const map = new Map<string, number>();
            for (const p of registros.values()) map.set(p.stage, (map.get(p.stage) ?? 0) + 1);
            return { results: [...map.entries()].map(([stage, n]) => ({ stage, n })) as T[] };
          }
          if (/JOIN pipeline p ON p\.edital_id = e\.id/i.test(sql)) {
            const res = editais
              .filter((e) => registros.has(e.id))
              .map((e) => {
                const p = registros.get(e.id)!;
                return {
                  ...e,
                  pipeline_stage: p.stage,
                  pipeline_priority: p.priority,
                  pipeline_deadline: p.deadline_date,
                  pipeline_notes: p.notes,
                  pipeline_updated_at: p.updated_at,
                  pipeline_explicit: 1,
                };
              });
            return { results: res as T[] };
          }
          if (/WHERE p\.edital_id IS NULL/i.test(sql)) {
            const res = editais
              .filter((e) => !registros.has(e.id))
              .map((e) => ({
                ...e,
                pipeline_stage: "triagem",
                pipeline_priority: 2,
                pipeline_deadline: "",
                pipeline_notes: "",
                pipeline_updated_at: "",
                pipeline_explicit: 0,
              }));
            return { results: res as T[] };
          }
          // Fallback sem pipeline
          return {
            results: editais.map((e) => ({
              ...e,
              pipeline_stage: "triagem",
              pipeline_priority: 2,
              pipeline_deadline: "",
              pipeline_notes: "",
              pipeline_updated_at: "",
              pipeline_explicit: 0,
            })) as T[],
          };
        },
        async run() {
          if (semTabela && /\bpipeline\b/i.test(sql)) {
            throw new Error("D1_ERROR: no such table: pipeline");
          }
          if (/INSERT INTO pipeline/i.test(sql)) {
            const [edital_id, stage, priority, deadline_date, notes, updated_at, updated_by] = args as [
              number,
              string,
              number,
              string,
              string,
              string,
              string,
            ];
            registros.set(edital_id, { edital_id, stage, priority, deadline_date, notes, updated_at, updated_by });
          }
          return { success: true, meta: { changes: 1 } };
        },
      };
      return stmt;
    },
  } as unknown as D1Database;

  return { db, registros };
}

describe("validarAtualizacaoFunil e extrairPrazoIso", () => {
  it("valida campos válidos e rejeita inválidos com 400", () => {
    expect(validarAtualizacaoFunil({ stage: "proposta", priority: 1, deadline_date: "2026-12-01", notes: "ok" })).toEqual({
      stage: "proposta",
      priority: 1,
      deadline_date: "2026-12-01",
      notes: "ok",
    });
    expect(validarAtualizacaoFunil({ deadline_date: "" })).toEqual({ deadline_date: "" });

    expect(() => validarAtualizacaoFunil({})).toThrowError(/Informe ao menos um campo/);
    expect(() => validarAtualizacaoFunil([])).toThrowError(/inválido/);
    expect(() => validarAtualizacaoFunil({ stage: "inventada" })).toThrowError(/Etapa inválida/);
    expect(() => validarAtualizacaoFunil({ priority: 4 })).toThrowError(/Prioridade inválida/);
    expect(() => validarAtualizacaoFunil({ deadline_date: "2026-02-30" })).toThrowError(/Data de prazo inválida/);
  });

  it("extrairPrazoIso escolhe a maior data válida DD/MM/AAAA", () => {
    expect(extrairPrazoIso("Publicação 10/11/2026, envio até 05/12/2026, ignora 31/02/2026")).toBe("2026-12-05");
    expect(extrairPrazoIso("sem datas")).toBe("");
  });
});

describe("salvarFunil e obterFunil", () => {
  it("atualização parcial preserva notas e prazo já salvos", async () => {
    const { db } = criarMockDb();
    await salvarFunil(
      db,
      10,
      { stage: "analisando", priority: 1, deadline_date: "2026-12-10", notes: "Revisar atestados" },
      "eu@exemplo.org"
    );
    const atualizado = await salvarFunil(db, 10, { stage: "proposta" }, "eu@exemplo.org");
    expect(atualizado).toMatchObject({
      edital_id: 10,
      stage: "proposta",
      priority: 1,
      deadline_date: "2026-12-10",
      notes: "Revisar atestados",
    });

    const funil = await obterFunil(db);
    expect(funil.migracaoPendente).toBe(false);
    expect(funil.resumo.contagens).toEqual({ triagem: 1, analisando: 0, proposta: 1, enviada: 0, arquivada: 0 });
    expect(funil.resumo.valorEmAndamentoBrl).toBe(40_000);
  });

  it("edital inexistente lança 404", async () => {
    const { db } = criarMockDb();
    await expect(salvarFunil(db, 999, { stage: "analisando" }, "dev")).rejects.toMatchObject({ status: 404 });
  });

  it("tabela pipeline ausente faz fallback limpo em obterFunil e lança 503 em salvarFunil", async () => {
    const { db } = criarMockDb({ semTabela: true });
    const funil = await obterFunil(db);
    expect(funil.migracaoPendente).toBe(true);
    expect(funil.items).toHaveLength(2);
    expect(funil.items[0]!.pipeline_stage).toBe("triagem");

    await expect(salvarFunil(db, 10, { stage: "analisando" }, "dev")).rejects.toMatchObject({ status: 503 });
  });
});
