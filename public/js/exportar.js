/** Exportação de propostas e boletins em Markdown, Word (.doc) e Impressão/PDF. */
import { escapeHtml, renderMarkdown } from "./markdown.js";

export function slugArquivo(texto) {
  const limpo = String(texto ?? "documento")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return limpo || "documento";
}

export async function copiarTexto(texto) {
  const valor = String(texto ?? "");
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(valor);
    return true;
  }
  const ta = document.createElement("textarea");
  ta.value = valor;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand("copy");
  ta.remove();
  return ok;
}

export function baixarArquivo(nome, conteudo, mime) {
  const blob = new Blob([conteudo], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = nome;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportarMarkdown(titulo, markdown) {
  baixarArquivo(`${slugArquivo(titulo)}.md`, String(markdown ?? ""), "text/markdown;charset=utf-8");
}

function montarMetaHtml(meta = {}) {
  const partes = [meta.entidade, meta.modelo, meta.data].filter(Boolean);
  if (!partes.length) return "";
  return `<p class="doc-meta">${partes.map(escapeHtml).join(" · ")}</p>`;
}

export function exportarWordDoc(titulo, markdown, meta = {}) {
  const corpoHtml = renderMarkdown(markdown);
  const html = `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office"
      xmlns:w="urn:schemas-microsoft-com:office:word"
      xmlns="http://www.w3.org/TR/REC-html40" lang="pt-BR">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(titulo)}</title>
<style>
  @page { size: A4; margin: 2.2cm; }
  body { font-family: Calibri, "Segoe UI", Arial, sans-serif; font-size: 11pt; line-height: 1.48; color: #1f2328; }
  h1 { font-size: 17pt; color: #0f3f3a; border-bottom: 1.5pt solid #0f766e; padding-bottom: 4pt; margin: 0 0 8pt; }
  h2 { font-size: 13pt; color: #0f3f3a; margin: 14pt 0 6pt; }
  h3 { font-size: 11.5pt; color: #1f2937; margin: 10pt 0 4pt; }
  h4 { font-size: 11pt; color: #374151; margin: 8pt 0 4pt; }
  p { margin: 0 0 7pt; }
  ul, ol { margin: 0 0 8pt 18pt; }
  li { margin-bottom: 3pt; }
  blockquote { border-left: 3pt solid #0f766e; padding: 4pt 10pt; margin: 8pt 0; background: #f8fafc; color: #334155; }
  pre, code { font-family: Consolas, monospace; font-size: 9.5pt; background: #f1f5f9; }
  pre { padding: 8pt; border: 1px solid #cbd5e1; }
  table { width: 100%; border-collapse: collapse; margin: 10pt 0; font-size: 9.5pt; }
  th, td { border: 1px solid #cbd5e1; padding: 5pt 7pt; text-align: left; vertical-align: top; }
  thead th { background: #f1f5f9; font-weight: bold; color: #0f172a; }
  .doc-meta { font-size: 9.5pt; color: #475569; margin: 0 0 14pt; }
</style>
</head>
<body>
  <h1>${escapeHtml(titulo)}</h1>
  ${montarMetaHtml(meta)}
  ${corpoHtml}
</body>
</html>`;

  baixarArquivo(`${slugArquivo(titulo)}.doc`, "\ufeff" + html, "application/msword;charset=utf-8");
}

export function imprimirDocumento(titulo, markdown, meta = {}) {
  const root = document.getElementById("printRoot");
  if (!root) return;
  root.innerHTML = `
    <div class="print-doc">
      <header class="print-doc-header">
        <h1>${escapeHtml(titulo)}</h1>
        ${montarMetaHtml(meta)}
      </header>
      <div class="md-body">${renderMarkdown(markdown)}</div>
    </div>`;
  window.print();
}
