/**
 * Varredura semanal: coleta as fontes, grava só o que é inédito (D1 + FTS5 + R2), monta o boletim,
 * pede um resumo ao LLM (se houver) e envia por e-mail (se o binding EMAIL existir).
 */
import type { AppEnv } from "../env";
import { gerarComFallback } from "../llm/provedores";
import { fetchLivre, semanaIso } from "../util";
import { pontuar } from "./classificar";
import { coletarTodas, type Candidato, type StatusFonte } from "./fontes";

export interface ResultadoRadar {
  rotuloSemana: string;
  fontesVarridas: number;
  fontesComFalha: number;
  relevantes: number;
  inseridos: number;
  boletim: string;
  itens: Candidato[];
  status: StatusFonte[];
  emailEnviado: boolean;
}

const MAX_INSERCOES = 40;

export function rotuloDaSemana(agora: Date): string {
  const { ano, semana } = semanaIso(agora);
  return `${ano}-W${String(semana).padStart(2, "0")} (${agora.toISOString().slice(0, 10)})`;
}

function nomeDoArquivo(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() || "");
  } catch {
    return url.split("/").pop() || "";
  }
}

/** Quais candidatos ainda não estão no D1 (por URL ou por nome de arquivo). Consulta em blocos de 50. */
export async function filtrarIneditos(db: D1Database, candidatos: Candidato[]): Promise<Candidato[]> {
  const urlsExistentes = new Set<string>();
  const nomesExistentes = new Set<string>();
  for (let i = 0; i < candidatos.length; i += 50) {
    const bloco = candidatos.slice(i, i + 50);
    const urls = bloco.map((c) => c.url);
    const nomes = bloco.map((c) => nomeDoArquivo(c.url).toLowerCase()).filter((n) => n.length > 4);
    const marcas = (n: number) => Array.from({ length: n }, () => "?").join(",");
    const r = await db
      .prepare(
        `SELECT source_url, lower(filename) AS nome FROM editais
         WHERE source_url IN (${marcas(urls.length)})${nomes.length ? ` OR lower(filename) IN (${marcas(nomes.length)})` : ""}`
      )
      .bind(...urls, ...nomes)
      .all<{ source_url: string; nome: string }>();
    for (const linha of r.results ?? []) {
      if (linha.source_url) urlsExistentes.add(linha.source_url);
      if (linha.nome) nomesExistentes.add(linha.nome);
    }
  }
  return candidatos.filter((c) => {
    const nome = nomeDoArquivo(c.url).toLowerCase();
    return !urlsExistentes.has(c.url) && !(nome.length > 4 && nomesExistentes.has(nome));
  });
}

/**
 * Grava cada edital e sua linha do FTS5 no mesmo batch (atômico no D1). O INSERT OR IGNORE conta com
 * o índice único de source_url (migração 0003), então uma corrida entre duas varreduras não duplica.
 */
export async function gravarIneditos(env: AppEnv, novos: Candidato[], agora: Date): Promise<Candidato[]> {
  const gravados: Candidato[] = [];
  for (const item of novos.slice(0, MAX_INSERCOES)) {
    const arquivo = nomeDoArquivo(item.url) || `${item.entidade}_${item.data}`;
    const chaveR2 = `radar/${item.entidade}/${item.data}_${arquivo.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120)}.json`;
    const textoCompleto = `${item.titulo}\n${item.trecho}\n${item.url}`;
    const resultados = await env.DB.batch([
      env.DB.prepare(
        `INSERT OR IGNORE INTO editais (
           entity, year, axis, modality, status_window, score, title, filename,
           source_url, r2_key, max_value_brl, max_value_str, deadline_hint,
           objeto, habilitacao, criterios, tables_json, full_text, updated_at
         ) VALUES (?, ?, ?, ?, 'NOVO_RADAR', ?, ?, ?, ?, ?, 0, '', ?, ?, '', '', '[]', ?, ?)`
      ).bind(
        item.entidade,
        item.data.slice(0, 4),
        item.eixo,
        item.modalidade,
        pontuar(item.eixo, item.modalidade),
        item.titulo,
        arquivo,
        item.url,
        chaveR2,
        item.data,
        item.trecho,
        textoCompleto,
        agora.toISOString()
      ),
      env.DB.prepare(
        `INSERT INTO editais_fts (edital_id, entity, year, axis, modality, title, objeto, habilitacao, full_text)
         SELECT e.id, e.entity, e.year, e.axis, e.modality, e.title, e.objeto, '', e.full_text
         FROM editais e
         WHERE e.source_url = ? AND NOT EXISTS (SELECT 1 FROM editais_fts f WHERE f.edital_id = e.id)`
      ).bind(item.url),
    ]);
    if ((resultados[0]?.meta.changes ?? 0) > 0) {
      gravados.push(item);
      await env.KB_BUCKET.put(chaveR2, JSON.stringify(item, null, 2), {
        httpMetadata: { contentType: "application/json" },
      });
    }
  }
  return gravados;
}

export function montarBoletim(rotulo: string, status: StatusFonte[], relevantes: number, novos: Candidato[], destaques: Candidato[]): string {
  const falhas = status.filter((s) => !s.ok);
  return [
    `# Boletim PJRadar: ${rotulo}`,
    "",
    `- **Fontes varridas:** ${status.length} (${status.map((s) => `${s.entidade}${s.ok ? "" : " ✗"}`).join(", ")})`,
    `- **Editais relevantes encontrados:** ${relevantes}`,
    `- **Inéditos adicionados à base:** ${novos.length}`,
    ...(falhas.length ? [`- **Fontes com falha:** ${falhas.map((f) => `${f.entidade} (${f.erro})`).join("; ")}`] : []),
    "",
    novos.length > 0 ? "## Novidades da semana" : "## Nada inédito: itens recentes já conhecidos",
    "",
    ...destaques.map((i) => `- **[${i.entidade} · ${i.modalidade} · ${i.eixo}]** ${i.titulo} (${i.data}): ${i.url}`),
  ].join("\n");
}

function escaparHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

async function enviarPorEmail(env: AppEnv, rotulo: string, boletim: string): Promise<boolean> {
  const para = env.NEWSLETTER_RECIPIENT;
  const de = env.NEWSLETTER_REMETENTE;
  if (!env.EMAIL || !para || !de) return false;
  try {
    await env.EMAIL.send({
      from: { email: de, name: "PJRadar" },
      to: para,
      subject: `PJRadar: boletim ${rotulo}`,
      text: boletim,
      html: `<pre style="font-family:ui-sans-serif,system-ui,sans-serif;white-space:pre-wrap">${escaparHtml(boletim)}</pre>`,
    } as unknown as EmailMessageBuilder);
    return true;
  } catch (err) {
    console.error(JSON.stringify({ message: "boletim_email_falhou", erro: String(err) }));
    return false;
  }
}

export async function executarRadar(env: AppEnv, opcoes: { buscar?: typeof fetch; agora?: Date } = {}): Promise<ResultadoRadar> {
  const agora = opcoes.agora ?? new Date();
  const rotulo = rotuloDaSemana(agora);

  const { candidatos, status } = await coletarTodas({ hoje: agora, buscar: opcoes.buscar ?? fetchLivre, timeoutMs: 15_000 });
  const ineditos = await filtrarIneditos(env.DB, candidatos);
  const gravados = await gravarIneditos(env, ineditos, agora);

  const ordenar = (lista: Candidato[]) =>
    [...lista].sort((a, b) => pontuar(b.eixo, b.modalidade) - pontuar(a.eixo, a.modalidade) || b.data.localeCompare(a.data));
  const destaques = ordenar(gravados.length > 0 ? gravados : candidatos).slice(0, 20);

  let boletim = montarBoletim(rotulo, status, candidatos.length, gravados, destaques);

  if (destaques.length > 0) {
    try {
      const resumo = await gerarComFallback(
        env,
        {
          system:
            "Você escreve boletins semanais objetivos, em português do Brasil, sobre editais e termos de referência para uma consultoria de TI/Dados e Gestão Ambiental na Caatinga. Use só os itens fornecidos; não invente prazos nem valores.",
          mensagens: [
            {
              role: "user",
              content: `Organize os itens abaixo por prioridade (Alta/Média/Baixa) para esse perfil, com uma linha de justificativa cada e o link original. Mantenha o cabeçalho com os números da varredura.\n\n<boletim>\n${boletim}\n</boletim>`,
            },
          ],
          maxTokens: 3000,
        },
        {},
        { timeoutMs: 60_000, maxTentativas: 3 }
      );
      boletim = `${resumo.texto}\n\n_Resumo gerado por ${resumo.provedor}:${resumo.modelo}._`;
    } catch (err) {
      console.error(JSON.stringify({ message: "boletim_resumo_falhou", erro: String(err) }));
    }
  }

  await env.DB.prepare(
    `INSERT INTO newsletters (week_label, created_at, new_count, digest_markdown, items_json, sources_json)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(rotulo, agora.toISOString(), gravados.length, boletim, JSON.stringify(destaques), JSON.stringify(status))
    .run();

  const emailEnviado = await enviarPorEmail(env, rotulo, boletim);

  return {
    rotuloSemana: rotulo,
    fontesVarridas: status.length,
    fontesComFalha: status.filter((s) => !s.ok).length,
    relevantes: candidatos.length,
    inseridos: gravados.length,
    boletim,
    itens: destaques,
    status,
    emailEnviado,
  };
}
