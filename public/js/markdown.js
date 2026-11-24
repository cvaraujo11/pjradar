/** Renderizador Markdown leve e seguro (zero dependências, sem HTML bruto). */

export function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function urlSegura(bruta) {
  const limpa = String(bruta ?? "").trim();
  if (!limpa || /[\s\u0000-\u001f]/.test(limpa)) return null;
  if (/^(https?:\/\/|mailto:)/i.test(limpa)) return limpa;
  return null;
}

function aplicarEnfase(escapado) {
  return escapado
    .replace(/~~([^\n~]+?)~~/g, "<del>$1</del>")
    .replace(/\*\*([^\n*]+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])__([^\n_]+?)__(?=$|[\s.,;:!?)]|\u0000)/g, "$1<strong>$2</strong>")
    .replace(/\*([^\s*\n](?:[^\n*]*?[^\s*\n])?)\*/g, "<em>$1</em>")
    .replace(/(^|[\s(])_([^\s_\n](?:[^\n_]*?[^\s_\n])?)_(?=$|[\s.,;:!?)]|\u0000)/g, "$1<em>$2</em>");
}

function renderInline(texto) {
  const tokens = [];
  const guardar = (html) => {
    const idx = tokens.length;
    tokens.push(html);
    return `\u0000T${idx}\u0000`;
  };

  let s = String(texto ?? "").replace(/\u0000/g, "");

  // 1. Código inline primeiro, para proteger símbolos Markdown internos.
  s = s.replace(/`([^`\n]+)`/g, (_, codigo) => guardar(`<code>${escapeHtml(codigo)}</code>`));

  // 2. Links [texto](url) — apenas http://, https:// e mailto:.
  s = s.replace(/\[([^\]]+)\]\(([^)\n]+)\)/g, (_, rotulo, destino) => {
    const limpo = destino.trim().replace(/\s+"[^"]*"$/, "");
    const seguro = urlSegura(limpo);
    const corpo = aplicarEnfase(escapeHtml(rotulo));
    if (!seguro) return guardar(corpo);
    return guardar(`<a href="${escapeHtml(seguro)}" target="_blank" rel="noopener noreferrer">${corpo}</a>`);
  });

  // 3. Escapa HTML bruto restante e aplica ênfases.
  let html = aplicarEnfase(escapeHtml(s));

  // 4. Restaura tokens (até 3 passagens para códigos dentro de links).
  for (let i = 0; i < 3 && html.includes("\u0000T"); i++) {
    html = html.replace(/\u0000T(\d+)\u0000/g, (_, idx) => tokens[Number(idx)] ?? "");
  }
  return html;
}

function dividirCelulasTabela(linha) {
  let l = linha.trim();
  if (l.startsWith("|")) l = l.slice(1);
  if (l.endsWith("|")) l = l.slice(0, -1);
  return l.split("|").map((c) => c.trim());
}

function ehSeparadorTabela(linha) {
  if (!linha || !linha.includes("|")) return false;
  const celulas = dividirCelulasTabela(linha);
  return celulas.length > 0 && celulas.every((c) => /^:?-{2,}:?$/.test(c));
}

function alinhamentoCelula(sep) {
  if (!sep) return "";
  if (sep.startsWith(":") && sep.endsWith(":")) return ' style="text-align:center"';
  if (sep.endsWith(":")) return ' style="text-align:right"';
  return "";
}

function ehInicioBlocoEspecial(linhas, idx) {
  const l = linhas[idx];
  if (!l || !l.trim()) return true;
  if (/^```/.test(l)) return true;
  if (/^#{1,4}\s+/.test(l)) return true;
  if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(l)) return true;
  if (/^>\s?/.test(l)) return true;
  if (/^\s*[-*+]\s+/.test(l)) return true;
  if (/^\s*\d+[.)]\s+/.test(l)) return true;
  if (l.includes("|") && ehSeparadorTabela(linhas[idx + 1])) return true;
  return false;
}

export function renderMarkdown(md) {
  const texto = String(md ?? "").replace(/\r\n?/g, "\n").replace(/\u0000/g, "");
  if (!texto.trim()) return "";

  const linhas = texto.split("\n");
  const saida = [];
  let i = 0;

  while (i < linhas.length) {
    const linha = linhas[i];

    // Linha em branco
    if (!linha.trim()) {
      i++;
      continue;
    }

    // Bloco de código cercado
    const mFence = linha.match(/^```([\w-]*)\s*$/);
    if (mFence) {
      const lang = mFence[1] || "";
      const codigo = [];
      i++;
      while (i < linhas.length && !/^```\s*$/.test(linhas[i])) {
        codigo.push(linhas[i]);
        i++;
      }
      if (i < linhas.length) i++;
      const cls = lang ? ` class="language-${escapeHtml(lang)}"` : "";
      saida.push(`<pre><code${cls}>${escapeHtml(codigo.join("\n"))}</code></pre>`);
      continue;
    }

    // Linha horizontal
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(linha)) {
      saida.push("<hr />");
      i++;
      continue;
    }

    // Cabeçalho # a ####
    const mHead = linha.match(/^(#{1,4})\s+(.+)$/);
    if (mHead) {
      const nivel = mHead[1].length;
      saida.push(`<h${nivel}>${renderInline(mHead[2].trim())}</h${nivel}>`);
      i++;
      continue;
    }

    // Citação >
    if (/^>\s?/.test(linha)) {
      const internas = [];
      while (i < linhas.length && /^>\s?/.test(linhas[i])) {
        internas.push(linhas[i].replace(/^>\s?/, ""));
        i++;
      }
      saida.push(`<blockquote>${renderMarkdown(internas.join("\n"))}</blockquote>`);
      continue;
    }

    // Tabela GFM
    if (linha.includes("|") && ehSeparadorTabela(linhas[i + 1])) {
      const cab = dividirCelulasTabela(linha);
      const sep = dividirCelulasTabela(linhas[i + 1]);
      i += 2;
      const corpo = [];
      while (i < linhas.length && linhas[i].trim() && linhas[i].includes("|") && !/^```/.test(linhas[i])) {
        corpo.push(dividirCelulasTabela(linhas[i]));
        i++;
      }
      const ths = cab.map((c, idx) => `<th${alinhamentoCelula(sep[idx])}>${renderInline(c)}</th>`).join("");
      const trs = corpo
        .map(
          (row) =>
            `<tr>${cab.map((_, idx) => `<td${alinhamentoCelula(sep[idx])}>${renderInline(row[idx] ?? "")}</td>`).join("")}</tr>`
        )
        .join("");
      saida.push(
        `<div class="md-table-wrap"><table><thead><tr>${ths}</tr></thead>${trs ? `<tbody>${trs}</tbody>` : ""}</table></div>`
      );
      continue;
    }

    // Lista não ordenada / checklist
    if (/^\s*[-*+]\s+/.test(linha)) {
      const itens = [];
      let temChecklist = false;
      while (i < linhas.length && /^\s*[-*+]\s+/.test(linhas[i])) {
        const conteudo = linhas[i].replace(/^\s*[-*+]\s+/, "");
        const mTask = conteudo.match(/^\[([ xX])\]\s+(.*)$/);
        if (mTask) {
          temChecklist = true;
          const marcado = mTask[1].toLowerCase() === "x" ? " checked" : "";
          itens.push(`<li class="md-task"><input type="checkbox" disabled${marcado} /> <span>${renderInline(mTask[2])}</span></li>`);
        } else {
          itens.push(`<li>${renderInline(conteudo)}</li>`);
        }
        i++;
      }
      saida.push(`<ul${temChecklist ? ' class="md-tasks"' : ""}>${itens.join("")}</ul>`);
      continue;
    }

    // Lista ordenada
    if (/^\s*\d+[.)]\s+/.test(linha)) {
      const itens = [];
      while (i < linhas.length && /^\s*\d+[.)]\s+/.test(linhas[i])) {
        const conteudo = linhas[i].replace(/^\s*\d+[.)]\s+/, "");
        itens.push(`<li>${renderInline(conteudo)}</li>`);
        i++;
      }
      saida.push(`<ol>${itens.join("")}</ol>`);
      continue;
    }

    // Parágrafo
    const para = [linha];
    i++;
    while (i < linhas.length && !ehInicioBlocoEspecial(linhas, i)) {
      para.push(linhas[i]);
      i++;
    }
    saida.push(`<p>${para.map((p) => renderInline(p)).join("<br />")}</p>`);
  }

  return saida.join("\n");
}
