/**
 * Adaptador para APIs no formato OpenAI Chat Completions: DeepSeek e Alibaba Qwen (Model Studio /
 * DashScope compatible-mode). Ambos aceitam `POST {base}/chat/completions` com `Authorization: Bearer`.
 */
import type { AppEnv } from "../env";
import { classificarStatus, ErroLlm, semSegredos, type ContextoLlm, type PedidoLlm, type Provedor, type RespostaLlm } from "./tipos";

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

export function montarCorpoChat(cfg: ConfigOpenAiCompativel, pedido: PedidoLlm, modelo: string): Record<string, unknown> {
  const corpo: Record<string, unknown> = {
    model: modelo,
    messages: [{ role: "system", content: pedido.system }, ...pedido.mensagens],
    max_tokens: pedido.maxTokens ?? 8192,
    stream: false,
  };
  if (!(pedido.raciocinio && cfg.semTemperaturaComRaciocinio)) {
    corpo.temperature = pedido.temperatura ?? 0.35;
  }
  return { ...corpo, ...(cfg.corpoExtra?.(pedido, modelo) ?? {}) };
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
          body: JSON.stringify(montarCorpoChat(cfg, pedido, modelo)),
          signal: AbortSignal.timeout(ctx.timeoutMs),
        });
      } catch (err) {
        throw new ErroLlm(`${cfg.nome}: falha de rede ou tempo esgotado (${semSegredos(String(err))}).`, cfg.id, 0, true);
      }

      let dados: RespostaChat = {};
      try {
        dados = (await resp.json()) as RespostaChat;
      } catch {
        // corpo vazio ou HTML de erro; tratado pelo status abaixo
      }

      if (!resp.ok || dados.error) {
        const { transitorio, credencial } = classificarStatus(resp.status);
        const detalhe = semSegredos(dados.error?.message || `HTTP ${resp.status}`);
        throw new ErroLlm(`${cfg.nome} (${modelo}): ${detalhe}`, cfg.id, resp.status, transitorio, credencial);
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
    async listarModelos(ctx: ContextoLlm): Promise<string[]> {
      const chave = (ctx.chave || cfg.chaveDoServidor(ctx.env) || "").trim();
      if (!chave) throw new ErroLlm(`${cfg.nome}: nenhuma chave configurada.`, cfg.id, 401, false, true);
      const r = await ctx.buscar(`${cfg.baseUrl(ctx.env).replace(/\/+$/, "")}/models`, {
        headers: { Authorization: `Bearer ${chave}` },
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) throw new ErroLlm(`${cfg.nome}: /models respondeu HTTP ${r.status}`, cfg.id, r.status, true, r.status === 401 || r.status === 403);
      const dados = (await r.json()) as { data?: Array<{ id?: string }> };
      return (dados.data ?? []).map((m) => m.id ?? "").filter(Boolean);
    },
  };
}
