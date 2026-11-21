/**
 * Controle de acesso da API.
 *
 * O PJRadar guarda o portfólio do proponente, as propostas geradas e usa chaves pagas de LLM,
 * então nenhuma rota de /api/* (exceto /api/health) responde sem identificação. Duas formas,
 * aceitas ao mesmo tempo:
 *
 * 1. Cloudflare Access (recomendado para o navegador): a aplicação do Zero Trust fica na frente
 *    do domínio e manda o cabeçalho `Cf-Access-Jwt-Assertion`. Conferimos assinatura, emissor,
 *    audiência e validade aqui também, para não depender só da configuração do painel.
 * 2. Token Bearer (`PJRADAR_API_TOKEN`), para scripts ou enquanto o Access não estiver pronto.
 *
 * Sem nenhuma das duas configuradas, a API recusa tudo (fail closed). `PERMITIR_SEM_AUTH=true`
 * existe só para `wrangler dev`.
 */
import type { AppEnv } from "./env";

export type Identidade =
  | { tipo: "access"; email: string }
  | { tipo: "token" }
  | { tipo: "dev" };

export type ResultadoAuth =
  | { ok: true; identidade: Identidade }
  | { ok: false; status: 401 | 503; motivo: string };

interface Jwk extends JsonWebKey {
  kid?: string;
}

let cacheJwks: { dominio: string; chaves: Jwk[]; expiraEm: number } | null = null;

function base64UrlParaBytes(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(b64url.length / 4) * 4, "=");
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function decodificarJson<T>(parte: string): T {
  return JSON.parse(new TextDecoder().decode(base64UrlParaBytes(parte))) as T;
}

/** Comparação em tempo constante, para o token não vazar por diferença de tempo. */
export function iguaisEmTempoConstante(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  const n = Math.max(ea.length, eb.length);
  for (let i = 0; i < n; i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

async function obterJwks(dominio: string, buscar: typeof fetch): Promise<Jwk[]> {
  const agora = Date.now();
  if (cacheJwks && cacheJwks.dominio === dominio && cacheJwks.expiraEm > agora) {
    return cacheJwks.chaves;
  }
  const r = await buscar(`https://${dominio}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error(`JWKS do Access respondeu HTTP ${r.status}`);
  const dados = (await r.json()) as { keys?: Jwk[] };
  const chaves = dados.keys ?? [];
  cacheJwks = { dominio, chaves, expiraEm: agora + 60 * 60 * 1000 };
  return chaves;
}

/** Valida um JWT do Cloudflare Access. Devolve o e-mail ou lança um erro com o motivo. */
export async function validarJwtAccess(
  token: string,
  dominioEquipe: string,
  audiencia: string,
  buscar: typeof fetch = fetch,
  agoraSeg: number = Math.floor(Date.now() / 1000)
): Promise<string> {
  const partes = token.split(".");
  if (partes.length !== 3) throw new Error("JWT malformado");
  const [cabB64, corpoB64, assB64] = partes as [string, string, string];
  const cab = decodificarJson<{ alg?: string; kid?: string }>(cabB64);
  if (cab.alg !== "RS256") throw new Error(`algoritmo não aceito: ${cab.alg}`);

  const chaves = await obterJwks(dominioEquipe, buscar);
  const jwk = chaves.find((k) => k.kid === cab.kid);
  if (!jwk) throw new Error("chave do JWT não encontrada no JWKS");

  const chave = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );
  const valida = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    chave,
    base64UrlParaBytes(assB64),
    new TextEncoder().encode(`${cabB64}.${corpoB64}`)
  );
  if (!valida) throw new Error("assinatura inválida");

  const corpo = decodificarJson<{ aud?: string | string[]; iss?: string; exp?: number; nbf?: number; email?: string }>(
    corpoB64
  );
  const auds = Array.isArray(corpo.aud) ? corpo.aud : [corpo.aud];
  if (!auds.includes(audiencia)) throw new Error("audiência não confere");
  if (corpo.iss !== `https://${dominioEquipe}`) throw new Error("emissor não confere");
  if (typeof corpo.exp !== "number" || corpo.exp < agoraSeg) throw new Error("JWT expirado");
  if (typeof corpo.nbf === "number" && corpo.nbf > agoraSeg + 60) throw new Error("JWT ainda não é válido");
  return corpo.email ?? "desconhecido";
}

export async function autenticar(request: Request, env: AppEnv, buscar: typeof fetch = fetch): Promise<ResultadoAuth> {
  const temAccess = Boolean(env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD);
  const temToken = Boolean(env.PJRADAR_API_TOKEN);

  const autorizacao = request.headers.get("Authorization") || "";
  if (temToken && autorizacao.startsWith("Bearer ")) {
    if (iguaisEmTempoConstante(autorizacao.slice(7).trim(), env.PJRADAR_API_TOKEN!)) {
      return { ok: true, identidade: { tipo: "token" } };
    }
    return { ok: false, status: 401, motivo: "Token inválido." };
  }

  const jwt = request.headers.get("Cf-Access-Jwt-Assertion");
  if (temAccess && jwt) {
    try {
      const email = await validarJwtAccess(jwt, env.ACCESS_TEAM_DOMAIN!, env.ACCESS_AUD!, buscar);
      return { ok: true, identidade: { tipo: "access", email } };
    } catch (err) {
      console.warn(JSON.stringify({ message: "access_jwt_recusado", motivo: String(err) }));
      return { ok: false, status: 401, motivo: "Sessão do Cloudflare Access inválida." };
    }
  }

  if (env.PERMITIR_SEM_AUTH === "true") {
    return { ok: true, identidade: { tipo: "dev" } };
  }

  if (!temAccess && !temToken) {
    return {
      ok: false,
      status: 503,
      motivo: "Acesso não configurado: defina ACCESS_TEAM_DOMAIN + ACCESS_AUD ou o segredo PJRADAR_API_TOKEN.",
    };
  }
  return { ok: false, status: 401, motivo: "Autenticação necessária." };
}

/** Só para os testes: limpa o cache de chaves entre casos. */
export function _limparCacheJwks(): void {
  cacheJwks = null;
}
