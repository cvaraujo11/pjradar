/** Cliente HTTP e streaming SSE do PJRadar (preserva chaves do localStorage). */

const PREF_KEY = "pjradar_prefs_v2";
const TOKEN_KEY = "pjradar_api_token";
const chavePorProvedor = (p) => `pjradar_key_${p}`;

export function lerLocal(k, padrao = "") {
  try {
    return localStorage.getItem(k) ?? padrao;
  } catch {
    return padrao;
  }
}

export function gravarLocal(k, v) {
  try {
    if (v) localStorage.setItem(k, v);
    else localStorage.removeItem(k);
  } catch {
    /* modo privado */
  }
}

// Migra a chave Gemini da versão anterior.
const antigaGemini = lerLocal("pjradar_gemini_api_key");
if (antigaGemini && !lerLocal(chavePorProvedor("gemini"))) {
  gravarLocal(chavePorProvedor("gemini"), antigaGemini);
}

export function carregarPrefs() {
  try {
    return JSON.parse(lerLocal(PREF_KEY, "{}"));
  } catch {
    return {};
  }
}

export function salvarPrefs(prefs) {
  gravarLocal(PREF_KEY, JSON.stringify(prefs));
}

export const lerToken = () => lerLocal(TOKEN_KEY);
export const gravarToken = (t) => gravarLocal(TOKEN_KEY, t);
export const lerChaveProvedor = (id) => lerLocal(chavePorProvedor(id));
export const gravarChaveProvedor = (id, k) => gravarLocal(chavePorProvedor(id), k);

function cabecalhos(extra = {}) {
  const h = { ...extra };
  const t = lerToken();
  if (t) h.Authorization = `Bearer ${t}`;
  return h;
}

function erroHttp(status, data) {
  if (status === 401 || status === 503) {
    const e = new Error((data.error || `HTTP ${status}`) + ' Configure em "Configurações" ou entre pelo Cloudflare Access.');
    e.status = status;
    e.data = data;
    return e;
  }
  const e = new Error(data.error || `HTTP ${status}`);
  e.status = status;
  e.data = data;
  return e;
}

export async function api(path, opts = {}) {
  const r = await fetch(path, { ...opts, headers: cabecalhos(opts.headers || {}) });
  let data = {};
  try {
    data = await r.json();
  } catch {
    /* sem corpo */
  }
  if (!r.ok) throw erroHttp(r.status, data);
  return data;
}

export const apiGet = (p) => api(p);
export const apiPost = (p, body, headers = {}) =>
  api(p, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
export const apiPut = (p, body) =>
  api(p, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
export const apiPatch = (p, body) =>
  api(p, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
export const apiDelete = (p) => api(p, { method: "DELETE" });

export async function streamChat(payload, { apiKey, signal, onStatus, onDelta, onDone, onError } = {}) {
  const headers = cabecalhos({
    "Content-Type": "application/json",
    ...(apiKey ? { "x-llm-api-key": apiKey } : {}),
  });

  const resp = await fetch("/api/chat/stream", {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal,
  });

  // Fallback transparente se o Worker ainda não expõe /api/chat/stream.
  if (resp.status === 404) {
    const data = await apiPost("/api/chat", payload, apiKey ? { "x-llm-api-key": apiKey } : {});
    onDone?.(data);
    return;
  }

  if (!resp.ok) {
    let data = {};
    try {
      data = await resp.json();
    } catch {
      /* sem corpo */
    }
    throw erroHttp(resp.status, data);
  }

  if (!resp.body) {
    throw new Error("O servidor não abriu o canal de streaming.");
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let recebeuDone = false;
  let recebeuErro = false;

  const processarBloco = (bloco) => {
    const linhas = bloco.split(/\r?\n/);
    let evento = "message";
    const dados = [];
    for (const l of linhas) {
      if (!l || l.startsWith(":")) continue;
      if (l.startsWith("event:")) evento = l.slice(6).trim();
      else if (l.startsWith("data:")) {
        const v = l.slice(5);
        dados.push(v.startsWith(" ") ? v.slice(1) : v);
      }
    }
    if (!dados.length) return;
    let parsed;
    try {
      parsed = JSON.parse(dados.join("\n"));
    } catch {
      return;
    }
    if (evento === "status") onStatus?.(parsed);
    else if (evento === "delta") onDelta?.(parsed.texto || "");
    else if (evento === "done") {
      recebeuDone = true;
      onDone?.(parsed);
    } else if (evento === "error") {
      recebeuErro = true;
      onError?.(parsed);
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocos = buffer.split(/\r?\n\r?\n/);
      buffer = blocos.pop() ?? "";
      for (const b of blocos) processarBloco(b);
    }
    buffer += decoder.decode();
    if (buffer.trim()) processarBloco(buffer);
    if (!recebeuDone && !recebeuErro && !signal?.aborted) {
      onError?.({ error: "Conexão encerrada antes de concluir a resposta." });
    }
  } finally {
    reader.releaseLock();
  }
}
