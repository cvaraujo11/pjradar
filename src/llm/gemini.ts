/**
 * Google Gemini (AI Studio), pela API nativa `generateContent`.
 * A chave vai no cabeçalho `x-goog-api-key`, nunca na URL (URLs aparecem em logs).
 */
import type { AppEnv } from "../env";
import { classificarStatus, ErroLlm, semSegredos, type ContextoLlm, type PedidoLlm, type Provedor, type RespostaLlm } from "./tipos";

/** Sugestões iniciais; a lista real vem de ListModels (listarModelosGemini). */
const MODELOS_GEMINI = ["gemini-3.8-flash", "gemini-flash-latest", "gemini-pro-latest", "gemini-2.5-pro"];

const NAO_TEXTO = /tts|image|embedding|aqa|audio|robotics|computer-use|live|native|veo|imagen|learnlm|gemma|banana|transcribe|customtools/i;

/** Ordem de preferência para reserva: flash (rápido) antes de pro. */
export function ordenarModelosGemini(nomes: string[]): string[] {
  const peso = (n: string) => {
    let p = /flash-lite/i.test(n) ? 1 : /flash/i.test(n) ? 0 : /pro/i.test(n) ? 2 : 3;
    if (/-latest$/i.test(n)) p -= 0.5; // alias estável mantido pelo Google
    if (/preview|exp|omni|-(neon|argon|carbon|hydrogen)\b/i.test(n)) p += 4; // prévias e codinomes por último
    return p;
  };
  return [...new Set(nomes)].sort((a, b) => peso(a) - peso(b) || b.localeCompare(a, "en", { numeric: true }));
}

/** Gemini 3 e 4 (e os aliases -latest) aceitam thinkingLevel; o 2.5 usa thinkingBudget e fica no padrão. */
export function aceitaThinkingLevel(modelo: string): boolean {
  return /^gemini-(3|4)|^gemini-(flash|pro|flash-lite)-latest$/i.test(modelo);
}

let cacheModelos: { chave: string; nomes: string[]; expiraEm: number } | null = null;

export async function listarModelosGemini(chave: string, ctx: ContextoLlm): Promise<string[]> {
  const agora = Date.now();
  const marca = chave.slice(-6);
  if (cacheModelos && cacheModelos.chave === marca && cacheModelos.expiraEm > agora) return cacheModelos.nomes;
  const r = await ctx.buscar(`${baseGemini(ctx.env)}/models?pageSize=200`, {
    headers: { "x-goog-api-key": chave },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new ErroLlm(`Gemini: ListModels respondeu HTTP ${r.status}`, "gemini", r.status, true, r.status === 400 || r.status === 403);
  const dados = (await r.json()) as { models?: Array<{ name?: string; supportedGenerationMethods?: string[] }> };
  const nomes = ordenarModelosGemini(
    (dados.models ?? [])
      .filter((m) => (m.supportedGenerationMethods ?? []).includes("generateContent"))
      .map((m) => (m.name ?? "").replace(/^models\//, ""))
      .filter((n) => /^gemini/i.test(n) && !NAO_TEXTO.test(n))
  );
  cacheModelos = { chave: marca, nomes, expiraEm: agora + 60 * 60 * 1000 };
  return nomes;
}

const MODELOS_ANTIGOS: Record<string, string> = {
  "gemini-2.5-flash": "gemini-3.8-flash",
  "gemini-2.0-flash": "gemini-3.8-flash",
  "gemini-1.5-flash": "gemini-3.8-flash",
};

export function normalizarModeloGemini(modelo: string): string {
  const limpo = modelo.replace(/^models\//, "").trim();
  return MODELOS_ANTIGOS[limpo] || limpo || "gemini-3.8-flash";
}

function baseGemini(env: AppEnv): string {
  if (env.AI_GATEWAY_ID && env.CF_ACCOUNT_ID) {
    return `https://gateway.ai.cloudflare.com/v1/${env.CF_ACCOUNT_ID}/${env.AI_GATEWAY_ID}/google-ai-studio/v1beta`;
  }
  return "https://generativelanguage.googleapis.com/v1beta";
}

interface RespostaGemini {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> }; finishReason?: string }>;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
  promptFeedback?: { blockReason?: string };
  error?: { message?: string; status?: string };
}

export function montarCorpoGemini(pedido: PedidoLlm, modelo = "", comThinking = true): Record<string, unknown> {
  const generationConfig: Record<string, unknown> = {
    temperature: pedido.temperatura ?? 0.35,
    maxOutputTokens: pedido.maxTokens ?? 8192,
  };
  // O padrão desses modelos é pensar em nível "medium", o que levava ~60 s até para responder "ok".
  if (comThinking && aceitaThinkingLevel(modelo)) {
    generationConfig.thinkingConfig = { thinkingLevel: pedido.raciocinio ? "high" : "low" };
  }
  return {
    systemInstruction: { parts: [{ text: pedido.system }] },
    contents: pedido.mensagens.map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }],
    })),
    generationConfig,
  };
}

async function chamarUmaVez(pedido: PedidoLlm, modelo: string, chave: string, ctx: ContextoLlm): Promise<RespostaLlm> {
  try {
    return await chamarComCorpo(pedido, modelo, chave, ctx, true);
  } catch (err) {
    // Modelo que não aceita thinkingLevel responde 400 citando o campo: repete sem ele.
    if (err instanceof ErroLlm && err.status === 400 && /thinking/i.test(err.message)) {
      return chamarComCorpo(pedido, modelo, chave, ctx, false);
    }
    throw err;
  }
}

async function chamarComCorpo(
  pedido: PedidoLlm,
  modelo: string,
  chave: string,
  ctx: ContextoLlm,
  comThinking: boolean
): Promise<RespostaLlm> {
  const url = `${baseGemini(ctx.env)}/models/${encodeURIComponent(modelo)}:generateContent`;
  const headers: Record<string, string> = { "Content-Type": "application/json", "x-goog-api-key": chave };
  if (ctx.env.CF_AIG_TOKEN && url.startsWith("https://gateway.ai.cloudflare.com/")) {
    headers["cf-aig-authorization"] = `Bearer ${ctx.env.CF_AIG_TOKEN}`;
  }

  let resp: Response;
  try {
    resp = await ctx.buscar(url, {
      method: "POST",
      headers,
      body: JSON.stringify(montarCorpoGemini(pedido, modelo, comThinking)),
      signal: AbortSignal.timeout(ctx.timeoutMs),
    });
  } catch (err) {
    throw new ErroLlm(`Gemini: falha de rede ou tempo esgotado (${semSegredos(String(err))}).`, "gemini", 0, true);
  }

  let dados: RespostaGemini = {};
  try {
    dados = (await resp.json()) as RespostaGemini;
  } catch {
    // tratado pelo status
  }

  if (!resp.ok || dados.error) {
    const { transitorio, credencial } = classificarStatus(resp.status);
    // A API do Gemini responde 400 para chave inválida ("API key not valid").
    const chaveRuim = /api key not valid|api_key_invalid|permission/i.test(dados.error?.message || "");
    throw new ErroLlm(
      `Gemini (${modelo}): ${semSegredos(dados.error?.message || `HTTP ${resp.status}`)}`,
      "gemini",
      resp.status,
      transitorio || /high demand|overloaded|try again/i.test(dados.error?.message || ""),
      credencial || chaveRuim
    );
  }

  const partes = dados.candidates?.[0]?.content?.parts || [];
  const texto = partes
    .filter((p) => !p.thought)
    .map((p) => p.text || "")
    .join("\n")
    .trim();
  if (!texto) {
    const motivo = dados.promptFeedback?.blockReason || dados.candidates?.[0]?.finishReason || "resposta vazia";
    throw new ErroLlm(`Gemini (${modelo}): ${motivo}.`, "gemini", resp.status, true);
  }
  return {
    texto,
    provedor: "gemini",
    modelo,
    uso: { entrada: dados.usageMetadata?.promptTokenCount, saida: dados.usageMetadata?.candidatesTokenCount },
  };
}

export const provedorGemini: Provedor = {
  id: "gemini",
  nome: "Google Gemini",
  modelos: MODELOS_GEMINI,
  modeloPadrao: (env) => normalizarModeloGemini(env.GEMINI_MODEL || "gemini-3.8-flash"),
  exigeChave: true,
  configuradoNoServidor: (env) => Boolean(env.GEMINI_API_KEY),
  async gerar(pedido, ctx) {
    const chave = (ctx.chave || ctx.env.GEMINI_API_KEY || "").trim();
    if (!chave) throw new ErroLlm("Gemini: nenhuma chave configurada.", "gemini", 401, false, true);
    const modelo = normalizarModeloGemini(pedido.modelo || provedorGemini.modeloPadrao(ctx.env));

    try {
      return await chamarUmaVez(pedido, modelo, chave, ctx);
    } catch (err) {
      if (!(err instanceof ErroLlm) || !err.transitorio) throw err;
      // Modelo inexistente ou em pico: tenta uma vez o melhor flash que a conta enxerga de fato.
      let reserva: string | undefined;
      try {
        reserva = (await listarModelosGemini(chave, ctx)).find((m) => m !== modelo && /flash/i.test(m));
      } catch {
        throw err;
      }
      if (!reserva) throw err;
      try {
        return await chamarUmaVez(pedido, reserva, chave, ctx);
      } catch (err2) {
        const msg = err2 instanceof Error ? err2.message : String(err2);
        throw new ErroLlm(`${err.message} | reserva: ${msg}`, "gemini", err.status, true, err.credencial);
      }
    }
  },
  listarModelos: (ctx) => listarModelosGemini((ctx.chave || ctx.env.GEMINI_API_KEY || "").trim(), ctx),
};

/** Só para os testes. */
export function _limparCacheModelosGemini(): void {
  cacheModelos = null;
}
