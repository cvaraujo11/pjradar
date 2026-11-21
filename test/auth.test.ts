import { beforeEach, describe, expect, it } from "vitest";
import { _limparCacheJwks, autenticar, iguaisEmTempoConstante, validarJwtAccess } from "../src/auth";
import type { AppEnv } from "../src/env";

const EQUIPE = "equipe.cloudflareaccess.com";
const AUD = "aud-teste";

function b64url(bytes: Uint8Array | string): string {
  const raw = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  let bin = "";
  for (const b of raw) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function gerarChaves() {
  const par = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"]
  )) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", par.publicKey)) as JsonWebKey;
  return { privada: par.privateKey, jwk: { ...jwk, kid: "k1" } };
}

async function assinar(privada: CryptoKey, corpo: Record<string, unknown>, kid = "k1") {
  const cab = b64url(JSON.stringify({ alg: "RS256", kid }));
  const pl = b64url(JSON.stringify(corpo));
  const ass = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privada, new TextEncoder().encode(`${cab}.${pl}`)));
  return `${cab}.${pl}.${b64url(ass)}`;
}

function buscarJwks(jwk: JsonWebKey): typeof fetch {
  return (async () => new Response(JSON.stringify({ keys: [jwk] }))) as unknown as typeof fetch;
}

const agora = Math.floor(Date.now() / 1000);
const corpoValido = { aud: [AUD], iss: `https://${EQUIPE}`, exp: agora + 600, email: "pessoa@exemplo.org" };

describe("validarJwtAccess", () => {
  beforeEach(() => _limparCacheJwks());

  it("aceita um JWT válido e devolve o e-mail", async () => {
    const { privada, jwk } = await gerarChaves();
    const jwt = await assinar(privada, corpoValido);
    await expect(validarJwtAccess(jwt, EQUIPE, AUD, buscarJwks(jwk))).resolves.toBe("pessoa@exemplo.org");
  });

  it("recusa audiência errada, emissor errado, expirado e assinatura trocada", async () => {
    const { privada, jwk } = await gerarChaves();
    const outra = await gerarChaves();
    const casos = [
      await assinar(privada, { ...corpoValido, aud: ["outra"] }),
      await assinar(privada, { ...corpoValido, iss: "https://intruso.cloudflareaccess.com" }),
      await assinar(privada, { ...corpoValido, exp: agora - 10 }),
      await assinar(outra.privada, corpoValido),
    ];
    for (const jwt of casos) {
      _limparCacheJwks();
      await expect(validarJwtAccess(jwt, EQUIPE, AUD, buscarJwks(jwk))).rejects.toThrow();
    }
  });
});

describe("autenticar", () => {
  const req = (headers: Record<string, string> = {}) => new Request("https://pjradar.exemplo/api/status", { headers });

  it("recusa tudo (503) quando nada está configurado", async () => {
    const r = await autenticar(req(), {} as AppEnv);
    expect(r).toMatchObject({ ok: false, status: 503 });
  });

  it("aceita o token Bearer certo e recusa o errado", async () => {
    const env = { PJRADAR_API_TOKEN: "segredo-longo" } as AppEnv;
    expect(await autenticar(req({ Authorization: "Bearer segredo-longo" }), env)).toMatchObject({ ok: true });
    expect(await autenticar(req({ Authorization: "Bearer errado" }), env)).toMatchObject({ ok: false, status: 401 });
    expect(await autenticar(req(), env)).toMatchObject({ ok: false, status: 401 });
  });

  it("aceita sessão do Access válida", async () => {
    _limparCacheJwks();
    const { privada, jwk } = await gerarChaves();
    const jwt = await assinar(privada, corpoValido);
    const env = { ACCESS_TEAM_DOMAIN: EQUIPE, ACCESS_AUD: AUD } as AppEnv;
    const r = await autenticar(req({ "Cf-Access-Jwt-Assertion": jwt }), env, buscarJwks(jwk));
    expect(r).toEqual({ ok: true, identidade: { tipo: "access", email: "pessoa@exemplo.org" } });
  });

  it("libera em desenvolvimento só com PERMITIR_SEM_AUTH=true", async () => {
    expect(await autenticar(req(), { PERMITIR_SEM_AUTH: "true" } as AppEnv)).toMatchObject({ ok: true });
    expect(await autenticar(req(), { PERMITIR_SEM_AUTH: "1" } as AppEnv)).toMatchObject({ ok: false });
  });

  it("compara tokens sem atalho por tamanho", () => {
    expect(iguaisEmTempoConstante("abc", "abc")).toBe(true);
    expect(iguaisEmTempoConstante("abc", "abd")).toBe(false);
    expect(iguaisEmTempoConstante("abc", "abcd")).toBe(false);
  });
});
