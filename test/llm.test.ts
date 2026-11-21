import { describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../src/env";
import { _limparCacheModelosGemini, montarCorpoGemini, normalizarModeloGemini, ordenarModelosGemini, provedorGemini } from "../src/llm/gemini";
import { montarCadeia, gerarComFallback, provedorDeepSeek, provedorQwen } from "../src/llm/provedores";
import { semSegredos } from "../src/llm/tipos";
import { extrairTextoWorkersAi } from "../src/llm/workers-ai";
import { numeroLimitado } from "../src/util";

type Chamada = { url: string; init: RequestInit };

function buscarFalso(respostas: Array<{ status: number; corpo: unknown }>) {
  const chamadas: Chamada[] = [];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    chamadas.push({ url: String(url), init: init ?? {} });
    const r = respostas.shift() ?? { status: 500, corpo: { error: { message: "sem resposta" } } };
    return new Response(JSON.stringify(r.corpo), { status: r.status });
  });
  return { buscar: fn as unknown as typeof fetch, chamadas };
}

const okOpenAi = (texto: string, model = "m") => ({
  status: 200,
  corpo: { model, choices: [{ message: { content: texto } }], usage: { prompt_tokens: 10, completion_tokens: 5 } },
});

const pedido = { system: "sistema", mensagens: [{ role: "user" as const, content: "oi" }] };

function aiFalso(texto = "resposta do workers ai") {
  return { run: vi.fn(async () => ({ response: texto })) } as unknown as Ai;
}

describe("DeepSeek e Qwen (formato OpenAI)", () => {
  it("DeepSeek: endpoint, Bearer, modelo padrão e raciocínio desligado", async () => {
    const { buscar, chamadas } = buscarFalso([okOpenAi("olá", "deepseek-flash")]);
    const env = { DEEPSEEK_API_KEY: "sk-teste" } as AppEnv;
    const r = await provedorDeepSeek.gerar(pedido, { env, buscar, timeoutMs: 1000 });
    expect(r).toMatchObject({ texto: "olá", provedor: "deepseek", modelo: "deepseek-flash", uso: { entrada: 10, saida: 5 } });
    expect(chamadas[0]!.url).toBe("https://api.deepseek.com/chat/completions");
    expect((chamadas[0]!.init.headers as Record<string, string>).Authorization).toBe("Bearer sk-teste");
    const corpo = JSON.parse(String(chamadas[0]!.init.body));
    expect(corpo.model).toBe("deepseek-flash");
    expect(corpo.thinking).toEqual({ type: "disabled" });
    expect(corpo.messages[0]).toEqual({ role: "system", content: "sistema" });
  });

  it("DeepSeek com raciocínio: liga thinking e não manda temperature", async () => {
    const { buscar, chamadas } = buscarFalso([okOpenAi("ok")]);
    await provedorDeepSeek.gerar({ ...pedido, raciocinio: true }, { env: { DEEPSEEK_API_KEY: "k" } as AppEnv, buscar, timeoutMs: 1000 });
    const corpo = JSON.parse(String(chamadas[0]!.init.body));
    expect(corpo.thinking).toEqual({ type: "enabled" });
    expect(corpo).not.toHaveProperty("temperature");
  });

  it("Qwen: usa DASHSCOPE_BASE_URL e enable_thinking=false", async () => {
    const { buscar, chamadas } = buscarFalso([okOpenAi("ok", "qwen3.7-plus")]);
    const env = { DASHSCOPE_API_KEY: "k", DASHSCOPE_BASE_URL: "https://ws1.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1/" } as AppEnv;
    await provedorQwen.gerar(pedido, { env, buscar, timeoutMs: 1000 });
    expect(chamadas[0]!.url).toBe("https://ws1.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1/chat/completions");
    expect(JSON.parse(String(chamadas[0]!.init.body)).enable_thinking).toBe(false);
  });

  it("passa pelo AI Gateway quando AI_GATEWAY_ID e CF_ACCOUNT_ID existem", async () => {
    const { buscar, chamadas } = buscarFalso([okOpenAi("ok")]);
    const env = { DEEPSEEK_API_KEY: "k", AI_GATEWAY_ID: "gw", CF_ACCOUNT_ID: "acc", CF_AIG_TOKEN: "t" } as AppEnv;
    await provedorDeepSeek.gerar(pedido, { env, buscar, timeoutMs: 1000 });
    expect(chamadas[0]!.url).toBe("https://gateway.ai.cloudflare.com/v1/acc/gw/deepseek/chat/completions");
    expect((chamadas[0]!.init.headers as Record<string, string>)["cf-aig-authorization"]).toBe("Bearer t");
  });

  it("marca 401 como erro de credencial e 503 como transitório", async () => {
    const env = { DEEPSEEK_API_KEY: "k" } as AppEnv;
    const a = buscarFalso([{ status: 401, corpo: { error: { message: "Authentication Fails" } } }]);
    await expect(provedorDeepSeek.gerar(pedido, { env, buscar: a.buscar, timeoutMs: 1000 })).rejects.toMatchObject({ credencial: true });
    const b = buscarFalso([{ status: 503, corpo: { error: { message: "busy" } } }]);
    await expect(provedorDeepSeek.gerar(pedido, { env, buscar: b.buscar, timeoutMs: 1000 })).rejects.toMatchObject({ transitorio: true });
  });
});

describe("Gemini", () => {
  it("manda a chave no cabeçalho, não na URL, e converte assistant em model", async () => {
    const { buscar, chamadas } = buscarFalso([
      { status: 200, corpo: { candidates: [{ content: { parts: [{ text: "pensando", thought: true }, { text: "resposta" }] } }] } },
    ]);
    const r = await provedorGemini.gerar(
      { system: "s", mensagens: [{ role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "user", content: "c" }] },
      { env: { GEMINI_API_KEY: "AIzaTESTE" } as AppEnv, buscar, timeoutMs: 1000 }
    );
    expect(r.texto).toBe("resposta");
    expect(chamadas[0]!.url).not.toContain("key=");
    expect((chamadas[0]!.init.headers as Record<string, string>)["x-goog-api-key"]).toBe("AIzaTESTE");
    expect(JSON.parse(String(chamadas[0]!.init.body)).contents.map((c: { role: string }) => c.role)).toEqual(["user", "model", "user"]);
  });

  it("modelo indisponível: tenta uma vez o melhor flash que a conta enxerga (ListModels)", async () => {
    _limparCacheModelosGemini();
    const { buscar, chamadas } = buscarFalso([
      { status: 404, corpo: { error: { message: "models/gemini-x is not found" } } },
      {
        status: 200,
        corpo: {
          models: [
            { name: "models/gemini-9-pro", supportedGenerationMethods: ["generateContent"] },
            { name: "models/gemini-9-flash", supportedGenerationMethods: ["generateContent"] },
            { name: "models/gemini-9-flash-tts", supportedGenerationMethods: ["generateContent"] },
            { name: "models/text-embedding-9", supportedGenerationMethods: ["embedContent"] },
          ],
        },
      },
      { status: 200, corpo: { candidates: [{ content: { parts: [{ text: "ok" }] } }] } },
    ]);
    const r = await provedorGemini.gerar({ ...pedido, modelo: "gemini-x" }, { env: { GEMINI_API_KEY: "k" } as AppEnv, buscar, timeoutMs: 1000 });
    expect(r.modelo).toBe("gemini-9-flash");
    expect(chamadas[1]!.url).toContain("/models?pageSize=");
    expect(chamadas).toHaveLength(3);
  });

  it("ordena flash antes de pro, alias -latest primeiro e prévias por último", () => {
    expect(
      ordenarModelosGemini(["gemini-9-pro", "gemini-omni-flash-preview", "gemini-9-flash-lite", "gemini-9-flash", "gemini-flash-latest"])
    ).toEqual(["gemini-flash-latest", "gemini-9-flash", "gemini-9-flash-lite", "gemini-9-pro", "gemini-omni-flash-preview"]);
  });

  it("pede pensamento baixo nos Gemini 3/4 (alto com raciocínio) e nada no 2.5", () => {
    const cfg = (modelo: string, raciocinio = false) =>
      (montarCorpoGemini({ ...pedido, raciocinio }, modelo).generationConfig as Record<string, unknown>).thinkingConfig;
    expect(cfg("gemini-3.8-flash")).toEqual({ thinkingLevel: "low" });
    expect(cfg("gemini-3.8-flash", true)).toEqual({ thinkingLevel: "high" });
    expect(cfg("gemini-flash-latest")).toEqual({ thinkingLevel: "low" });
    expect(cfg("gemini-2.5-pro")).toBeUndefined();
  });

  it("se a API recusar thinkingLevel (400), repete sem o campo", async () => {
    const { buscar, chamadas } = buscarFalso([
      { status: 400, corpo: { error: { message: "Thinking level is not supported for this model." } } },
      { status: 200, corpo: { candidates: [{ content: { parts: [{ text: "ok" }] } }] } },
    ]);
    const r = await provedorGemini.gerar({ ...pedido, modelo: "gemini-3.8-flash" }, { env: { GEMINI_API_KEY: "k" } as AppEnv, buscar, timeoutMs: 1000 });
    expect(r.texto).toBe("ok");
    expect(JSON.parse(String(chamadas[1]!.init.body)).generationConfig.thinkingConfig).toBeUndefined();
  });

  it("normaliza modelos antigos e o corpo leva systemInstruction", () => {
    expect(normalizarModeloGemini("models/gemini-2.5-flash")).toBe("gemini-3.8-flash");
    expect(montarCorpoGemini(pedido).systemInstruction).toEqual({ parts: [{ text: "sistema" }] });
  });
});

describe("roteamento com fallback", () => {
  it("monta a cadeia: escolhido, depois LLM_ORDEM só com quem tem chave, Workers AI por último", () => {
    const env = { DEEPSEEK_API_KEY: "k", AI: aiFalso(), LLM_ORDEM: "gemini,deepseek,qwen" } as unknown as AppEnv;
    expect(montarCadeia(env, { provedor: "qwen", chave: "da-pessoa" }).map((c) => c.provedor.id)).toEqual([
      "qwen",
      "deepseek",
      "workers-ai",
    ]);
  });

  it("cai para o próximo provedor quando o primeiro falha e registra as tentativas", async () => {
    const { buscar } = buscarFalso([
      { status: 503, corpo: { error: { message: "busy" } } },
      okOpenAi("resposta qwen", "qwen3.7-plus"),
    ]);
    const env = { DEEPSEEK_API_KEY: "k1", DASHSCOPE_API_KEY: "k2", AI: aiFalso(), LLM_ORDEM: "deepseek,qwen" } as unknown as AppEnv;
    const r = await gerarComFallback(env, pedido, {}, { buscar, timeoutMs: 1000 });
    expect(r.provedor).toBe("qwen");
    expect(r.tentativas.map((t) => [t.provedor, t.ok])).toEqual([
      ["deepseek", false],
      ["qwen", true],
    ]);
  });

  it("sem nenhuma chave usa o Workers AI", async () => {
    const env = { AI: aiFalso("da conta") } as unknown as AppEnv;
    const r = await gerarComFallback(env, pedido, {}, { buscar: buscarFalso([]).buscar });
    expect(r).toMatchObject({ provedor: "workers-ai", texto: "da conta" });
  });

  it("chave digitada pela pessoa e recusada: avisa em vez de usar a do servidor", async () => {
    const { buscar } = buscarFalso([{ status: 401, corpo: { error: { message: "invalid key" } } }]);
    const env = { DEEPSEEK_API_KEY: "do-servidor", AI: aiFalso() } as unknown as AppEnv;
    await expect(gerarComFallback(env, pedido, { provedor: "deepseek", chave: "da-pessoa" }, { buscar })).rejects.toMatchObject({
      status: 401,
    });
  });
});

describe("utilitários", () => {
  it("numeroLimitado usa o padrão quando o parâmetro falta (Number(null) é 0)", () => {
    expect(numeroLimitado(null, 50, 1, 200)).toBe(50);
    expect(numeroLimitado("", 50, 1, 200)).toBe(50);
    expect(numeroLimitado("999", 50, 1, 200)).toBe(200);
    expect(numeroLimitado("abc", 50, 1, 200)).toBe(50);
  });

  it("semSegredos apaga chaves e tokens", () => {
    const t = semSegredos("erro key=AIzaSyABCDEFGHIJKLMNOP Bearer sk-1234567890abcdef");
    expect(t).not.toMatch(/AIzaSy|sk-1234/);
  });

  it("extrai texto do Workers AI nos dois formatos", () => {
    expect(extrairTextoWorkersAi({ response: " a " })).toBe("a");
    expect(extrairTextoWorkersAi({ choices: [{ message: { content: "b" } }] })).toBe("b");
    expect(extrairTextoWorkersAi(null)).toBe("");
  });
});
