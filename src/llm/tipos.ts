import type { AppEnv } from "../env";

export interface Mensagem {
  role: "user" | "assistant";
  content: string;
}

export interface PedidoLlm {
  system: string;
  mensagens: Mensagem[];
  modelo?: string;
  temperatura?: number;
  maxTokens?: number;
  /** Liga o modo de raciocínio onde o provedor permite (mais lento e mais caro). */
  raciocinio?: boolean;
}

export interface RespostaLlm {
  texto: string;
  provedor: string;
  modelo: string;
  uso?: { entrada?: number; saida?: number };
}

export interface ContextoLlm {
  env: AppEnv;
  /** Chave informada pela pessoa no navegador; tem prioridade sobre a do servidor. */
  chave?: string;
  buscar: typeof fetch;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface Provedor {
  id: string;
  nome: string;
  modelos: string[];
  modeloPadrao: (env: AppEnv) => string;
  /** O servidor tem credencial própria para este provedor? */
  configuradoNoServidor: (env: AppEnv) => boolean;
  /** Precisa de chave (do servidor ou da pessoa) para funcionar? */
  exigeChave: boolean;
  gerar: (pedido: PedidoLlm, ctx: ContextoLlm) => Promise<RespostaLlm>;
  gerarStream?: (pedido: PedidoLlm, ctx: ContextoLlm, aoTrecho: (texto: string) => void) => Promise<RespostaLlm>;
  /** Modelos que a conta enxerga agora, direto da API do provedor. */
  listarModelos?: (ctx: ContextoLlm) => Promise<string[]>;
}

export function sinalCombinado(timeoutMs: number, externo?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return externo ? AbortSignal.any([timeout, externo]) : timeout;
}

/**
 * Erro de um provedor. `transitorio` indica que vale tentar o próximo provedor da cadeia;
 * `credencial` indica chave ausente, inválida ou sem permissão.
 */
export class ErroLlm extends Error {
  constructor(
    message: string,
    readonly provedor: string,
    readonly status: number,
    readonly transitorio: boolean,
    readonly credencial = false
  ) {
    super(message);
    this.name = "ErroLlm";
  }
}

export function classificarStatus(status: number): { transitorio: boolean; credencial: boolean } {
  return {
    transitorio: status === 0 || status === 404 || status === 408 || status === 409 || status === 429 || status >= 500,
    credencial: status === 401 || status === 403,
  };
}

/** Tira chaves e tokens de mensagens de erro antes de registrar ou devolver ao navegador. */
export function semSegredos(texto: string): string {
  return texto
    .replace(/(key|token|authorization)=([^&\s"]+)/gi, "$1=***")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer ***")
    .replace(/\b(sk|AIza)[A-Za-z0-9_-]{10,}\b/g, "***");
}
