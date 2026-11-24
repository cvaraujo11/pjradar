/**
 * Adaptador para APIs no formato OpenAI Chat Completions: DeepSeek e Alibaba Qwen (Model Studio /
 * DashScope compatible-mode). Ambos aceitam `POST {base}/chat/completions` com `Authorization: Bearer`.
 */
import type { AppEnv } from "../env";
import { lerEventosSse } from "./sse";
import {
  classificarStatus,
  ErroLlm,
  semSegredos,
  sinalCombinado,
  type ContextoLlm,
  type PedidoLlm,
  type Provedor,
  type RespostaLlm,
} from "./tipos";

export interface ConfigOpenAiCompativel {
  id: string;
  nome: string;
  modelos: string[];
  modeloPadrao: (env: AppEnv) => string;
  chaveDoServidor: (env: AppEnv) => string | undefined;
  baseUrl: (env: AppEnv) => string;
  /** Campos extras que cada provedor entende (modo de raciocínio etc.). */
  corpoExtra?: (pedido: PedidoLlm, modelo: string) => Record<string, unknown>;
  /** Com raciocínio ligado, alguns provedores ignoram ou recusam `temperature`. */
  semTemperaturaComRaciocinio?: boolean;
}

interface RespostaChat {
  model?: string;
  choices?: Array<{ message?: { content?: string | null }; finish_reason?: string }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string; code?: string | number };
}

interface ChunkChat {
  model?: string;
  choices?: Array<{ delta?: { content?: string | null; reasoning_content?: string | null }; finish_reason?: string | null }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string; code?: string | number };
}

export function montarCorpoChat(cfg: ConfigOpenAiCompativel, pedido: PedidoLlm, modelo: string, stream = false): Record<string, unknown> {
  const corpo: Record<string, unknown> = {
    model: modelo,
    messages: [{ role: "system", content: pedido.system }, ...pedido.mensagens],
    max_tokens: pedido.maxTokens ?? 8192,
    stream,
  };
  if (!(pedido.raciocinio && cfg.semTemperaturaComRaciocinio)) {
    corpo.temperature = pedido.temperatura ?? 0.35;
  }
  return { ...corpo, ...(cfg.corpoExtra?.(pedido, modelo) ?? {}) };
}

async function requisitarChat(
  cfg: ConfigOpenAiCompativel,
  pedido: PedidoLlm,
  ctx: ContextoLlm,
  stream: boolean
): Promise<{ resp: Response; modelo: string }> {
  const chave = (ctx.chave || cfg.chaveDoServidor(ctx.env) || "").trim();
  if (!chave) throw new ErroLlm(`${cfg.nome}: nenhuma chave configurada.`, cfg.id, 401, false, true);
  const modelo = (pedido.modelo || cfg.modeloPadrao(ctx.env)).trim();
  const url = `${cfg.baseUrl(ctx.env).replace(/\/+$/, "")}/chat/completions`;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${chave}`,
  };
  if (ctx.env.CF_AIG_TOKEN && url.startsWith("https://gateway.ai.cloudflare.com/")) {
    headers["cf-aig-authorization"] = `Bearer ${ctx.env.CF_AIG_TOKEN}`;
  }

  let resp: Response;
  try {
    resp = await ctx.buscar(url, {
      method: "POST",
      headers,
      body: JSON.stringify(montarCorpoChat(cfg, pedido, modelo, stream)),
      signal: sinalCombinado(ctx.timeoutMs, ctx.signal),
    });
  } catch (err) {
    throw new ErroLlm(`${cfg.nome}: falha de rede ou tempo esgotado (${semSegredos(String(err))}).`, cfg.id, 0, true);
  }
  return { resp, modelo };
}

function erroChat(cfg: ConfigOpenAiCompativel, modelo: string, status: number, detalheBruto?: string): ErroLlm {
  const { transitorio, credencial } = classificarStatus(status);
  const detalhe = semSegredos(detalheBruto || `HTTP ${status}`);
  return new ErroLlm(`${cfg.nome} (${modelo}): ${detalhe}`, cfg.id, status, transitorio, credencial);
}

export function criarProvedorOpenAiCompativel(cfg: ConfigOpenAiCompativel): Provedor {
  return {
    id: cfg.id,
    nome: cfg.nome,
    modelos: cfg.modelos,
    modeloPadrao: cfg.modeloPadrao,
    exigeChave: true,
    configuradoNoServidor: (env) => Boolean(cfg.chaveDoServidor(env)),
    async gerar(pedido: PedidoLlm, ctx: ContextoLlm): Promise<RespostaLlm> {
      const { resp, modelo } = await requisitarChat(cfg, pedido, ctx, false);

      let dados: RespostaChat = {};
      try {
        dados = (await resp.json()) as RespostaChat;
      } catch {
        // corpo vazio ou HTML de erro; tratado pelo status abaixo
      }

      if (!resp.ok || dados.error) {
        throw erroChat(cfg, modelo, resp.status, dados.error?.message);
      }

      const texto = (dados.choices?.[0]?.message?.content || "").trim();
      if (!texto) {
        throw new ErroLlm(`${cfg.nome} (${modelo}): resposta vazia.`, cfg.id, resp.status, true);
      }
      return {
        texto,
        provedor: cfg.id,
        modelo: dados.model || modelo,
        uso: { entrada: dados.usage?.prompt_tokens, saida: dados.usage?.completion_tokens },
      };
    },
    async gerarStream(pedido: PedidoLlm, ctx: ContextoLlm, aoTrecho: (texto: string) => void): Promise<RespostaLlm> {
      const { resp, modelo } = await requisitarChat(cfg, pedido, ctx, true);
      if (!resp.ok) {
        let dados: RespostaChat = {};
        try {
          dados = (await resp.json()) as RespostaChat;
        } catch {
          // tratado pelo status
        }
        throw erroChat(cfg, modelo, resp.status, dados.error?.message);
      }
      if (!resp.body) {
        throw new ErroLlm(`${cfg.nome} (${modelo}): resposta sem stream.`, cfg.id, resp.status, true);
      }

      const partes: string[] = [];
      let modeloReal = modelo;
      let uso: { entrada?: number; saida?: number } | undefined;

      for await (const raw of lerEventosSse(resp.body)) {
        let chunk: ChunkChat;
        try {
          chunk = JSON.parse(raw) as ChunkChat;
        } catch {
          continue;
        }
        if (chunk.error) throw erroChat(cfg, modeloReal, resp.status, chunk.error.message);
        if (chunk.model) modeloReal = chunk.model;
        if (chunk.usage) {
          uso = { entrada: chunk.usage.prompt_tokens, saida: chunk.usage.completion_tokens };
        }
        const delta = chunk.choices?.[0]?.delta?.content;
        if (typeof delta === "string" && delta.length > 0) {
          partes.push(delta);
          aoTrecho(delta);
        }
      }

      const texto = partes.join("").trim();
      if (!texto) {
        throw new ErroLlm(`${cfg.nome} (${modeloReal}): resposta vazia.`, cfg.id, resp.status, true);
      }
      return { texto, provedor: cfg.id, modelo: modeloReal, uso };
    },
    async listarModelos(ctx: ContextoLlm): Promise<string[]> {
      const chave = (ctx.chave || cfg.chaveDoServidor(ctx.env) || "").trim();
      if (!chave) throw new ErroLlm(`${cfg.nome}: nenhuma chave configurada.`, cfg.id, 401, false, true);
      const r = await ctx.buscar(`${cfg.baseUrl(ctx.env).replace(/\/+$/, "")}/models`, {
        headers: { Authorization: `Bearer ${chave}` },
        signal: sinalCombinado(8000, ctx.signal),
      });
      if (!r.ok) throw new ErroLlm(`${cfg.nome}: /models respondeu HTTP ${r.status}`, cfg.id, r.status, true, r.status === 401 || r.status === 403);
      const dados = (await r.json()) as { data?: Array<{ id?: string }> };
      return (dados.data ?? []).map((m) => m.id ?? "").filter(Boolean);
    },
  };
}
