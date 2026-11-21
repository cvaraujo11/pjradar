/**
 * Fontes do radar semanal. Cada fonte é independente: se uma cair ou mudar de formato, as outras
 * seguem e o boletim registra qual falhou. Para incluir uma fonte nova, acrescente um item em FONTES.
 */
import { removerTags } from "../util";
import { classificarTexto, type Eixo, type Modalidade } from "./classificar";

export interface Candidato {
  entidade: string;
  titulo: string;
  url: string;
  data: string; // AAAA-MM-DD
  eixo: Eixo;
  modalidade: Modalidade;
  trecho: string;
}

export interface Fonte {
  entidade: string;
  descricao: string;
  coletar: (ctx: ContextoColeta) => Promise<Candidato[]>;
}

export interface ContextoColeta {
  hoje: Date;
  buscar: typeof fetch;
  timeoutMs: number;
}

const AGENTE = "PJRadar/2.0 (+https://pjradar.terrasolta.eco.br)";

async function buscarTexto(ctx: ContextoColeta, url: string): Promise<string> {
  const r = await ctx.buscar(url, {
    headers: { "User-Agent": AGENTE, Accept: "text/html,application/xml,application/json;q=0.9,*/*;q=0.8" },
    signal: AbortSignal.timeout(ctx.timeoutMs),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status} em ${url}`);
  return r.text();
}

async function buscarLista<T>(ctx: ContextoColeta, url: string): Promise<T[]> {
  const texto = await buscarTexto(ctx, url);
  let dados: unknown;
  try {
    dados = JSON.parse(texto);
  } catch {
    throw new Error(`resposta não é JSON em ${url}`);
  }
  if (!Array.isArray(dados)) throw new Error(`resposta não é uma lista em ${url}`);
  return dados as T[];
}

function isoDia(valor: string | undefined, padrao: Date): string {
  const d = valor ? new Date(valor) : padrao;
  return Number.isNaN(d.getTime()) ? padrao.toISOString().slice(0, 10) : d.toISOString().slice(0, 10);
}

/** Só interessa o que foi publicado nos últimos `dias` (o radar roda toda semana; a folga cobre falhas). */
export function recente(dataIso: string, hoje: Date, dias = 120): boolean {
  const d = new Date(`${dataIso}T00:00:00Z`).getTime();
  return Number.isFinite(d) && hoje.getTime() - d <= dias * 86_400_000;
}

interface ItemWp {
  link?: string;
  source_url?: string;
  date?: string;
  title?: { rendered?: string };
  excerpt?: { rendered?: string };
}

function fonteWordPress(
  entidade: string,
  url: string,
  opcoes: { campoUrl: "link" | "source_url"; modalidadePadrao?: Modalidade }
): Fonte {
  return {
    entidade,
    descricao: `WordPress REST: ${url}`,
    async coletar(ctx) {
      const itens = await buscarLista<ItemWp>(ctx, url);
      const saida: Candidato[] = [];
      for (const it of itens) {
        const link = (opcoes.campoUrl === "link" ? it.link : it.source_url) || "";
        const titulo = removerTags(it.title?.rendered || "") || link.split("/").pop() || `Publicação ${entidade}`;
        const trecho = removerTags(it.excerpt?.rendered || "").slice(0, 280);
        const data = isoDia(it.date, ctx.hoje);
        if (!link || !recente(data, ctx.hoje)) continue;
        const c = classificarTexto(titulo, `${trecho} ${link}`);
        if (!c.relevante) continue;
        saida.push({
          entidade,
          titulo,
          url: link,
          data,
          eixo: c.eixo,
          modalidade: c.modalidade === "INDEFINIDO" && opcoes.modalidadePadrao ? opcoes.modalidadePadrao : c.modalidade,
          trecho: trecho || `Publicação ${entidade} (${data})`,
        });
      }
      return saida;
    },
  };
}

export const FONTES: Fonte[] = [
  {
    entidade: "FUNBIO",
    descricao: "Sitemap de compras e contratações",
    async coletar(ctx) {
      const xml = await buscarTexto(ctx, "https://www.funbio.org.br/compras_contratacoes-sitemap.xml");
      const saida: Candidato[] = [];
      for (const m of xml.matchAll(/<url>\s*<loc>([^<]+)<\/loc>\s*(?:<lastmod>([^<]+)<\/lastmod>)?/g)) {
        const loc = m[1]!.trim();
        const data = isoDia(m[2], ctx.hoje);
        if (!recente(data, ctx.hoje)) continue;
        const titulo = (loc.replace(/\/$/, "").split("/").pop() || loc).replace(/-/g, " ");
        const c = classificarTexto(titulo, "funbio compras contratação");
        if (!c.relevante) continue;
        saida.push({ entidade: "FUNBIO", titulo, url: loc, data, eixo: c.eixo, modalidade: "PJ", trecho: `Publicação FUNBIO (${data})` });
      }
      return saida;
    },
  },
  fonteWordPress("FINATEC", "https://www.finatec.org.br/wp-json/wp/v2/vaga?per_page=20", { campoUrl: "link" }),
  fonteWordPress("ISPN", "https://ispn.org.br/wp-json/wp/v2/media?mime_type=application/pdf&per_page=20", {
    campoUrl: "source_url",
    modalidadePadrao: "PJ",
  }),
  fonteWordPress(
    "ASSOCIACAO-CAATINGA",
    "https://www.acaatinga.org.br/wp-json/wp/v2/media?mime_type=application/pdf&per_page=20",
    { campoUrl: "source_url" }
  ),
  {
    entidade: "FEST",
    descricao: "Página de editais (PDFs do ano corrente)",
    async coletar(ctx) {
      const html = await buscarTexto(ctx, "https://fest.org.br/editais/");
      const ano = ctx.hoje.getUTCFullYear();
      const padrao = new RegExp(`href=["'](https?://fest\\.org\\.br/wp-content/uploads/(?:${ano}|${ano - 1})/(\\d{2})/[^"']+\\.pdf)["']`, "gi");
      const vistos = new Set<string>();
      const saida: Candidato[] = [];
      for (const m of html.matchAll(padrao)) {
        const url = m[1]!;
        if (vistos.has(url)) continue;
        vistos.add(url);
        const nome = decodeURIComponent(url.split("/").pop() || "Edital FEST");
        const anoArq = url.match(/uploads\/(\d{4})\/(\d{2})/);
        const data = anoArq ? `${anoArq[1]}-${anoArq[2]}-01` : ctx.hoje.toISOString().slice(0, 10);
        if (!recente(data, ctx.hoje, 150)) continue;
        const c = classificarTexto(nome.replace(/[-_]/g, " "), "fest icmbio gef bolsa");
        if (!c.relevante) continue;
        saida.push({ entidade: "FEST", titulo: nome, url, data, eixo: c.eixo, modalidade: c.modalidade, trecho: "Edital/Anexo FEST" });
      }
      return saida.slice(0, 25);
    },
  },
  fonteWordPress("FADE-UFPE", "https://fade.org.br/wp-json/wp/v2/posts?per_page=20", { campoUrl: "link" }),
];

export interface StatusFonte {
  entidade: string;
  ok: boolean;
  itens: number;
  ms: number;
  erro?: string;
}

export async function coletarTodas(
  ctx: ContextoColeta,
  fontes: Fonte[] = FONTES
): Promise<{ candidatos: Candidato[]; status: StatusFonte[] }> {
  const resultados = await Promise.all(
    fontes.map(async (f) => {
      const inicio = Date.now();
      try {
        const itens = await f.coletar(ctx);
        return { itens, status: { entidade: f.entidade, ok: true, itens: itens.length, ms: Date.now() - inicio } };
      } catch (err) {
        return {
          itens: [] as Candidato[],
          status: { entidade: f.entidade, ok: false, itens: 0, ms: Date.now() - inicio, erro: String(err).slice(0, 200) },
        };
      }
    })
  );

  // Remove repetidos entre fontes (mesma URL).
  const porUrl = new Map<string, Candidato>();
  for (const r of resultados) for (const c of r.itens) if (!porUrl.has(c.url)) porUrl.set(c.url, c);
  return { candidatos: [...porUrl.values()], status: resultados.map((r) => r.status) };
}
