/**
 * Registro dos provedores de LLM e roteamento com fallback.
 *
 * Ordem padrão: o provedor escolhido na tela primeiro; depois `LLM_ORDEM`
 * (padrão "gemini,deepseek,qwen,workers-ai"), pulando os que não têm chave.
 * O Workers AI fica sempre por último como rede de segurança, porque não depende de chave externa.
 */
import type { AppEnv } from "../env";
import { provedorGemini } from "./gemini";
import { criarProvedorOpenAiCompativel } from "./openai-compativel";
import {
  ErroLlm,
  semSegredos,
  type ContextoLlm,
  type PedidoLlm,
  type Provedor,
  type RespostaLlm,
} from "./tipos";
import { provedorWorkersAi } from "./workers-ai";
import { fetchLivre } from "../util";

function baseViaGateway(env: AppEnv, provedorGateway: string): string | null {
  if (env.AI_GATEWAY_ID && env.CF_ACCOUNT_ID) {
    return `https://gateway.ai.cloudflare.com/v1/${env.CF_ACCOUNT_ID}/${env.AI_GATEWAY_ID}/${provedorGateway}`;
  }
  return null;
}

/**
 * DeepSeek: `deepseek-flash` (rápido, barato, 1M de contexto) e `deepseek-v4-pro`.
 * O modo de raciocínio vem ligado por padrão na API; aqui fica desligado, salvo pedido explícito,
 * para a resposta chegar mais rápido e custar menos.
 */
export const provedorDeepSeek = criarProvedorOpenAiCompativel({
  id: "deepseek",
  nome: "DeepSeek",
  modelos: ["deepseek-flash", "deepseek-v4-pro"],
  modeloPadrao: (env) => env.DEEPSEEK_MODEL || "deepseek-flash",
  chaveDoServidor: (env) => env.DEEPSEEK_API_KEY,
  baseUrl: (env) => baseViaGateway(env, "deepseek") || "https://api.deepseek.com",
  semTemperaturaComRaciocinio: true,
  corpoExtra: (pedido) =>
    pedido.raciocinio
      ? { thinking: { type: "enabled" }, reasoning_effort: "high" }
      : { thinking: { type: "disabled" } },
});

/**
 * Alibaba Qwen (Model Studio, modo compatível com OpenAI). A chave só funciona na região em que
 * foi criada: o padrão é Singapura (internacional). Para o endpoint por workspace, defina
 * DASHSCOPE_BASE_URL=https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1
 */
export const provedorQwen = criarProvedorOpenAiCompativel({
  id: "qwen",
  nome: "Alibaba Qwen",
  modelos: ["qwen3.7-plus", "qwen4-max", "qwen4-max-preview", "qwen3.8-flash", "qwen-plus"],
  modeloPadrao: (env) => env.QWEN_MODEL || "qwen3.7-plus",
  chaveDoServidor: (env) => env.DASHSCOPE_API_KEY,
  baseUrl: (env) => env.DASHSCOPE_BASE_URL || "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
  semTemperaturaComRaciocinio: true,
  corpoExtra: (pedido) => ({ enable_thinking: Boolean(pedido.raciocinio) }),
});

export const PROVEDORES: Provedor[] = [provedorGemini, provedorDeepSeek, provedorQwen, provedorWorkersAi];

export function acharProvedor(id: string | undefined): Provedor | undefined {
  return PROVEDORES.find((p) => p.id === (id || "").trim().toLowerCase());
}

/** Lista pública (sem chaves) para a tela montar o seletor. */
export function descreverProvedores(env: AppEnv) {
  return PROVEDORES.map((p) => ({
    id: p.id,
    nome: p.nome,
    modelos: p.modelos,
    modeloPadrao: p.modeloPadrao(env),
    configuradoNoServidor: p.configuradoNoServidor(env),
    exigeChave: p.exigeChave,
  }));
}

export interface Escolha {
  provedor?: string;
  modelo?: string;
  /** Chave digitada pela pessoa, válida só para o provedor escolhido. */
  chave?: string;
}

export interface Tentativa {
  provedor: string;
  modelo?: string;
  ok: boolean;
  erro?: string;
  ms: number;
}

export interface ResultadoRoteado extends RespostaLlm {
  tentativas: Tentativa[];
}

export function montarCadeia(env: AppEnv, escolha: Escolha): Array<{ provedor: Provedor; modelo?: string; chave?: string }> {
  const ordem = (env.LLM_ORDEM || "gemini,deepseek,qwen,workers-ai")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const cadeia: Array<{ provedor: Provedor; modelo?: string; chave?: string }> = [];
  const escolhido = acharProvedor(escolha.provedor);
  if (escolhido) {
    cadeia.push({ provedor: escolhido, modelo: escolha.modelo, chave: escolha.chave });
  }
  for (const id of ordem) {
    const p = acharProvedor(id);
    if (!p || cadeia.some((c) => c.provedor.id === p.id)) continue;
    if (p.exigeChave && !p.configuradoNoServidor(env)) continue;
    cadeia.push({ provedor: p });
  }
  if (!cadeia.some((c) => c.provedor.id === provedorWorkersAi.id) && provedorWorkersAi.configuradoNoServidor(env)) {
    cadeia.push({ provedor: provedorWorkersAi });
  }
  return cadeia;
}

export interface OpcoesGeracao {
  buscar?: typeof fetch;
  timeoutMs?: number;
  maxTentativas?: number;
  signal?: AbortSignal;
}

export interface OpcoesStream extends OpcoesGeracao {
  aoTrecho: (texto: string) => void;
  aoStatus?: (info: { provedor: string; nome: string; modelo?: string; tentativa: number }) => void;
}

async function executarCadeia(
  env: AppEnv,
  pedido: PedidoLlm,
  escolha: Escolha,
  opcoes: OpcoesGeracao,
  aoTrecho?: (texto: string) => void,
  aoStatus?: OpcoesStream["aoStatus"]
): Promise<ResultadoRoteado> {
  const cadeia = montarCadeia(env, escolha).slice(0, opcoes.maxTentativas ?? 4);
  const tentativas: Tentativa[] = [];

  for (const [i, item] of cadeia.entries()) {
    if (opcoes.signal?.aborted) break;
    aoStatus?.({
      provedor: item.provedor.id,
      nome: item.provedor.nome,
      modelo: item.modelo || item.provedor.modeloPadrao(env),
      tentativa: i + 1,
    });

    const inicio = Date.now();
    let jaEmitiu = false;
    const emitir = (t: string) => {
      if (!t || !aoTrecho) return;
      jaEmitiu = true;
      aoTrecho(t);
    };

    const ctx: ContextoLlm = {
      env,
      chave: item.chave,
      buscar: opcoes.buscar ?? fetchLivre,
      timeoutMs: opcoes.timeoutMs ?? 90_000,
      signal: opcoes.signal,
    };

    try {
      let resposta: RespostaLlm;
      if (aoTrecho) {
        if (item.provedor.gerarStream) {
          resposta = await item.provedor.gerarStream({ ...pedido, modelo: item.modelo }, ctx, emitir);
        } else {
          resposta = await item.provedor.gerar({ ...pedido, modelo: item.modelo }, ctx);
          emitir(resposta.texto);
        }
      } else {
        resposta = await item.provedor.gerar({ ...pedido, modelo: item.modelo }, ctx);
      }
      tentativas.push({ provedor: item.provedor.id, modelo: resposta.modelo, ok: true, ms: Date.now() - inicio });
      return { ...resposta, tentativas };
    } catch (err) {
      const msg = semSegredos(err instanceof Error ? err.message : String(err));
      tentativas.push({ provedor: item.provedor.id, modelo: item.modelo, ok: false, erro: msg, ms: Date.now() - inicio });
      console.warn(JSON.stringify({ message: "llm_tentativa_falhou", provedor: item.provedor.id, erro: msg }));

      if (opcoes.signal?.aborted) {
        throw new ErroLlmEsgotado("Geração interrompida.", tentativas, 499);
      }
      if (jaEmitiu) {
        throw new ErroLlmEsgotado(`Stream interrompido após resposta parcial (${item.provedor.nome}): ${msg}`, tentativas, 502);
      }

      // Chave digitada pela pessoa e recusada: avisar em vez de gastar a chave do servidor em silêncio.
      const ehEscolhaComChaveDaPessoa = i === 0 && Boolean(item.chave);
      if (err instanceof ErroLlm && err.credencial && ehEscolhaComChaveDaPessoa) {
        throw new ErroLlmEsgotado(`A chave informada para ${item.provedor.nome} foi recusada: ${msg}`, tentativas, 401);
      }
    }
  }

  if (opcoes.signal?.aborted) {
    throw new ErroLlmEsgotado("Geração interrompida.", tentativas, 499);
  }
  throw new ErroLlmEsgotado(
    cadeia.length === 0
      ? "Nenhum provedor de LLM disponível. Configure uma chave ou o binding AI."
      : "Todos os provedores de LLM falharam.",
    tentativas,
    502
  );
}

export async function gerarComFallback(
  env: AppEnv,
  pedido: PedidoLlm,
  escolha: Escolha = {},
  opcoes: OpcoesGeracao = {}
): Promise<ResultadoRoteado> {
  return executarCadeia(env, pedido, escolha, opcoes);
}

export async function gerarStreamComFallback(
  env: AppEnv,
  pedido: PedidoLlm,
  escolha: Escolha = {},
  opcoes: OpcoesStream
): Promise<ResultadoRoteado> {
  return executarCadeia(env, pedido, escolha, opcoes, opcoes.aoTrecho, opcoes.aoStatus);
}

export class ErroLlmEsgotado extends Error {
  constructor(
    message: string,
    readonly tentativas: Tentativa[],
    readonly status: number
  ) {
    super(message);
    this.name = "ErroLlmEsgotado";
  }
}
