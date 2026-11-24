import { describe, expect, it } from "vitest";
import { escapeHtml, renderMarkdown } from "../public/js/markdown.js";

describe("renderMarkdown", () => {
  it("renderiza cabeçalhos, parágrafos e ênfase sem quebrar snake_case", () => {
    const html = renderMarkdown("# Título\n\n### Sub\n\nTexto **forte**, *italico*, ~~riscado~~ e HIBRIDO_TI_AMBIENTAL.");
    expect(html).toContain("<h1>Título</h1>");
    expect(html).toContain("<h3>Sub</h3>");
    expect(html).toContain("<strong>forte</strong>");
    expect(html).toContain("<em>italico</em>");
    expect(html).toContain("<del>riscado</del>");
    expect(html).toContain("HIBRIDO_TI_AMBIENTAL");
    expect(html).not.toContain("<em>TI</em>");
  });

  it("renderiza código inline e blocos cercados com escape", () => {
    const html = renderMarkdown("Use `const x = a < b`.\n\n```ts\nconst el = '<script>';\n```");
    expect(html).toContain("<code>const x = a &lt; b</code>");
    expect(html).toContain('<pre><code class="language-ts">const el = &#39;&lt;script&gt;&#39;;</code></pre>');
  });

  it("renderiza listas, checklists e citações", () => {
    const html = renderMarkdown("> Observação **importante**\n\n- [ ] Pendente\n- [x] Concluído\n\n1. Primeiro\n2. Segundo");
    expect(html).toContain("<blockquote><p>Observação <strong>importante</strong></p></blockquote>");
    expect(html).toContain('<ul class="md-tasks">');
    expect(html).toContain('<input type="checkbox" disabled />');
    expect(html).toContain('<input type="checkbox" disabled checked />');
    expect(html).toContain("<ol><li>Primeiro</li><li>Segundo</li></ol>");
  });

  it("renderiza tabelas GFM com alinhamento", () => {
    const md = "| Item | Qtd | Valor |\n| :--- | :---: | ---: |\n| A | 2 | R$ 100 |";
    const html = renderMarkdown(md);
    expect(html).toContain('<div class="md-table-wrap"><table>');
    expect(html).toContain('<th style="text-align:center">Qtd</th>');
    expect(html).toContain('<td style="text-align:right">R$ 100</td>');
  });

  it("aceita links seguros e bloqueia XSS e javascript:", () => {
    const html = renderMarkdown(
      [
        "Veja [site](https://terrasolta.eco.br?a=1&b=2).",
        "Bloqueia [clique](javascript:alert(1)).",
        "Bloqueia [data](data:text/html,<script>alert(1)</script>).",
        "<script>alert(1)</script>",
        '<img src=x onerror="alert(1)">',
      ].join("\n\n")
    );
    expect(html).toContain('<a href="https://terrasolta.eco.br?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">site</a>');
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("data:text/html");
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/<img\b/i);
    expect(escapeHtml("<a>")).toBe("&lt;a&gt;");
  });
});
