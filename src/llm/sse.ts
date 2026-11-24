/** Leitura e escrita de eventos Server-Sent Events (SSE). */

const encoder = new TextEncoder();

export function eventoSse(tipo: string, dados: unknown): Uint8Array {
  return encoder.encode(`event: ${tipo}\ndata: ${JSON.stringify(dados)}\n\n`);
}

export async function* lerEventosSse(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let dadosAtuais: string[] = [];

  const processarLinha = (linha: string): string | null => {
    if (linha === "") {
      if (dadosAtuais.length === 0) return null;
      const payload = dadosAtuais.join("\n");
      dadosAtuais = [];
      return payload === "[DONE]" ? null : payload;
    }
    if (linha.startsWith(":")) return null;
    if (linha.startsWith("data:")) {
      const val = linha.slice(5);
      dadosAtuais.push(val.startsWith(" ") ? val.slice(1) : val);
    }
    return null;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const linhas = buffer.split(/\r?\n/);
      buffer = linhas.pop() ?? "";
      for (const linha of linhas) {
        const payload = processarLinha(linha);
        if (payload !== null) yield payload;
      }
    }

    buffer += decoder.decode();
    if (buffer) {
      for (const linha of buffer.split(/\r?\n/)) {
        const payload = processarLinha(linha);
        if (payload !== null) yield payload;
      }
    }
    const restante = processarLinha("");
    if (restante !== null) yield restante;
  } finally {
    reader.releaseLock();
  }
}
