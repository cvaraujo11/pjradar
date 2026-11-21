/**
 * Google Gemini (AI Studio), pela API nativa `generateContent`.
 * A chave vai no cabeçalho `x-goog-api-key`, nunca na URL (URLs aparecem em logs).
 */
import type { AppEnv } from "../env";
import { classificarStatus, ErroLlm, semSegredos, type ContextoLlm, type PedidoLlm, type Provedor, type RespostaLlm } from "./tipos";

const MODELOS_GEMINI = ["gemini-3.8-flash", "gemini-3.8-flash-lite", "gemini-3.8-pro", "gemini-2.5-pro"];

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

export function montarCorpoGemini(pedido: PedidoLlm): Record<string, unknown> {
  return {
    systemInstruction: { parts: [{ text: pedido.system }] },
    contents: pedido.mensagens.map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }],
    })),
    generationConfig: {
      temperature: pedido.temperatura ?? 0.35,
      maxOutputTokens: pedido.maxTokens ?? 8192,
    },
  };
}

async function chamarUmaVez(pedido: PedidoLlm, modelo: string, chave: string, ctx: ContextoLlm): Promise<RespostaLlm> {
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
      body: JSON.stringify(montarCorpoGemini(pedido)),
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
      // Pico de demanda no modelo escolhido: tenta uma vez o flash-lite, que costuma ter folga.
      if (err instanceof ErroLlm && err.transitorio && modelo !== "gemini-3.8-flash-lite") {
        return chamarUmaVez(pedido, "gemini-3.8-flash-lite", chave, ctx);
      }
      throw err;
    }
  },
};
