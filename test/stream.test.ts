import { describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../src/env";
import { _limparCacheModelosGemini, provedorGemini } from "../src/llm/gemini";
import { gerarStreamComFallback, provedorDeepSeek, provedorQwen } from "../src/llm/provedores";
import { lerEventosSse } from "../src/llm/sse";
import { provedorWorkersAi } from "../src/llm/workers-ai";

function streamDePartes(partes: Array<string | Uint8Array>): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const p of partes) {
        controller.enqueue(typeof p === "string" ? enc.encode(p) : p);
      }
      controller.close();
    },
  });
}

function buscarStreams(
  respostas: Array<{ status: number; body?: ReadableStream<Uint8Array>; json?: unknown }>
) {
  const chamadas: Array<{ url: string; init: RequestInit }> = [];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    chamadas.push({ url: String(url), init: init ?? {} });
    const r = respostas.shift() ?? { status: 500, json: { error: { message: "sem resposta" } } };
    if (r.body) {
      return new Response(r.body, { status: r.status, headers: { "Content-Type": "text/event-stream" } });
    }
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status });
  });
  return { buscar: fn as unknown as typeof fetch, chamadas };
}

const pedido = { system: "sistema", mensagens: [{ role: "user" as const, content: "oi" }] };

describe("lerEventosSse", () => {
  it("monta eventos divididos entre chunks e UTF-8 multi-byte e para em [DONE]", async () => {
    const utf8 = new TextEncoder().encode("ação");
    const stream = streamDePartes([
      ": ping\n\ndata: {\"a\":1}\n\n",
      "data: linha1\n",
      "data: linha2\n\n",
      new TextEncoder().encode("data: "),
      utf8.slice(0, 2),
      utf8.slice(2),
      new TextEncoder().encode("\n\ndata: [DONE]\n\n"),
    ]);

    const eventos: string[] = [];
    for await (const ev of lerEventosSse(stream)) eventos.push(ev);
    expect(eventos).toEqual(['{"a":1}', "linha1\nlinha2", "ação"]);
  });
});

describe("streaming por provedor", () => {
  it("Gemini: emite deltas, ignora thought, lê uso e faz reserva em 404 pré-stream", async () => {
    _limparCacheModelosGemini();
    const sse = streamDePartes([
      'data: {"candidates":[{"content":{"parts":[{"text":"pensando","thought":true}]}}]}\n\n',
      'data: {"candidates":[{"content":{"parts":[{"text":"Olá "}]}}]}\n\n',
      'data: {"candidates":[{"content":{"parts":[{"text":"mundo!"}]}}],"usageMetadata":{"promptTokenCount":12,"candidatesTokenCount":4}}\n\n',
    ]);
    const { buscar, chamadas } = buscarStreams([
      { status: 404, json: { error: { message: "models/gemini-x is not found" } } },
      {
        status: 200,
        json: { models: [{ name: "models/gemini-9-flash", supportedGenerationMethods: ["generateContent"] }] },
      },
      { status: 200, body: sse },
    ]);

    const deltas: string[] = [];
    const r = await provedorGemini.gerarStream!(
      { ...pedido, modelo: "gemini-x" },
      { env: { GEMINI_API_KEY: "k" } as AppEnv, buscar, timeoutMs: 2000 },
      (t) => deltas.push(t)
    );

    expect(deltas).toEqual(["Olá ", "mundo!"]);
    expect(r).toMatchObject({ texto: "Olá mundo!", provedor: "gemini", modelo: "gemini-9-flash", uso: { entrada: 12, saida: 4 } });
    expect(chamadas[2]!.url).toContain(":streamGenerateContent?alt=sse");
  });

  it("DeepSeek e Qwen: enviam stream=true, ignoram reasoning_content e leem delta.content", async () => {
    const sseDeep = streamDePartes([
      'data: {"model":"deepseek-flash","choices":[{"delta":{"reasoning_content":"segredo"}}]}\n\n',
      'data: {"model":"deepseek-flash","choices":[{"delta":{"content":"Proposta "}}]}\n\n',
      'data: {"model":"deepseek-flash","choices":[{"delta":{"content":"técnica"}}],"usage":{"prompt_tokens":20,"completion_tokens":8}}\n\n',
      "data: [DONE]\n\n",
    ]);
    const a = buscarStreams([{ status: 200, body: sseDeep }]);
    const deltasDeep: string[] = [];
    const rDeep = await provedorDeepSeek.gerarStream!(
      pedido,
      { env: { DEEPSEEK_API_KEY: "sk-1" } as AppEnv, buscar: a.buscar, timeoutMs: 2000 },
      (t) => deltasDeep.push(t)
    );
    expect(JSON.parse(String(a.chamadas[0]!.init.body)).stream).toBe(true);
    expect(deltasDeep).toEqual(["Proposta ", "técnica"]);
    expect(rDeep).toMatchObject({ texto: "Proposta técnica", provedor: "deepseek", uso: { entrada: 20, saida: 8 } });

    const sseQwen = streamDePartes([
      'data: {"model":"qwen3.7-plus","choices":[{"delta":{"content":"Ok Qwen"}}]}\n\n',
      "data: [DONE]\n\n",
    ]);
    const b = buscarStreams([{ status: 200, body: sseQwen }]);
    const deltasQwen: string[] = [];
    const rQwen = await provedorQwen.gerarStream!(
      pedido,
      { env: { DASHSCOPE_API_KEY: "k2" } as AppEnv, buscar: b.buscar, timeoutMs: 2000 },
      (t) => deltasQwen.push(t)
    );
    expect(JSON.parse(String(b.chamadas[0]!.init.body)).stream).toBe(true);
    expect(deltasQwen).toEqual(["Ok Qwen"]);
    expect(rQwen.texto).toBe("Ok Qwen");
  });

  it("Workers AI: lê stream SSE e também aceita retorno em objeto JSON", async () => {
    const aiStream = {
      run: vi.fn(async () =>
        streamDePartes(['data: {"response":"Oi "}\n\n', 'data: {"response":"CF"}\n\n', "data: [DONE]\n\n"])
      ),
    } as unknown as Ai;
    const d1: string[] = [];
    const r1 = await provedorWorkersAi.gerarStream!(
      pedido,
      { env: { AI: aiStream } as AppEnv, buscar: fetch, timeoutMs: 2000 },
      (t) => d1.push(t)
    );
    expect(d1).toEqual(["Oi ", "CF"]);
    expect(r1.texto).toBe("Oi CF");

    const aiObj = { run: vi.fn(async () => ({ response: "objeto único" })) } as unknown as Ai;
    const d2: string[] = [];
    const r2 = await provedorWorkersAi.gerarStream!(
      pedido,
      { env: { AI: aiObj } as AppEnv, buscar: fetch, timeoutMs: 2000 },
      (t) => d2.push(t)
    );
    expect(d2).toEqual(["objeto único"]);
    expect(r2.texto).toBe("objeto único");
  });
});

describe("gerarStreamComFallback", () => {
  it("cai para o próximo provedor quando falha antes de emitir qualquer trecho", async () => {
    const sseQwen = streamDePartes(['data: {"choices":[{"delta":{"content":"Recuperado"}}]}\n\n']);
    const { buscar } = buscarStreams([
      { status: 503, json: { error: { message: "busy" } } },
      { status: 200, body: sseQwen },
    ]);
    const env = { DEEPSEEK_API_KEY: "k1", DASHSCOPE_API_KEY: "k2", LLM_ORDEM: "deepseek,qwen" } as AppEnv;
    const deltas: string[] = [];
    const r = await gerarStreamComFallback(env, pedido, {}, { buscar, aoTrecho: (t) => deltas.push(t) });
    expect(r.provedor).toBe("qwen");
    expect(deltas).toEqual(["Recuperado"]);
    expect(r.tentativas.map((t) => [t.provedor, t.ok])).toEqual([
      ["deepseek", false],
      ["qwen", true],
    ]);
  });

  it("NÃO troca de provedor se falhar depois de já ter emitido texto parcial", async () => {
    const streamQueQuebra = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Metade"}}]}\n\n'));
        controller.enqueue(new TextEncoder().encode('data: {"error":{"message":"corte no meio"}}\n\n'));
        controller.close();
      },
    });
    const { buscar, chamadas } = buscarStreams([
      { status: 200, body: streamQueQuebra },
      { status: 200, body: streamDePartes(['data: {"choices":[{"delta":{"content":"Outro"}}]}\n\n']) },
    ]);
    const env = { DEEPSEEK_API_KEY: "k1", DASHSCOPE_API_KEY: "k2", LLM_ORDEM: "deepseek,qwen" } as AppEnv;
    const deltas: string[] = [];

    await expect(
      gerarStreamComFallback(env, pedido, {}, { buscar, aoTrecho: (t) => deltas.push(t) })
    ).rejects.toMatchObject({ status: 502 });
    expect(deltas).toEqual(["Metade"]);
    expect(chamadas).toHaveLength(1);
  });

  it("chave informada pela pessoa e recusada (401): falha sem fallback", async () => {
    const { buscar, chamadas } = buscarStreams([{ status: 401, json: { error: { message: "invalid" } } }]);
    const env = { DEEPSEEK_API_KEY: "do-servidor", DASHSCOPE_API_KEY: "k2" } as AppEnv;
    await expect(
      gerarStreamComFallback(
        env,
        pedido,
        { provedor: "deepseek", chave: "da-pessoa" },
        { buscar, aoTrecho: () => {} }
      )
    ).rejects.toMatchObject({ status: 401 });
    expect(chamadas).toHaveLength(1);
  });
});
