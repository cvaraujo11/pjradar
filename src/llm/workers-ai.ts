/**
 * Workers AI: roda na própria conta Cloudflare, sem chave externa. É o último recurso da cadeia
 * e o padrão quando nenhuma chave está configurada. Inclui modelos abertos da DeepSeek e da Qwen
 * hospedados pelo Cloudflare, uma forma de usar essas famílias sem conta nos provedores.
 */
import { lerEventosSse } from "./sse";
import { ErroLlm, semSegredos, type PedidoLlm, type Provedor, type RespostaLlm } from "./tipos";

const MODELOS_WORKERS_AI = [
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  "@cf/deepseek-ai/deepseek-v4-flash-0731",
  "@cf/qwen/qwen3.8-27b",
  "@cf/openai/gpt-oss-120b",
];

interface SaidaWorkersAi {
  response?: string | null;
  choices?: Array<{ message?: { content?: string | null }; delta?: { content?: string | null } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

function resolverModeloWorkersAi(modelo?: string): string {
  return modelo && MODELOS_WORKERS_AI.includes(modelo) ? modelo : MODELOS_WORKERS_AI[0]!;
}

function payloadWorkersAi(pedido: PedidoLlm, stream: boolean) {
  return {
    messages: [{ role: "system", content: pedido.system }, ...pedido.mensagens],
    max_tokens: Math.min(pedido.maxTokens ?? 4096, 4096),
    temperature: pedido.temperatura ?? 0.35,
    ...(stream ? { stream: true } : {}),
  };
}

export function extrairTextoWorkersAi(saida: unknown): string {
  const s = (saida ?? {}) as SaidaWorkersAi;
  if (typeof s.response === "string") return s.response.trim();
  return (s.choices?.[0]?.message?.content || "").trim();
}

export const provedorWorkersAi: Provedor = {
  id: "workers-ai",
  nome: "Cloudflare Workers AI",
  modelos: MODELOS_WORKERS_AI,
  modeloPadrao: () => MODELOS_WORKERS_AI[0]!,
  exigeChave: false,
  configuradoNoServidor: (env) => Boolean(env.AI),
  async gerar(pedido, ctx) {
    const modelo = resolverModeloWorkersAi(pedido.modelo);
    let saida: unknown;
    try {
      saida = await ctx.env.AI.run(modelo as Parameters<Ai["run"]>[0], payloadWorkersAi(pedido, false) as never);
    } catch (err) {
      throw new ErroLlm(`Workers AI (${modelo}): ${semSegredos(String(err))}`, "workers-ai", 500, true);
    }
    const texto = extrairTextoWorkersAi(saida);
    if (!texto) throw new ErroLlm(`Workers AI (${modelo}): resposta vazia.`, "workers-ai", 500, true);
    const uso = (saida as SaidaWorkersAi).usage;
    return { texto, provedor: "workers-ai", modelo, uso: { entrada: uso?.prompt_tokens, saida: uso?.completion_tokens } };
  },
  async gerarStream(pedido, ctx, aoTrecho): Promise<RespostaLlm> {
    const modelo = resolverModeloWorkersAi(pedido.modelo);
    let saida: unknown;
    try {
      saida = await ctx.env.AI.run(modelo as Parameters<Ai["run"]>[0], payloadWorkersAi(pedido, true) as never);
    } catch (err) {
      throw new ErroLlm(`Workers AI (${modelo}): ${semSegredos(String(err))}`, "workers-ai", 500, true);
    }

    if (saida && typeof (saida as ReadableStream<Uint8Array>).getReader === "function") {
      const partes: string[] = [];
      let uso: { entrada?: number; saida?: number } | undefined;
      for await (const raw of lerEventosSse(saida as ReadableStream<Uint8Array>)) {
        let dados: SaidaWorkersAi;
        try {
          dados = JSON.parse(raw) as SaidaWorkersAi;
        } catch {
          continue;
        }
        if (dados.usage) {
          uso = { entrada: dados.usage.prompt_tokens, saida: dados.usage.completion_tokens };
        }
        const trecho =
          typeof dados.response === "string"
            ? dados.response
            : typeof dados.choices?.[0]?.delta?.content === "string"
              ? dados.choices[0].delta.content
              : "";
        if (trecho) {
          partes.push(trecho);
          aoTrecho(trecho);
        }
      }
      const texto = partes.join("").trim();
      if (!texto) throw new ErroLlm(`Workers AI (${modelo}): resposta vazia.`, "workers-ai", 500, true);
      return { texto, provedor: "workers-ai", modelo, uso };
    }

    const texto = extrairTextoWorkersAi(saida);
    if (!texto) throw new ErroLlm(`Workers AI (${modelo}): resposta vazia.`, "workers-ai", 500, true);
    aoTrecho(texto);
    const uso = (saida as SaidaWorkersAi).usage;
    return { texto, provedor: "workers-ai", modelo, uso: { entrada: uso?.prompt_tokens, saida: uso?.completion_tokens } };
  },
  listarModelos: async () => MODELOS_WORKERS_AI,
};
