/**
 * PJRadar: API do Worker + radar semanal agendado.
 * Stack: Workers + Static Assets + D1 (SQLite FTS5) + R2 + LLMs (Gemini, DeepSeek, Qwen, Workers AI).
 */
import { autenticar, type Identidade } from "./auth";
import { montarMensagens, montarSistema } from "./chat";
import { buscarEditais, editaisPorIds, editaisSemelhantes, listarEntidades, obterEdital, type EditalRow } from "./editais";
import type { AppEnv } from "./env";
import {
  acharProvedor,
  descreverProvedores,
  ErroLlmEsgotado,
  gerarComFallback,
  gerarStreamComFallback,
  type ResultadoRoteado,
} from "./llm/provedores";
import { eventoSse } from "./llm/sse";
import { PERFIL_PADRAO } from "./perfil";
import { obterFunil, salvarFunil, validarAtualizacaoFunil } from "./pipeline";
import { executarRadar } from "./radar/radar";
import { ErroHttp, fetchLivre, lerJson, numeroLimitado, respostaJson } from "./util";

interface CorpoChat {
  message?: string;
  historico?: unknown;
  targetEditalId?: number | null;
  similarEditalIds?: number[];
  provedor?: string;
  modelo?: string;
  raciocinio?: boolean;
  saveAsProposal?: boolean;
  proposalTitle?: string;
  // Compatibilidade com a tela antiga:
  geminiApiKey?: string;
  geminiModel?: string;
}

function chaveDoLimite(request: Request, quem: Identidade): string {
  if (quem.tipo === "access") return `email:${quem.email}`;
  return `ip:${request.headers.get("CF-Connecting-IP") || "desconhecido"}`;
}

async function aplicarLimite(env: AppEnv, request: Request, quem: Identidade, escopo: string): Promise<void> {
  if (!env.LIMITE_LLM) return;
  const { success } = await env.LIMITE_LLM.limit({ key: `${escopo}:${chaveDoLimite(request, quem)}` });
  if (!success) throw new ErroHttp(429, "Muitas solicitações em pouco tempo. Aguarde um minuto e tente de novo.");
}

async function prepararContextoChat(request: Request, env: AppEnv) {
  const corpo = await lerJson<CorpoChat>(request);
  const mensagem = (corpo.message || "").trim();
  if (!mensagem) throw new ErroHttp(400, "Campo 'message' é obrigatório.");

  const alvoId = Number(corpo.targetEditalId);
  const alvo = Number.isInteger(alvoId) && alvoId > 0 ? await obterEdital(env.DB, alvoId) : null;

  const idsSemelhantes = (Array.isArray(corpo.similarEditalIds) ? corpo.similarEditalIds : [])
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0 && n !== alvo?.id)
    .slice(0, 5);
  let semelhantes: EditalRow[] = await editaisPorIds(env.DB, idsSemelhantes);
  if (semelhantes.length === 0 && alvo) semelhantes = await editaisSemelhantes(env.DB, alvo, 3);

  const perfil = (env.PERFIL_PROPONENTE || "").trim() || PERFIL_PADRAO;
  const chaveDaPessoa = (request.headers.get("x-llm-api-key") || corpo.geminiApiKey || "").trim() || undefined;
  const provedor = corpo.provedor || (corpo.geminiApiKey || corpo.geminiModel ? "gemini" : undefined);

  return {
    corpo,
    mensagem,
    alvo,
    semelhantes,
    pedido: {
      system: montarSistema(perfil, alvo, semelhantes),
      mensagens: montarMensagens(corpo.historico, mensagem),
      raciocinio: Boolean(corpo.raciocinio),
    },
    escolha: {
      provedor,
      modelo: corpo.modelo || corpo.geminiModel,
      chave: chaveDaPessoa,
    },
  };
}

async function persistirProposta(
  env: AppEnv,
  quem: Identidade,
  corpo: CorpoChat,
  alvo: EditalRow | null,
  mensagem: string,
  resposta: ResultadoRoteado
): Promise<number | null> {
  if (!corpo.saveAsProposal) return null;
  const titulo =
    (corpo.proposalTitle || "").trim().slice(0, 200) ||
    (alvo ? `Proposta: ${alvo.entity} (${alvo.title.slice(0, 60)})` : `Proposta: ${mensagem.slice(0, 60)}`);
  const r = await env.DB.prepare(
    `INSERT INTO proposals (edital_id, title, created_at, model_used, proposal_markdown, provider, tokens_in, tokens_out, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      alvo?.id ?? null,
      titulo,
      new Date().toISOString(),
      `${resposta.provedor}:${resposta.modelo}`,
      resposta.texto,
      resposta.provedor,
      resposta.uso?.entrada ?? null,
      resposta.uso?.saida ?? null,
      quem.tipo === "access" ? quem.email : quem.tipo
    )
    .run();
  return r.meta.last_row_id || null;
}

function formatarRespostaChat(resposta: ResultadoRoteado, proposalId: number | null, semelhantes: EditalRow[]) {
  return {
    reply: resposta.texto,
    modelUsed: `${resposta.provedor}:${resposta.modelo}`,
    provedor: resposta.provedor,
    modelo: resposta.modelo,
    uso: resposta.uso,
    tentativas: resposta.tentativas,
    proposalId,
    usedSimilarIds: semelhantes.map((s) => s.id),
  };
}

async function rotaChat(request: Request, env: AppEnv, quem: Identidade): Promise<Response> {
  await aplicarLimite(env, request, quem, "chat");
  const prep = await prepararContextoChat(request, env);

  let resposta: ResultadoRoteado;
  try {
    resposta = await gerarComFallback(env, prep.pedido, prep.escolha);
  } catch (err) {
    if (err instanceof ErroLlmEsgotado) {
      throw new ErroHttp(err.status, err.message, { tentativas: err.tentativas });
    }
    throw err;
  }

  const proposalId = await persistirProposta(env, quem, prep.corpo, prep.alvo, prep.mensagem, resposta);
  return respostaJson(formatarRespostaChat(resposta, proposalId, prep.semelhantes));
}

async function rotaChatStream(request: Request, env: AppEnv, ctx: ExecutionContext, quem: Identidade): Promise<Response> {
  await aplicarLimite(env, request, quem, "chat");
  const prep = await prepararContextoChat(request, env);

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  let fechado = false;
  let fila = Promise.resolve();

  const escrever = (tipo: string, dados: unknown): Promise<void> => {
    fila = fila
      .then(() => (fechado ? undefined : writer.write(eventoSse(tipo, dados))))
      .catch(() => {
        fechado = true;
      });
    return fila;
  };

  ctx.waitUntil(
    (async () => {
      try {
        const resposta = await gerarStreamComFallback(env, prep.pedido, prep.escolha, {
          signal: request.signal,
          aoStatus: (s) => void escrever("status", s),
          aoTrecho: (texto) => void escrever("delta", { texto }),
        });
        if (request.signal.aborted) return;
        const proposalId = await persistirProposta(env, quem, prep.corpo, prep.alvo, prep.mensagem, resposta);
        await escrever("done", formatarRespostaChat(resposta, proposalId, prep.semelhantes));
      } catch (err) {
        if (!request.signal.aborted) {
          if (err instanceof ErroLlmEsgotado) {
            await escrever("error", { error: err.message, status: err.status, tentativas: err.tentativas });
          } else if (err instanceof ErroHttp) {
            await escrever("error", { error: err.message, status: err.status, ...err.extras });
          } else {
            console.error(JSON.stringify({ message: "chat_stream_error", erro: String(err) }));
            await escrever("error", { error: "Erro interno ao gerar resposta.", status: 500 });
          }
        }
      } finally {
        await fila.catch(() => {});
        await writer.close().catch(() => {});
      }
    })()
  );

  return new Response(readable, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function rotearApi(request: Request, env: AppEnv, ctx: ExecutionContext, url: URL, quem: Identidade): Promise<Response> {
  const { pathname: caminho } = url;
  const metodo = request.method;

  if (caminho === "/api/status" && metodo === "GET") {
    const [total, totalPropostas, ultimo, r2, entities] = await Promise.all([
      env.DB.prepare("SELECT COUNT(*) AS total FROM editais").first<{ total: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS total FROM proposals").first<{ total: number }>(),
      env.DB.prepare("SELECT week_label, created_at, new_count, sources_json FROM newsletters ORDER BY id DESC LIMIT 1").first<{
        week_label: string;
        created_at: string;
        new_count: number;
        sources_json: string;
      }>(),
      env.KB_BUCKET.head("index_knowledge_base.json"),
      listarEntidades(env.DB),
    ]);
    return respostaJson({
      ok: true,
      identidade: quem,
      d1_editais_count: total?.total ?? 0,
      proposals_count: totalPropostas?.total ?? 0,
      entities,
      r2_index_present: Boolean(r2),
      last_newsletter: ultimo,
      provedores: descreverProvedores(env),
      email_configurado: Boolean(env.EMAIL && env.NEWSLETTER_REMETENTE),
    });
  }

  if (caminho === "/api/funil" && metodo === "GET") {
    const p = url.searchParams;
    const funil = await obterFunil(env.DB, {
      q: (p.get("q") || "").trim(),
      axis: (p.get("axis") || "").trim(),
      modality: (p.get("modality") || "").trim(),
      entity: (p.get("entity") || "").trim(),
    });
    return respostaJson(funil);
  }

  if (caminho === "/api/llm/provedores" && metodo === "GET") {
    return respostaJson({ items: descreverProvedores(env) });
  }

  if (caminho === "/api/llm/modelos" && metodo === "GET") {
    const provedor = acharProvedor(url.searchParams.get("provedor") || "");
    if (!provedor?.listarModelos) throw new ErroHttp(404, "Provedor desconhecido.");
    const chave = (request.headers.get("x-llm-api-key") || "").trim() || undefined;
    try {
      const items = await provedor.listarModelos({ env, chave, buscar: fetchLivre, timeoutMs: 8000 });
      return respostaJson({ provedor: provedor.id, ao_vivo: true, items });
    } catch (err) {
      // Sem chave ou API fora do ar: devolve a lista sugerida para a tela não ficar vazia.
      return respostaJson({ provedor: provedor.id, ao_vivo: false, items: provedor.modelos, erro: err instanceof Error ? err.message : String(err) });
    }
  }

  if (caminho === "/api/editais" && metodo === "GET") {
    const p = url.searchParams;
    const items = await buscarEditais(env.DB, {
      q: (p.get("q") || "").trim(),
      axis: (p.get("axis") || "").trim(),
      modality: (p.get("modality") || "").trim(),
      year: (p.get("year") || "").trim(),
      entity: (p.get("entity") || "").trim(),
      status_window: (p.get("status_window") || "").trim(),
      stage: (p.get("stage") || "").trim(),
      limit: numeroLimitado(p.get("limit"), 60, 1, 200),
      offset: numeroLimitado(p.get("offset"), 0, 0, 100_000),
    });
    return respostaJson({ count: items.length, items });
  }

  const pipelineEdital = caminho.match(/^\/api\/editais\/(\d+)\/pipeline$/);
  if (pipelineEdital && (metodo === "PUT" || metodo === "PATCH")) {
    const corpo = await lerJson<unknown>(request);
    const dados = validarAtualizacaoFunil(corpo);
    const usuario = quem.tipo === "access" ? quem.email : quem.tipo;
    const pipeline = await salvarFunil(env.DB, Number(pipelineEdital[1]), dados, usuario);
    return respostaJson({ ok: true, pipeline });
  }

  const detalhe = caminho.match(/^\/api\/editais\/(\d+)$/);
  if (detalhe && metodo === "GET") {
    const edital = await obterEdital(env.DB, Number(detalhe[1]));
    if (!edital) throw new ErroHttp(404, "Edital não encontrado.");

    // Garante a cópia .json no R2 (em segundo plano, sem atrasar a resposta).
    ctx.waitUntil(
      (async () => {
        if (!(await env.KB_BUCKET.head(edital.r2_key))) {
          await env.KB_BUCKET.put(edital.r2_key, JSON.stringify(edital, null, 2), {
            httpMetadata: { contentType: "application/json" },
          });
        }
      })().catch((err) => console.error(JSON.stringify({ message: "r2_sync_falhou", erro: String(err) })))
    );

    let tabelas: unknown = [];
    try {
      tabelas = JSON.parse(edital.tables_json || "[]");
    } catch {
      tabelas = [];
    }
    const similar = await editaisSemelhantes(env.DB, edital, 5);
    return respostaJson({ edital: { ...edital, tables: tabelas }, similar });
  }

  if (caminho === "/api/chat" && metodo === "POST") {
    return rotaChat(request, env, quem);
  }

  if (caminho === "/api/chat/stream" && metodo === "POST") {
    return rotaChatStream(request, env, ctx, quem);
  }

  if (caminho === "/api/proposals" && metodo === "GET") {
    const r = await env.DB.prepare(
      `SELECT p.id, p.edital_id, p.title, p.created_at, p.model_used, p.provider, p.tokens_in, p.tokens_out,
              p.proposal_markdown, e.entity, e.year
       FROM proposals p LEFT JOIN editais e ON e.id = p.edital_id
       ORDER BY p.id DESC LIMIT ? OFFSET ?`
    )
      .bind(numeroLimitado(url.searchParams.get("limit"), 50, 1, 200), numeroLimitado(url.searchParams.get("offset"), 0, 0, 100_000))
      .all();
    return respostaJson({ items: r.results ?? [] });
  }

  const proposta = caminho.match(/^\/api\/proposals\/(\d+)$/);
  if (proposta && metodo === "PATCH") {
    const corpo = await lerJson<{ title?: unknown; proposal_markdown?: unknown }>(request, 250_000);
    const sets: string[] = [];
    const vals: Array<string | number> = [];

    if (corpo.title !== undefined) {
      if (typeof corpo.title !== "string" || !corpo.title.trim()) {
        throw new ErroHttp(400, "Campo 'title' deve ser texto não vazio.");
      }
      sets.push("title = ?");
      vals.push(corpo.title.trim().slice(0, 200));
    }
    if (corpo.proposal_markdown !== undefined) {
      if (typeof corpo.proposal_markdown !== "string" || !corpo.proposal_markdown.trim()) {
        throw new ErroHttp(400, "Campo 'proposal_markdown' deve ser texto não vazio.");
      }
      sets.push("proposal_markdown = ?");
      vals.push(corpo.proposal_markdown.trim().slice(0, 200_000));
    }
    if (sets.length === 0) {
      throw new ErroHttp(400, "Informe 'title' ou 'proposal_markdown'.");
    }

    const id = Number(proposta[1]);
    const r = await env.DB.prepare(`UPDATE proposals SET ${sets.join(", ")} WHERE id = ?`)
      .bind(...vals, id)
      .run();
    if (!r.meta.changes) throw new ErroHttp(404, "Proposta não encontrada.");
    return respostaJson({ ok: true, id });
  }

  if (proposta && metodo === "DELETE") {
    const r = await env.DB.prepare("DELETE FROM proposals WHERE id = ?").bind(Number(proposta[1])).run();
    if (!r.meta.changes) throw new ErroHttp(404, "Proposta não encontrada.");
    return respostaJson({ ok: true });
  }

  if (caminho === "/api/newsletter" && metodo === "GET") {
    const r = await env.DB.prepare(
      "SELECT id, week_label, created_at, new_count, digest_markdown, items_json, sources_json FROM newsletters ORDER BY id DESC LIMIT 12"
    ).all();
    return respostaJson({ items: r.results ?? [] });
  }

  if (caminho === "/api/newsletter/run" && metodo === "POST") {
    await aplicarLimite(env, request, quem, "radar");
    const resultado = await executarRadar(env);
    return respostaJson({
      ok: true,
      ...resultado,
      // Nomes antigos, para a tela anterior continuar funcionando:
      weekLabel: resultado.rotuloSemana,
      discoveredRelevant: resultado.relevantes,
      newlyInserted: resultado.inseridos,
    });
  }

  throw new ErroHttp(404, "Rota não encontrada.");
}

export default {
  async fetch(request: Request, rawEnv: Env, ctx: ExecutionContext): Promise<Response> {
    const env = rawEnv as AppEnv;
    const url = new URL(request.url);

    if (!url.pathname.startsWith("/api/")) {
      return env.ASSETS.fetch(request);
    }

    // Verificação de vida pública e mínima, sem contar dados nem revelar configuração.
    if (url.pathname === "/api/health" && request.method === "GET") {
      return respostaJson({ ok: true, service: "pjradar" });
    }

    try {
      const auth = await autenticar(request, env);
      if (!auth.ok) return respostaJson({ error: auth.motivo }, auth.status);
      console.log(JSON.stringify({ message: "http_request", method: request.method, path: url.pathname, quem: auth.identidade.tipo }));
      return await rotearApi(request, env, ctx, url, auth.identidade);
    } catch (err) {
      if (err instanceof ErroHttp) {
        return respostaJson({ error: err.message, ...err.extras }, err.status);
      }
      console.error(JSON.stringify({ message: "api_error", path: url.pathname, erro: String(err) }));
      return respostaJson({ error: "Erro interno. Veja os logs do Worker." }, 500);
    }
  },

  async scheduled(controller: ScheduledController, rawEnv: Env, ctx: ExecutionContext): Promise<void> {
    const env = rawEnv as AppEnv;
    console.log(JSON.stringify({ message: "cron_iniciado", cron: controller.cron, horario: controller.scheduledTime }));
    ctx.waitUntil(
      executarRadar(env)
        .then((r) =>
          console.log(
            JSON.stringify({
              message: "cron_concluido",
              semana: r.rotuloSemana,
              relevantes: r.relevantes,
              inseridos: r.inseridos,
              fontesComFalha: r.fontesComFalha,
              emailEnviado: r.emailEnviado,
            })
          )
        )
        .catch((err) => console.error(JSON.stringify({ message: "cron_falhou", erro: String(err) })))
    );
  },
} satisfies ExportedHandler<Env>;
