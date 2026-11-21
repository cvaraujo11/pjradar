export function respostaJson(dados: unknown, status = 200, extras: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(dados), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extras,
    },
  });
}

export class ErroHttp extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly extras: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = "ErroHttp";
  }
}

export async function lerJson<T>(request: Request, limiteBytes = 200_000): Promise<T> {
  const tamanho = Number(request.headers.get("Content-Length") || "0");
  if (tamanho > limiteBytes) throw new ErroHttp(413, "Corpo da requisição grande demais.");
  const texto = await request.text();
  if (texto.length > limiteBytes) throw new ErroHttp(413, "Corpo da requisição grande demais.");
  try {
    return JSON.parse(texto || "{}") as T;
  } catch {
    throw new ErroHttp(400, "JSON inválido.");
  }
}

export function removerTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#8211;|&ndash;/g, "-")
    .replace(/&#8217;|&rsquo;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Semana ISO 8601 (a semana 1 é a que contém a primeira quinta-feira do ano). */
export function semanaIso(data: Date): { ano: number; semana: number } {
  const d = new Date(Date.UTC(data.getUTCFullYear(), data.getUTCMonth(), data.getUTCDate()));
  const diaDaSemana = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - diaDaSemana);
  const inicioDoAno = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const semana = Math.ceil(((d.getTime() - inicioDoAno.getTime()) / 86_400_000 + 1) / 7);
  return { ano: d.getUTCFullYear(), semana };
}

export function numeroLimitado(valor: string | null, padrao: number, min: number, max: number): number {
  // Number(null) e Number("") valem 0, não NaN: sem este teste, "sem limite" virava limit=1.
  if (valor === null || valor.trim() === "") return padrao;
  const n = Number(valor);
  if (!Number.isFinite(n)) return padrao;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

/**
 * `fetch` sem dono. No runtime do Workers, chamar o fetch global como método de outro objeto
 * (`ctx.buscar(...)`) lança "Illegal invocation"; este invólucro evita isso.
 */
export const fetchLivre: typeof fetch = (entrada, init) => fetch(entrada, init);
