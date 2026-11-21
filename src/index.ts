/**
 * PJRadar — Cloudflare Worker API + Scheduled Weekly Radar
 * Stack: Workers + Static Assets + D1 (SQLite FTS5) + R2 + Workers AI + Gemini (Google AI Studio)
 */

type RuntimeEnv = Env & {
  GEMINI_API_KEY?: string;
};

interface EditalRow {
  id: number;
  entity: string;
  year: string;
  axis: string;
  modality: string;
  status_window: string;
  score: number;
  title: string;
  filename: string;
  source_url: string;
  r2_key: string;
  max_value_brl: number;
  max_value_str: string;
  deadline_hint: string;
  objeto: string;
  habilitacao: string;
  criterios: string;
  tables_json: string;
  full_text: string;
  updated_at: string;
}

interface RadarCandidate {
  entity: string;
  title: string;
  url: string;
  date: string;
  axis: string;
  modality: string;
  snippet: string;
}

const PROFILE_CONTEXT = `
PERFIL TÉCNICO DO PROPONENTE (Cláudio Vinícius Araújo de Souza / PJ Tecnologia & Socioambiental):
- Formação: Tecnólogo em Análise e Desenvolvimento de Sistemas (Centro Universitário UniFatecie, conclusão 08/2026, 2.040h).
- Base territorial: Paulo Afonso, Bahia (eixo Semiárido / Submédio São Francisco / Raso da Catarina).
- Portfólio de Software & Engenharia de Dados:
  1. Plataforma Mosaico (2025–atual): sistema web full-stack para gestão municipal do Atendimento Educacional Especializado (AEE), com painéis gerenciais, APIs, PostgreSQL, testes unitários/integração e documentação técnica.
  2. APDA Framework (github.com/tmdharmatech/apda-framework): framework open-source para pipelines de ETL (extração, limpeza, transformação e carga), validação de esquemas, anonimização LGPD e padronização interoperável de datasets.
  3. Plataforma Terra Solta (terrasolta.eco.br): plataforma modular em Next.js/React/TypeScript/PostgreSQL para associações e comunidades tradicionais de Fundo e Fecho de Pasto no Raso da Catarina (integração com APIs cadastrais de CNPJ, deduplicação ETL do Mapa das OSCs/IPEA e acompanhamento de regularização junto à SEPROMI/ICMBio).
- Experiência Socioambiental e Pesquisa de Campo:
  - Bolsista PIBIC/ICMBio (2022–2023, 1.040h) na Estação Ecológica Raso da Catarina (bioma Caatinga): "Levantamento socioambiental da criação extensiva de gado caprino e bovino no Raso da Catarina" com comunidades tradicionais de Fundo de Pasto, relatoria técnica de oficinas participativas (Povoados Juá e Várzea, NGI ICMBio Paulo Afonso) e publicação nos anais do XI SAPIS/VI ELAPIS e XIV Seminário ICMBio.
  - Extensão PROEX/UFAL (2018–2019, 600h, Campus do Sertão / OBELUTTE).
- Formação Complementar: Sistema e-SUS APS Trilha TDIC (UFMG/MS, 80h — interoperabilidade RNDS/CADSUS, API LEDI, XML, relatórios, SSL/TLS, otimização PostgreSQL); Introdução à Ciência da Computação (Inatel, 40h); 9º Curso Internacional de Convivência com o Semiárido (INCT Odisseia/Uniabs, 56h); Gestão de Riscos em Saúde Pública (FIOCRUZ, 70h).
- Idiomas: Português (nativo), Inglês (leitura, escrita, compreensão e fala), Espanhol (avançado).
`.trim();

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function sanitizeFtsQuery(raw: string): string {
  const tokens = raw
    .trim()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2)
    .slice(0, 8);
  if (tokens.length === 0) return "";
  return tokens.map((t) => `"${t}"*`).join(" AND ");
}

function buildSimilarKeywords(edital: EditalRow): string {
  const raw = `${edital.title} ${edital.objeto}`.toLowerCase();
  const stop = new Set([
    "para", "com", "dos", "das", "que", "uma", "por", "sobre", "projeto",
    "edital", "termo", "referencia", "contratacao", "servico", "servicos",
    "tecnico", "tecnica", "especializada", "especializado", "ambito",
    "brasil", "nacional", "processo", "seletivo", "chamada", "publica",
  ]);
  const words = Array.from(
    new Set(
      raw
        .replace(/[^\p{L}\p{N}\s]/gu, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 4 && !stop.has(w))
    )
  ).slice(0, 7);
  if (words.length === 0) return "";
  return words.map((w) => `"${w}"`).join(" OR ");
}

async function findSimilarEditais(db: D1Database, target: EditalRow, limit = 5): Promise<EditalRow[]> {
  const ftsQuery = buildSimilarKeywords(target);
  if (ftsQuery) {
    try {
      const stmt = db.prepare(
        `SELECT e.id, e.entity, e.year, e.axis, e.modality, e.status_window, e.score,
                e.title, e.filename, e.source_url, e.r2_key, e.max_value_brl,
                e.max_value_str, e.deadline_hint, e.objeto, e.habilitacao, e.criterios,
                e.tables_json, '' AS full_text, e.updated_at
         FROM editais_fts f
         JOIN editais e ON e.id = f.edital_id
         WHERE editais_fts MATCH ? AND e.id != ?
         ORDER BY (e.axis = ?) DESC, (e.modality = ?) DESC, bm25(editais_fts)
         LIMIT ?`
      );
      const res = await stmt.bind(ftsQuery, target.id, target.axis, target.modality, limit).all<EditalRow>();
      if (res.results && res.results.length > 0) {
        return res.results;
      }
    } catch (err) {
      console.error(JSON.stringify({ message: "similar fts fallback", error: String(err) }));
    }
  }

  const fallback = await db
    .prepare(
      `SELECT id, entity, year, axis, modality, status_window, score,
              title, filename, source_url, r2_key, max_value_brl,
              max_value_str, deadline_hint, objeto, habilitacao, criterios,
              tables_json, '' AS full_text, updated_at
       FROM editais
       WHERE id != ?
       ORDER BY (axis = ?) DESC, (modality = ?) DESC, score DESC
       LIMIT ?`
    )
    .bind(target.id, target.axis, target.modality, limit)
    .all<EditalRow>();
  return fallback.results ?? [];
}

const LEGACY_GEMINI_MODEL_MAP: Record<string, string> = {
  "gemini-2.5-flash": "gemini-3.8-flash",
  "gemini-2.0-flash": "gemini-3.8-flash",
  "gemini-1.5-flash": "gemini-3.8-flash",
};

function normalizeGeminiModel(model: string): string {
  const clean = model.replace(/^models\//, "").trim();
  return LEGACY_GEMINI_MODEL_MAP[clean] || clean || "gemini-3.8-flash";
}

async function invokeGeminiOnce(
  apiKey: string,
  cleanModel: string,
  systemPrompt: string,
  userPrompt: string
): Promise<{ ok: boolean; status: number; text?: string; errorMsg?: string }> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  try {
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts: [{ text: userPrompt }] }],
        generationConfig: {
          temperature: 0.35,
          maxOutputTokens: 4096,
        },
      }),
    });

    const payload = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      error?: { message?: string; status?: string };
    };

    if (!resp.ok || payload.error) {
      return {
        ok: false,
        status: resp.status,
        errorMsg: payload.error?.message || `HTTP ${resp.status}`,
      };
    }

    const parts = payload.candidates?.[0]?.content?.parts || [];
    const text = parts.map((p) => p.text || "").join("\n").trim();
    if (!text) {
      return { ok: false, status: resp.status, errorMsg: "Gemini API retornou resposta vazia." };
    }
    return { ok: true, status: resp.status, text };
  } catch (err) {
    return {
      ok: false,
      status: 504,
      errorMsg: err instanceof Error ? err.message : String(err),
    };
  }
}

const PREFERRED_MODEL_ORDER = [
  "gemini-3.8-flash",
  "gemini-3.8-flash-lite",
  "gemini-3.8-pro",
  "gemini-2.5-pro",
];

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientOrModelError(status: number, errorMsg: string): boolean {
  return (
    status === 404 ||
    status === 429 ||
    status === 500 ||
    status === 503 ||
    /high demand|overloaded|try again later|no longer available|not found|not supported|quota|rate/i.test(errorMsg)
  );
}

async function discoverActiveGeminiModels(apiKey: string): Promise<string[]> {
  try {
    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
      { signal: AbortSignal.timeout(5000) }
    );
    if (!r.ok) return [];
    const data = (await r.json()) as {
      models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
    };
    const raw = (data.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
      .map((m) => (m.name || "").replace(/^models\//, ""))
      .filter(
        (n) =>
          Boolean(n) &&
          /gemini/i.test(n) &&
          !/tts|image|embedding|aqa|audio|robotics|computer-use|gemini-2\.5-flash$|gemini-2\.0-flash/i.test(n)
      );

    // Ordena priorizando os modelos flash rápidos para responder dentro do SLA HTTP
    const rank = (name: string): number => {
      const idx = PREFERRED_MODEL_ORDER.indexOf(name);
      if (idx !== -1) return idx;
      if (/3\.8.*flash/i.test(name)) return 10;
      if (/3\..*flash/i.test(name)) return 15;
      if (/flash/i.test(name)) return 20;
      if (/pro/i.test(name)) return 30;
      return 50;
    };
    return Array.from(new Set(raw)).sort((a, b) => rank(a) - rank(b));
  } catch {
    return [];
  }
}

async function callGemini(
  apiKey: string,
  model: string,
  systemPrompt: string,
  userPrompt: string
): Promise<{ text: string; modelUsed: string }> {
  const initialModel = normalizeGeminiModel(model);
  const tried = new Set<string>();

  const attempt = async (m: string) => {
    tried.add(m);
    return invokeGeminiOnce(apiKey, m, systemPrompt, userPrompt);
  };

  let res = await attempt(initialModel);
  if (res.ok && res.text) {
    return { text: res.text, modelUsed: `gemini:${initialModel}` };
  }

  // 1. Em pico temporário (503 / high demand / overloaded), aguarda 600ms e tenta 1 retry rápido no mesmo modelo
  if (res.status === 503 || /high demand|overloaded/i.test(res.errorMsg || "")) {
    await sleepMs(600);
    res = await invokeGeminiOnce(apiKey, initialModel, systemPrompt, userPrompt);
    if (res.ok && res.text) {
      return { text: res.text, modelUsed: `gemini:${initialModel}` };
    }
  }

  // 2. Se a API recomendou explicitamente outro modelo ("use models/X"), tenta X
  const recMatch = (res.errorMsg || "").match(/use\s+models\/([a-zA-Z0-9._-]+)/i);
  if (recMatch && recMatch[1] && !tried.has(recMatch[1])) {
    const rec = recMatch[1];
    res = await attempt(rec);
    if (res.ok && res.text) {
      return { text: res.text, modelUsed: `gemini:${rec}` };
    }
  }

  // 3. Cascata dinâmica usando modelos ativos de /v1beta/models (máximo 2 alternativas rápidas antes de cair no Workers AI)
  if (isTransientOrModelError(res.status, res.errorMsg || "")) {
    const discovered = await discoverActiveGeminiModels(apiKey);
    const alternatives = discovered.filter((m) => !tried.has(m)).slice(0, 2);
    for (const alt of alternatives) {
      res = await attempt(alt);
      if (res.ok && res.text) {
        return { text: res.text, modelUsed: `gemini:${alt}` };
      }
    }
  }

  throw new Error(`Gemini API erro (${initialModel}): ${res.errorMsg || "Falha desconhecida"}`);
}

async function callWorkersAI(
  ai: Ai,
  systemPrompt: string,
  userPrompt: string
): Promise<{ text: string; modelUsed: string }> {
  const modelId = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
  const res = (await ai.run(modelId, {
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    max_tokens: 2048,
    temperature: 0.35,
  })) as { response?: string };

  const text = (res?.response || "").trim();
  if (!text) {
    throw new Error("Workers AI retornou resposta vazia.");
  }
  return { text, modelUsed: `workers-ai:${modelId}` };
}

function classifyCandidateText(title: string, snippet: string): { axis: string; modality: string; relevant: boolean } {
  const combined = `${title} ${snippet}`.toLowerCase();
  const hasEnv = /(caatinga|semi[aá]rido|icmbio|conserva[cç]|biodiversidade|ambiental|flora|fauna|restaura|manejo|socioambiental|geoprocessamento|fundo de pasto)/.test(combined);
  const hasTech = /(dados|etl|software|sistema|web|api|postgresql|python|dashboard|painel|transforma[cç][aã]o digital|tdic|tic|intelig[eê]ncia artificial)/.test(combined);
  const isPj = /(pessoa jur[ií]dica|\bpj\b|cnpj|cota[cç][aã]o|carta[- ]?convite|sele[cç][aã]o p[uú]blica|empresa)/.test(combined);
  const isBolsa = /(bolsa|bolsista|dti)/.test(combined);

  let axis = "OUTROS";
  if (hasEnv && hasTech) axis = "HIBRIDO_TI_AMBIENTAL";
  else if (hasTech) axis = "TI_DADOS";
  else if (hasEnv) axis = "AMBIENTAL_CAATINGA";

  const modality = isPj ? "PJ" : isBolsa ? "PF_BOLSA_DTI" : "INDEFINIDO";
  return { axis, modality, relevant: hasEnv || hasTech };
}

function stripTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function fetchJsonSafe(url: string): Promise<unknown[]> {
  try {
    const r = await fetch(url, { headers: { "User-Agent": "PJRadar-Worker/1.0" } });
    if (!r.ok) return [];
    const data = await r.json();
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

async function fetchTextSafe(url: string): Promise<string> {
  try {
    const r = await fetch(url, { headers: { "User-Agent": "PJRadar-Worker/1.0" } });
    if (!r.ok) return "";
    return await r.text();
  } catch {
    return "";
  }
}

async function runWeeklyRadar(env: RuntimeEnv, ctx: ExecutionContext): Promise<{
  scannedSources: number;
  discoveredRelevant: number;
  newlyInserted: number;
  weekLabel: string;
  digestMarkdown: string;
  items: RadarCandidate[];
}> {
  const now = new Date();
  const isoDate = now.toISOString().slice(0, 10);
  const weekNum = Math.ceil(((now.getTime() - new Date(now.getUTCFullYear(), 0, 1).getTime()) / 86400000 + 1) / 7);
  const weekLabel = `${now.getUTCFullYear()}-W${String(weekNum).padStart(2, "0")} (${isoDate})`;

  const candidates: RadarCandidate[] = [];

  // Executa raspagem leve em paralelo das principais fontes com APIs/sitemaps abertos
  const tasks = [
    // 1. FUNBIO compras sitemap (itens recentes 2026)
    (async () => {
      const xml = await fetchTextSafe("https://www.funbio.org.br/compras_contratacoes-sitemap.xml");
      const matches = [...xml.matchAll(/<url>\s*<loc>([^<]+)<\/loc>\s*(?:<lastmod>([^<]+)<\/lastmod>)?/g)];
      for (const m of matches.slice(-15)) {
        const loc = m[1];
        const lm = m[2] || isoDate;
        if (!lm.startsWith("2026")) continue;
        const slug = loc.replace(/\/$/, "").split("/").pop() || loc;
        const cls = classifyCandidateText(slug.replace(/-/g, " "), "funbio compras");
        if (cls.relevant) {
          candidates.push({
            entity: "FUNBIO",
            title: slug.replace(/-/g, " "),
            url: loc,
            date: lm.slice(0, 10),
            axis: cls.axis,
            modality: "PJ",
            snippet: `Publicação FUNBIO (${lm.slice(0, 10)})`,
          });
        }
      }
    })(),

    // 2. FINATEC WP API (vagas + media pdf)
    (async () => {
      const vagas = (await fetchJsonSafe("https://www.finatec.org.br/wp-json/wp/v2/vaga?per_page=12")) as Array<{
        link?: string;
        date?: string;
        title?: { rendered?: string };
        excerpt?: { rendered?: string };
      }>;
      for (const v of vagas) {
        const t = stripTags(v.title?.rendered || "");
        const ex = stripTags(v.excerpt?.rendered || "");
        const cls = classifyCandidateText(t, ex);
        if (cls.relevant && v.link) {
          candidates.push({
            entity: "FINATEC",
            title: t,
            url: v.link,
            date: (v.date || isoDate).slice(0, 10),
            axis: cls.axis,
            modality: cls.modality,
            snippet: ex.slice(0, 260),
          });
        }
      }
    })(),

    // 3. ISPN WP API (trabalhe-conosco + media)
    (async () => {
      const media = (await fetchJsonSafe("https://ispn.org.br/wp-json/wp/v2/media?mime_type=application/pdf&per_page=15")) as Array<{
        source_url?: string;
        date?: string;
        title?: { rendered?: string };
      }>;
      for (const m of media) {
        const t = stripTags(m.title?.rendered || "");
        const u = m.source_url || "";
        const cls = classifyCandidateText(t, u);
        if (cls.relevant && u) {
          candidates.push({
            entity: "ISPN",
            title: t || u.split("/").pop() || "Edital ISPN",
            url: u,
            date: (m.date || isoDate).slice(0, 10),
            axis: cls.axis,
            modality: cls.modality === "INDEFINIDO" ? "PJ" : cls.modality,
            snippet: `PDF ISPN (${(m.date || "").slice(0, 10)})`,
          });
        }
      }
    })(),

    // 4. Associação Caatinga WP API
    (async () => {
      const media = (await fetchJsonSafe("https://www.acaatinga.org.br/wp-json/wp/v2/media?mime_type=application/pdf&per_page=15")) as Array<{
        source_url?: string;
        date?: string;
        title?: { rendered?: string };
      }>;
      for (const m of media) {
        const t = stripTags(m.title?.rendered || "");
        const u = m.source_url || "";
        const cls = classifyCandidateText(t, u);
        if (cls.relevant && u) {
          candidates.push({
            entity: "ASSOCIACAO-CAATINGA",
            title: t || u.split("/").pop() || "Documento Associação Caatinga",
            url: u,
            date: (m.date || isoDate).slice(0, 10),
            axis: cls.axis,
            modality: cls.modality,
            snippet: `PDF Associação Caatinga (${(m.date || "").slice(0, 10)})`,
          });
        }
      }
    })(),

    // 5. FEST editais HTML
    (async () => {
      const html = await fetchTextSafe("https://fest.org.br/editais/");
      const matches = [...html.matchAll(/href=["'](https?:\/\/fest\.org\.br\/wp-content\/uploads\/2026\/[^"']+\.pdf)["']/gi)];
      const seen = new Set<string>();
      for (const m of matches.slice(0, 20)) {
        const u = m[1];
        if (seen.has(u)) continue;
        seen.add(u);
        const name = u.split("/").pop() || "Edital FEST";
        const cls = classifyCandidateText(name, "fest icmbio gef");
        if (cls.relevant) {
          candidates.push({
            entity: "FEST",
            title: name,
            url: u,
            date: isoDate,
            axis: cls.axis,
            modality: cls.modality,
            snippet: "Edital/Anexo FEST 2026",
          });
        }
      }
    })(),

    // 6. FADE-UFPE WP posts
    (async () => {
      const posts = (await fetchJsonSafe("https://fade.org.br/wp-json/wp/v2/posts?per_page=15")) as Array<{
        link?: string;
        date?: string;
        title?: { rendered?: string };
        excerpt?: { rendered?: string };
      }>;
      for (const p of posts) {
        const t = stripTags(p.title?.rendered || "");
        const ex = stripTags(p.excerpt?.rendered || "");
        const cls = classifyCandidateText(t, ex);
        if (cls.relevant && p.link) {
          candidates.push({
            entity: "FADE-UFPE",
            title: t,
            url: p.link,
            date: (p.date || isoDate).slice(0, 10),
            axis: cls.axis,
            modality: cls.modality,
            snippet: ex.slice(0, 240),
          });
        }
      }
    })(),
  ];

  await Promise.allSettled(tasks);

  // Deduplica contra editais já presentes no D1
  const existingRows = await env.DB.prepare("SELECT source_url, filename FROM editais").all<{
    source_url: string;
    filename: string;
  }>();
  const existingUrls = new Set((existingRows.results || []).map((r) => r.source_url).filter(Boolean));
  const existingNames = new Set((existingRows.results || []).map((r) => r.filename.toLowerCase()));

  const newlyFound: RadarCandidate[] = [];
  for (const c of candidates) {
    const fname = c.url.split("/").pop()?.toLowerCase() || "";
    if (!existingUrls.has(c.url) && (!fname || !existingNames.has(fname))) {
      newlyFound.push(c);
      existingUrls.add(c.url);
    }
  }

  // Insere novidades no D1 + FTS5 + R2
  for (const item of newlyFound.slice(0, 30)) {
    const fname = item.url.split("/").pop() || `${item.entity}_${item.date}.pdf`;
    const r2Key = `radar/${item.entity}/${item.date}_${fname.replace(/[^a-zA-Z0-9._-]/g, "_")}.json`;
    const insertRes = await env.DB.prepare(
      `INSERT INTO editais (
        entity, year, axis, modality, status_window, score, title, filename,
        source_url, r2_key, max_value_brl, max_value_str, deadline_hint,
        objeto, habilitacao, criterios, tables_json, full_text, updated_at
      ) VALUES (?, ?, ?, ?, 'ABERTO_OU_PRAZO_NOV_DEZ_2026', 25.0, ?, ?, ?, ?, 0, '', ?, ?, '', '', '[]', ?, ?)`
    )
      .bind(
        item.entity,
        item.date.slice(0, 4),
        item.axis,
        item.modality,
        item.title,
        fname,
        item.url,
        r2Key,
        item.date,
        item.snippet,
        `${item.title}\n${item.snippet}\n${item.url}`,
        now.toISOString()
      )
      .run();

    const insertedId = insertRes.meta.last_row_id;
    if (insertedId) {
      await env.DB.prepare(
        `INSERT INTO editais_fts (edital_id, entity, year, axis, modality, title, objeto, habilitacao, full_text)
         VALUES (?, ?, ?, ?, ?, ?, ?, '', ?)`
      )
        .bind(insertedId, item.entity, item.date.slice(0, 4), item.axis, item.modality, item.title, item.snippet, item.snippet)
        .run();
    }
    ctx.waitUntil(
      env.KB_BUCKET.put(r2Key, JSON.stringify({ id: insertedId, ...item }, null, 2), {
        httpMetadata: { contentType: "application/json" },
      })
    );
  }

  // Monta boletim semanal
  const highlightList = newlyFound.length > 0 ? newlyFound.slice(0, 20) : candidates.slice(0, 12);
  let digestMarkdown = [
    `# Newsletter PJRadar — ${weekLabel}`,
    "",
    `- **Fontes varridas automaticamente:** 6 portais prioritários (FUNBIO, FINATEC, ISPN, Associação Caatinga, FEST, FADE-UFPE)`,
    `- **Editais relevantes detectados na varredura:** ${candidates.length}`,
    `- **Novos editais inéditos adicionados ao D1/R2:** ${newlyFound.length}`,
    "",
    newlyFound.length > 0 ? "## Novidades Inéditas da Semana" : "## Itens Mais Recentes Monitorados",
    "",
    ...highlightList.map(
      (i) => `- **[${i.entity} · ${i.modality} · ${i.axis}]** ${i.title} (${i.date}) — ${i.url}`
    ),
  ].join("\n");

  if (env.GEMINI_API_KEY) {
    try {
      const llm = await callGemini(
        env.GEMINI_API_KEY,
        env.GEMINI_MODEL || "gemini-3.8-flash",
        "Você gera boletins semanais objetivos de editais e termos de referência para uma consultoria de TI/Dados e Gestão Ambiental na Caatinga.",
        `Resuma os editais abaixo em tópicos claros com recomendação de prioridade (Alta/Média) para o perfil do usuário:\n\n${digestMarkdown}`
      );
      digestMarkdown = llm.text;
    } catch (err) {
      console.error(JSON.stringify({ message: "newsletter gemini summarize failed", error: String(err) }));
    }
  }

  await env.DB.prepare(
    `INSERT INTO newsletters (week_label, created_at, new_count, digest_markdown, items_json)
     VALUES (?, ?, ?, ?, ?)`
  )
    .bind(weekLabel, now.toISOString(), newlyFound.length, digestMarkdown, JSON.stringify(highlightList))
    .run();

  return {
    scannedSources: 6,
    discoveredRelevant: candidates.length,
    newlyInserted: newlyFound.length,
    weekLabel,
    digestMarkdown,
    items: highlightList,
  };
}

export default {
  async fetch(request: Request, rawEnv: Env, ctx: ExecutionContext): Promise<Response> {
    const env = rawEnv as RuntimeEnv;
    const url = new URL(request.url);
    const path = url.pathname;

    console.log(JSON.stringify({ message: "http_request", method: request.method, path }));

    try {
      if (path === "/api/health" && request.method === "GET") {
        const countRow = await env.DB.prepare("SELECT COUNT(*) AS total FROM editais").first<{ total: number }>();
        const nlRow = await env.DB.prepare(
          "SELECT week_label, created_at, new_count FROM newsletters ORDER BY id DESC LIMIT 1"
        ).first<{ week_label: string; created_at: string; new_count: number }>();
        const r2Head = await env.KB_BUCKET.head("index_knowledge_base.json");

        return jsonResponse({
          ok: true,
          service: "pjradar",
          d1_editais_count: countRow?.total ?? 0,
          r2_index_present: Boolean(r2Head),
          gemini_server_key_configured: Boolean(env.GEMINI_API_KEY),
          gemini_default_model: normalizeGeminiModel(env.GEMINI_MODEL || "gemini-3.8-flash"),
          last_newsletter: nlRow || null,
        });
      }

      if (path === "/api/editais" && request.method === "GET") {
        const q = (url.searchParams.get("q") || "").trim();
        const axis = (url.searchParams.get("axis") || "").trim();
        const modality = (url.searchParams.get("modality") || "").trim();
        const year = (url.searchParams.get("year") || "").trim();
        const entity = (url.searchParams.get("entity") || "").trim();
        const statusWindow = (url.searchParams.get("status_window") || "").trim();
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") || "60")));
        const offset = Math.max(0, Number(url.searchParams.get("offset") || "0"));

        const whereParts: string[] = [];
        const binds: Array<string | number> = [];

        if (axis) {
          whereParts.push("e.axis = ?");
          binds.push(axis);
        }
        if (modality) {
          whereParts.push("e.modality = ?");
          binds.push(modality);
        }
        if (year) {
          whereParts.push("e.year = ?");
          binds.push(year);
        }
        if (entity) {
          whereParts.push("e.entity = ?");
          binds.push(entity);
        }
        if (statusWindow) {
          whereParts.push("e.status_window = ?");
          binds.push(statusWindow);
        }

        const fts = q ? sanitizeFtsQuery(q) : "";
        let sql = "";
        let finalBinds: Array<string | number> = [];

        if (fts) {
          whereParts.unshift("editais_fts MATCH ?");
          finalBinds = [fts, ...binds, limit, offset];
          sql = `
            SELECT e.id, e.entity, e.year, e.axis, e.modality, e.status_window, e.score,
                   e.title, e.filename, e.source_url, e.r2_key, e.max_value_brl,
                   e.max_value_str, e.deadline_hint, substr(e.objeto, 1, 320) AS objeto
            FROM editais_fts f
            JOIN editais e ON e.id = f.edital_id
            WHERE ${whereParts.join(" AND ")}
            ORDER BY (e.status_window = 'ABERTO_OU_PRAZO_NOV_DEZ_2026') DESC, bm25(editais_fts), e.score DESC
            LIMIT ? OFFSET ?
          `;
        } else {
          const whereClause = whereParts.length > 0 ? `WHERE ${whereParts.join(" AND ")}` : "";
          finalBinds = [...binds, limit, offset];
          sql = `
            SELECT e.id, e.entity, e.year, e.axis, e.modality, e.status_window, e.score,
                   e.title, e.filename, e.source_url, e.r2_key, e.max_value_brl,
                   e.max_value_str, e.deadline_hint, substr(e.objeto, 1, 320) AS objeto
            FROM editais e
            ${whereClause}
            ORDER BY (e.status_window = 'ABERTO_OU_PRAZO_NOV_DEZ_2026') DESC, e.year DESC, e.score DESC
            LIMIT ? OFFSET ?
          `;
        }

        const rows = await env.DB.prepare(sql).bind(...finalBinds).all();
        return jsonResponse({
          count: rows.results?.length ?? 0,
          items: rows.results ?? [],
        });
      }

      const detailMatch = path.match(/^\/api\/editais\/(\d+)$/);
      if (detailMatch && request.method === "GET") {
        const id = Number(detailMatch[1]);
        const row = await env.DB.prepare("SELECT * FROM editais WHERE id = ?").bind(id).first<EditalRow>();
        if (!row) {
          return jsonResponse({ error: "Edital não encontrado" }, 404);
        }

        // Sincroniza este JSON no R2 em background caso ainda não exista lá
        ctx.waitUntil(
          (async () => {
            const exists = await env.KB_BUCKET.head(row.r2_key);
            if (!exists) {
              await env.KB_BUCKET.put(row.r2_key, JSON.stringify(row, null, 2), {
                httpMetadata: { contentType: "application/json" },
              });
            }
          })()
        );

        const similar = await findSimilarEditais(env.DB, row, 5);
        let parsedTables: unknown = [];
        try {
          parsedTables = JSON.parse(row.tables_json || "[]");
        } catch {
          parsedTables = [];
        }

        return jsonResponse({
          edital: {
            ...row,
            tables: parsedTables,
          },
          similar,
        });
      }

      if (path === "/api/chat" && request.method === "POST") {
        const body = (await request.json()) as {
          message?: string;
          targetEditalId?: number | null;
          similarEditalIds?: number[];
          geminiApiKey?: string;
          geminiModel?: string;
          saveAsProposal?: boolean;
          proposalTitle?: string;
        };

        const userMessage = (body.message || "").trim();
        if (!userMessage) {
          return jsonResponse({ error: "Campo 'message' é obrigatório." }, 400);
        }

        let targetEdital: EditalRow | null = null;
        if (body.targetEditalId) {
          targetEdital = await env.DB.prepare("SELECT * FROM editais WHERE id = ?")
            .bind(Number(body.targetEditalId))
            .first<EditalRow>();
        }

        const simIds = (body.similarEditalIds || [])
          .map((n) => Number(n))
          .filter((n) => Number.isFinite(n) && n !== body.targetEditalId)
          .slice(0, 5);

        const simDocs: EditalRow[] = [];
        if (simIds.length > 0) {
          const placeholders = simIds.map(() => "?").join(",");
          const simRes = await env.DB.prepare(
            `SELECT id, entity, year, axis, modality, title, max_value_str, deadline_hint, objeto, habilitacao, criterios, tables_json, substr(full_text, 1, 3500) AS full_text
             FROM editais WHERE id IN (${placeholders})`
          )
            .bind(...simIds)
            .all<EditalRow>();
          simDocs.push(...(simRes.results || []));
        } else if (targetEdital) {
          const autoSim = await findSimilarEditais(env.DB, targetEdital, 3);
          simDocs.push(...autoSim);
        }

        const contextBlocks: string[] = [PROFILE_CONTEXT];
        if (targetEdital) {
          contextBlocks.push(
            `=== EDITAL ALVO SELECIONADO (ID ${targetEdital.id}) ===\n` +
              JSON.stringify(
                {
                  entity: targetEdital.entity,
                  year: targetEdital.year,
                  axis: targetEdital.axis,
                  modality: targetEdital.modality,
                  title: targetEdital.title,
                  max_value_str: targetEdital.max_value_str,
                  deadline_hint: targetEdital.deadline_hint,
                  source_url: targetEdital.source_url,
                  objeto: targetEdital.objeto,
                  habilitacao: targetEdital.habilitacao,
                  criterios: targetEdital.criterios,
                  tables_json: targetEdital.tables_json?.slice(0, 4500),
                  full_text_excerpt: targetEdital.full_text?.slice(0, 9000),
                },
                null,
                2
              )
          );
        }

        if (simDocs.length > 0) {
          contextBlocks.push(
            `=== EDITAIS SEMELHANTES DE REFERÊNCIA (${simDocs.length}) ===\n` +
              simDocs
                .map(
                  (s) =>
                    `[ID ${s.id} | ${s.entity} ${s.year} | ${s.modality} | Valor: ${s.max_value_str || "N/I"}]\n` +
                    `Título: ${s.title}\nObjeto: ${s.objeto.slice(0, 700)}\nHabilitação: ${s.habilitacao.slice(0, 600)}\nCritérios: ${s.criterios.slice(0, 500)}`
                )
                .join("\n---\n")
          );
        }

        const systemPrompt =
          "Você é o assistente estratégico do PJRadar, especialista em captação e elaboração de propostas técnicas e financeiras (PJ e DTI) para fundações de apoio (FEST, FINATEC, FUNPEC, FADESP, FADE-UFPE, FAPEX) e organizações socioambientais (FUNBIO, ISPN, IPÊ, Associação Caatinga, FBDS).\n" +
          "Use exclusivamente os fatos do perfil técnico do proponente e dos JSONs de editais fornecidos no contexto. Nunca invente números de atestados ou valores não presentes.\n" +
          "Formate respostas em Markdown limpo e acionável.\n\n" +
          contextBlocks.join("\n\n");

        const headerKey = request.headers.get("x-gemini-api-key") || "";
        const apiKey = (body.geminiApiKey || headerKey || env.GEMINI_API_KEY || "").trim();
        const preferredModel = normalizeGeminiModel(body.geminiModel || env.GEMINI_MODEL || "gemini-3.8-flash");

        let reply: { text: string; modelUsed: string };
        if (apiKey) {
          try {
            reply = await callGemini(apiKey, preferredModel, systemPrompt, userMessage);
          } catch (gemErr) {
            const gemMsg = gemErr instanceof Error ? gemErr.message : String(gemErr);
            if (/API key|invalid|permission|unauthorized/i.test(gemMsg)) {
              throw gemErr;
            }
            console.error(JSON.stringify({ message: "gemini_cascade_fallback_to_workers_ai", error: gemMsg }));
            const fb = await callWorkersAI(env.AI, systemPrompt, userMessage);
            reply = {
              text: fb.text,
              modelUsed: "workers-ai:llama-3.3-70b (fallback de pico Gemini)",
            };
          }
        } else {
          reply = await callWorkersAI(env.AI, systemPrompt, userMessage);
        }

        let proposalId: number | null = null;
        if (body.saveAsProposal) {
          const propTitle =
            (body.proposalTitle || "").trim() ||
            (targetEdital ? `Proposta — ${targetEdital.entity} (${targetEdital.title.slice(0, 60)})` : `Proposta — ${userMessage.slice(0, 60)}`);
          const ins = await env.DB.prepare(
            `INSERT INTO proposals (edital_id, title, created_at, model_used, proposal_markdown)
             VALUES (?, ?, ?, ?, ?)`
          )
            .bind(
              targetEdital ? targetEdital.id : null,
              propTitle,
              new Date().toISOString(),
              reply.modelUsed,
              reply.text
            )
            .run();
          proposalId = ins.meta.last_row_id || null;
        }

        return jsonResponse({
          reply: reply.text,
          modelUsed: reply.modelUsed,
          proposalId,
          usedSimilarIds: simDocs.map((s) => s.id),
        });
      }

      if (path === "/api/proposals" && request.method === "GET") {
        const res = await env.DB.prepare(
          `SELECT p.id, p.edital_id, p.title, p.created_at, p.model_used, p.proposal_markdown,
                  e.entity, e.year
           FROM proposals p
           LEFT JOIN editais e ON e.id = p.edital_id
           ORDER BY p.id DESC
           LIMIT 50`
        ).all();
        return jsonResponse({ items: res.results ?? [] });
      }

      if (path === "/api/newsletter" && request.method === "GET") {
        const res = await env.DB.prepare(
          "SELECT id, week_label, created_at, new_count, digest_markdown, items_json FROM newsletters ORDER BY id DESC LIMIT 12"
        ).all();
        return jsonResponse({ items: res.results ?? [] });
      }

      if (path === "/api/newsletter/run" && request.method === "POST") {
        const result = await runWeeklyRadar(env, ctx);
        return jsonResponse({ ok: true, ...result });
      }

      return env.ASSETS.fetch(request);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(JSON.stringify({ message: "api_error", path, error: msg }));
      return jsonResponse({ error: msg }, 500);
    }
  },

  async scheduled(controller: ScheduledController, rawEnv: Env, ctx: ExecutionContext): Promise<void> {
    const env = rawEnv as RuntimeEnv;
    console.log(JSON.stringify({ message: "cron_triggered", cron: controller.cron, scheduledTime: controller.scheduledTime }));
    ctx.waitUntil(
      runWeeklyRadar(env, ctx).then((res) => {
        console.log(
          JSON.stringify({
            message: "cron_completed",
            weekLabel: res.weekLabel,
            discoveredRelevant: res.discoveredRelevant,
            newlyInserted: res.newlyInserted,
          })
        );
      })
    );
  },
} satisfies ExportedHandler<Env>;
