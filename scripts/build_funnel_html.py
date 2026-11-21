#!/usr/bin/env python3
"""
Gera o painel HTML interativo e autocontido FUNIL_OPORTUNIDADES_FILTRADAS.html
a partir de catalogo_editais.sqlite e INDICE_GERAL_EDITAIS_2024_2026.json.
"""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from urllib.parse import quote

ROOT = Path("/home/eu/Área de trabalho/pjneles")
DB_PATH = ROOT / "catalogo_editais.sqlite"
INDEX_JSON_PATH = ROOT / "INDICE_GERAL_EDITAIS_2024_2026.json"
OUT_HTML = ROOT / "FUNIL_OPORTUNIDADES_FILTRADAS.html"


def to_file_uri(abs_path: str) -> str:
    return "file://" + quote(abs_path, safe="/")


def main() -> None:
    if not DB_PATH.exists():
        raise FileNotFoundError(f"Banco não encontrado: {DB_PATH}")

    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    rows = conn.execute(
        """
        SELECT id, entity, year, filename, path, url, title, axis, modality,
               status_window, score, env_score, tech_score,
               max_brl_value, max_brl_str, deadline_hint, snippet
        FROM editais
        WHERE axis != 'OUTROS_SERVICOS'
        ORDER BY
            (status_window = 'ABERTO_OU_PRAZO_NOV_DEZ_2026') DESC,
            year DESC,
            score DESC
        """
    ).fetchall()

    total_indexed = conn.execute("SELECT COUNT(*) FROM editais").fetchone()[0]
    conn.close()

    items = []
    for r in rows:
        items.append(
            {
                "id": r["id"],
                "entity": r["entity"],
                "year": r["year"],
                "filename": r["filename"],
                "path": r["path"],
                "file_uri": to_file_uri(r["path"]),
                "url": r["url"] or "",
                "title": r["title"] or r["filename"],
                "axis": r["axis"],
                "modality": r["modality"],
                "status_window": r["status_window"],
                "score": round(float(r["score"] or 0), 1),
                "env_score": round(float(r["env_score"] or 0), 1),
                "tech_score": round(float(r["tech_score"] or 0), 1),
                "max_brl_value": float(r["max_brl_value"] or 0),
                "max_brl_str": r["max_brl_str"] or "",
                "deadline_hint": r["deadline_hint"] or "",
                "snippet": (r["snippet"] or "")[:450],
            }
        )

    index_meta = {}
    if INDEX_JSON_PATH.exists():
        index_meta = json.loads(INDEX_JSON_PATH.read_text(encoding="utf-8"))

    entities_summary = index_meta.get("entities", [])
    totals = index_meta.get("totals", {})

    # Prepara payload JSON seguro para embutir em <script>
    payload = {
        "generated_at": index_meta.get("generated_at", ""),
        "totals": {
            "total_collected": totals.get("total_items", 15068),
            "binary_documents": totals.get("binary_documents", 9964),
            "markdown_sheets": totals.get("markdown_sheets", 5104),
            "total_size_mb": totals.get("total_size_mb", 6239.24),
            "total_entities": index_meta.get("total_entities", 28),
            "total_indexed": total_indexed,
            "filtered_count": len(items),
            "hibrido_count": sum(1 for i in items if i["axis"] == "HIBRIDO_TI_AMBIENTAL"),
            "ti_count": sum(1 for i in items if i["axis"] == "TI_DADOS"),
            "env_count": sum(1 for i in items if i["axis"] == "AMBIENTAL_CAATINGA"),
            "open_nov_dez_count": sum(1 for i in items if i["status_window"] == "ABERTO_OU_PRAZO_NOV_DEZ_2026"),
        },
        "entities_summary": entities_summary,
        "items": items,
    }
    json_safe = json.dumps(payload, ensure_ascii=False).replace("</", "<\\/")

    html_doc = f"""<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Funil de Editais e TdRs (2024–2026) — Painel Interativo</title>
<style>
  :root {{
    --bg: #f6f8fa;
    --surface: #ffffff;
    --border: #d0d7de;
    --text: #1f2328;
    --muted: #59636e;
    --accent: #0f766e;
    --accent-soft: #ccfbf1;
    --blue: #1d4ed8;
    --blue-soft: #dbeafe;
    --amber: #b45309;
    --amber-soft: #fef3c7;
    --purple: #6d28d9;
    --purple-soft: #ede9fe;
    --green: #15803d;
    --green-soft: #dcfce7;
    --red: #b91c1c;
    --red-soft: #fee2e2;
  }}
  * {{ box-sizing: border-box; }}
  body {{
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, Helvetica, Arial, sans-serif;
    background: var(--bg);
    color: var(--text);
    line-height: 1.45;
  }}
  .wrap {{
    max-width: 1320px;
    margin: 0 auto;
    padding: 20px 18px 48px;
  }}
  header {{
    background: linear-gradient(135deg, #0f172a 0%, #0f766e 100%);
    color: #fff;
    padding: 22px 24px;
    border-radius: 14px;
    margin-bottom: 18px;
    box-shadow: 0 4px 16px rgba(15, 23, 42, 0.12);
  }}
  header h1 {{
    margin: 0 0 6px;
    font-size: 1.45rem;
    font-weight: 700;
    letter-spacing: -0.01em;
  }}
  header p {{
    margin: 0;
    font-size: 0.92rem;
    color: #cbd5e1;
  }}
  .kpis {{
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
    gap: 10px;
    margin-bottom: 18px;
  }}
  .kpi {{
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 12px 14px;
  }}
  .kpi .label {{
    font-size: 0.76rem;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--muted);
    font-weight: 600;
  }}
  .kpi .val {{
    font-size: 1.45rem;
    font-weight: 700;
    margin-top: 2px;
  }}
  .kpi .sub {{
    font-size: 0.78rem;
    color: var(--muted);
    margin-top: 2px;
  }}
  .tabs {{
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 14px;
  }}
  .tab-btn {{
    appearance: none;
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--text);
    padding: 8px 14px;
    border-radius: 999px;
    font-size: 0.86rem;
    font-weight: 600;
    cursor: pointer;
    transition: all 0.15s ease;
  }}
  .tab-btn:hover {{
    border-color: var(--accent);
    color: var(--accent);
  }}
  .tab-btn.active {{
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }}
  .tab-btn .cnt {{
    font-size: 0.78rem;
    opacity: 0.85;
    margin-left: 4px;
  }}
  .filters {{
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 14px;
    margin-bottom: 14px;
    display: grid;
    grid-template-columns: 2fr 1fr 1fr 0.8fr 1.1fr 1fr auto;
    gap: 10px;
    align-items: end;
  }}
  @media (max-width: 1050px) {{
    .filters {{ grid-template-columns: 1fr 1fr; }}
  }}
  .field label {{
    display: block;
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--muted);
    margin-bottom: 4px;
  }}
  .field input, .field select {{
    width: 100%;
    padding: 8px 10px;
    border: 1px solid var(--border);
    border-radius: 8px;
    font-size: 0.86rem;
    background: #fff;
    color: var(--text);
  }}
  .btn {{
    padding: 8px 12px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: #f1f5f9;
    color: var(--text);
    font-size: 0.84rem;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }}
  .btn:hover {{ background: #e2e8f0; }}
  .btn-primary {{
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }}
  .btn-primary:hover {{ background: #0d5e58; }}
  .toolbar {{
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 10px;
    font-size: 0.86rem;
    color: var(--muted);
    flex-wrap: wrap;
    gap: 8px;
  }}
  .cards {{
    display: flex;
    flex-direction: column;
    gap: 10px;
  }}
  .card {{
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 11px;
    padding: 14px 16px;
    transition: border-color 0.15s ease;
  }}
  .card:hover {{ border-color: #94a3b8; }}
  .card-top {{
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 12px;
    flex-wrap: wrap;
  }}
  .badges {{
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
    margin-bottom: 6px;
  }}
  .badge {{
    display: inline-block;
    padding: 2px 8px;
    border-radius: 6px;
    font-size: 0.74rem;
    font-weight: 700;
  }}
  .b-entity {{ background: #e2e8f0; color: #0f172a; }}
  .b-year {{ background: #f1f5f9; color: #334155; }}
  .b-hib {{ background: var(--purple-soft); color: var(--purple); }}
  .b-ti {{ background: var(--blue-soft); color: var(--blue); }}
  .b-env {{ background: var(--green-soft); color: var(--green); }}
  .b-pj {{ background: #fef08a; color: #854d0e; }}
  .b-bolsa {{ background: #e0f2fe; color: #0369a1; }}
  .b-pf {{ background: #fce7f3; color: #9d174d; }}
  .b-ind {{ background: #f3f4f6; color: #4b5563; }}
  .b-open {{ background: var(--red-soft); color: var(--red); }}
  .b-val {{ background: var(--amber-soft); color: var(--amber); }}
  .card-title {{
    font-size: 1rem;
    font-weight: 700;
    margin: 2px 0 6px;
    color: #0f172a;
  }}
  .card-meta {{
    font-size: 0.8rem;
    color: var(--muted);
    margin-bottom: 6px;
    word-break: break-word;
  }}
  .card-snippet {{
    font-size: 0.84rem;
    color: #334155;
    background: #f8fafc;
    border-left: 3px solid #cbd5e1;
    padding: 6px 10px;
    border-radius: 4px;
    margin-bottom: 8px;
  }}
  .card-actions {{
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }}
  .action-link {{
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 5px 10px;
    border-radius: 7px;
    font-size: 0.8rem;
    font-weight: 600;
    text-decoration: none;
    border: 1px solid var(--border);
    color: var(--text);
    background: #fff;
  }}
  .action-link:hover {{ background: #f1f5f9; }}
  .action-link.primary {{
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }}
  .action-link.primary:hover {{ background: #0d5e58; }}
  .star-btn {{
    background: none;
    border: 1px solid var(--border);
    border-radius: 7px;
    padding: 5px 9px;
    cursor: pointer;
    font-size: 0.82rem;
    color: var(--muted);
  }}
  .star-btn.starred {{
    background: #fef9c3;
    border-color: #eab308;
    color: #a16207;
    font-weight: 700;
  }}
  table {{
    width: 100%;
    border-collapse: collapse;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 10px;
    overflow: hidden;
    font-size: 0.86rem;
  }}
  th, td {{
    padding: 9px 12px;
    border-bottom: 1px solid var(--border);
    text-align: left;
  }}
  th {{
    background: #f1f5f9;
    font-weight: 700;
    font-size: 0.78rem;
    text-transform: uppercase;
    color: var(--muted);
  }}
  td.num, th.num {{ text-align: right; }}
  .pagination {{
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 10px;
    margin-top: 18px;
  }}
  .empty {{
    text-align: center;
    padding: 36px;
    background: var(--surface);
    border: 1px dashed var(--border);
    border-radius: 12px;
    color: var(--muted);
  }}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>Funil Interativo de Editais e Termos de Referência (2024–2026)</h1>
    <p>Catálogo local filtrado de 28 fundações de apoio, FUNBIO e organizações de gestão ambiental · Abertura direta de PDFs locais e exportação CSV</p>
  </header>

  <div class="kpis" id="kpis"></div>

  <div class="tabs" id="tabs"></div>

  <div class="filters" id="filterBar">
    <div class="field">
      <label for="q">Busca instantânea (título, arquivo, objeto, órgão)</label>
      <input id="q" type="search" placeholder="Ex.: caatinga, etl, postgresql, icmbio, cnpj, geoprocessamento..." />
    </div>
    <div class="field">
      <label for="fAxis">Eixo</label>
      <select id="fAxis">
        <option value="">Todos os eixos</option>
        <option value="HIBRIDO_TI_AMBIENTAL">Híbrido (TI + Ambiental)</option>
        <option value="TI_DADOS">TI &amp; Engenharia de Dados</option>
        <option value="AMBIENTAL_CAATINGA">Gestão Ambiental &amp; Caatinga</option>
      </select>
    </div>
    <div class="field">
      <label for="fMod">Modalidade</label>
      <select id="fMod">
        <option value="">Todas</option>
        <option value="PJ">Pessoa Jurídica (PJ)</option>
        <option value="PF_BOLSA_DTI">Bolsa DTI / PF</option>
        <option value="PF_CONSULTORIA">Consultoria PF</option>
        <option value="INDEFINIDO">Indefinido</option>
      </select>
    </div>
    <div class="field">
      <label for="fYear">Ano</label>
      <select id="fYear">
        <option value="">Todos</option>
        <option value="2026">2026</option>
        <option value="2025">2025</option>
        <option value="2024">2024</option>
      </select>
    </div>
    <div class="field">
      <label for="fEntity">Entidade</label>
      <select id="fEntity"><option value="">Todas as entidades</option></select>
    </div>
    <div class="field">
      <label for="fSort">Ordenar por</label>
      <select id="fSort">
        <option value="score">Maior Score</option>
        <option value="value">Maior Valor (R$)</option>
        <option value="year">Mais recente</option>
      </select>
    </div>
    <div style="display:flex; gap:6px;">
      <button class="btn" id="btnReset" title="Limpar filtros">Limpar</button>
      <button class="btn btn-primary" id="btnCsv">Exportar CSV</button>
    </div>
  </div>

  <div class="toolbar">
    <div id="resultInfo">Carregando...</div>
    <div>
      <label style="cursor:pointer; user-select:none;">
        <input type="checkbox" id="chkStarred" /> Mostrar apenas favoritados (★)
      </label>
    </div>
  </div>

  <div id="mainContent"></div>
  <div class="pagination" id="pagination"></div>
</div>

<script id="funnel-data" type="application/json">{json_safe}</script>
<script>
(function() {{
  const DATA = JSON.parse(document.getElementById("funnel-data").textContent);
  const ITEMS = DATA.items || [];
  const T = DATA.totals || {{}};
  const ENT_SUM = DATA.entities_summary || [];

  const STAR_KEY = "pjneles_funnel_stars_v1";
  let starred = new Set(JSON.parse(localStorage.getItem(STAR_KEY) || "[]"));

  let state = {{
    tab: "open",
    q: "",
    axis: "",
    mod: "",
    year: "",
    entity: "",
    sort: "score",
    onlyStarred: false,
    page: 1,
    perPage: 40
  }};

  function esc(s) {{
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }}

  function renderKPIs() {{
    const kpis = [
      {{ label: "Acervo Coletado", val: (T.total_collected || 0).toLocaleString("pt-BR"), sub: `${{T.binary_documents || 0}} binários · ${{(T.total_size_mb || 0).toFixed(0)}} MB` }},
      {{ label: "Indexados no SQLite", val: (T.total_indexed || 0).toLocaleString("pt-BR"), sub: `${{T.total_entities || 28}} fundações e ONGs` }},
      {{ label: "Filtrados nos Eixos", val: (T.filtered_count || 0).toLocaleString("pt-BR"), sub: "Triagem TI + Ambiental" }},
      {{ label: "Híbridos TI + Ambiental", val: T.hibrido_count || 0, sub: "Maior aderência ao perfil" }},
      {{ label: "Prazo Nov/Dez 2026", val: T.open_nov_dez_count || 0, sub: "Verificar abertura agora" }},
    ];
    document.getElementById("kpis").innerHTML = kpis.map(k => `
      <div class="kpi">
        <div class="label">${{esc(k.label)}}</div>
        <div class="val">${{esc(k.val)}}</div>
        <div class="sub">${{esc(k.sub)}}</div>
      </div>
    `).join("");
  }}

  function renderTabs() {{
    const tabs = [
      {{ id: "open", label: "Prazo Nov/Dez 2026", cnt: ITEMS.filter(i => i.status_window === "ABERTO_OU_PRAZO_NOV_DEZ_2026").length }},
      {{ id: "hib", label: "Híbridos (TI + Ambiental)", cnt: ITEMS.filter(i => i.axis === "HIBRIDO_TI_AMBIENTAL").length }},
      {{ id: "ti_pj", label: "PJ · TI & Dados", cnt: ITEMS.filter(i => i.axis === "TI_DADOS" && i.modality === "PJ").length }},
      {{ id: "env_pj", label: "PJ · Ambiental & Caatinga", cnt: ITEMS.filter(i => i.axis === "AMBIENTAL_CAATINGA" && i.modality === "PJ").length }},
      {{ id: "all", label: "Todos os Filtrados", cnt: ITEMS.length }},
      {{ id: "entities", label: "Resumo 28 Entidades", cnt: ENT_SUM.length }},
    ];
    document.getElementById("tabs").innerHTML = tabs.map(t => `
      <button class="tab-btn ${{state.tab === t.id ? "active" : ""}}" data-tab="${{t.id}}">
        ${{esc(t.label)}}<span class="cnt">(${{t.cnt}})</span>
      </button>
    `).join("");
    document.querySelectorAll(".tab-btn").forEach(btn => {{
      btn.addEventListener("click", () => {{
        state.tab = btn.dataset.tab;
        state.page = 1;
        renderTabs();
        render();
      }});
    }});
  }}

  function populateEntities() {{
    const sel = document.getElementById("fEntity");
    const ents = Array.from(new Set(ITEMS.map(i => i.entity))).sort();
    ents.forEach(e => {{
      const opt = document.createElement("option");
      opt.value = e;
      opt.textContent = e;
      sel.appendChild(opt);
    }});
  }}

  function getFilteredItems() {{
    const q = state.q.trim().toLowerCase();
    const terms = q ? q.split(/\\s+/).filter(Boolean) : [];
    let list = ITEMS.filter(it => {{
      if (state.tab === "open" && it.status_window !== "ABERTO_OU_PRAZO_NOV_DEZ_2026") return false;
      if (state.tab === "hib" && it.axis !== "HIBRIDO_TI_AMBIENTAL") return false;
      if (state.tab === "ti_pj" && !(it.axis === "TI_DADOS" && it.modality === "PJ")) return false;
      if (state.tab === "env_pj" && !(it.axis === "AMBIENTAL_CAATINGA" && it.modality === "PJ")) return false;

      if (state.axis && it.axis !== state.axis) return false;
      if (state.mod && it.modality !== state.mod) return false;
      if (state.year && it.year !== state.year) return false;
      if (state.entity && it.entity !== state.entity) return false;
      if (state.onlyStarred && !starred.has(it.id)) return false;

      if (terms.length) {{
        const hay = `${{it.entity}} ${{it.year}} ${{it.title}} ${{it.filename}} ${{it.snippet}} ${{it.deadline_hint}}`.toLowerCase();
        for (const t of terms) {{
          if (!hay.includes(t)) return false;
        }}
      }}
      return true;
    }});

    list.sort((a, b) => {{
      if (state.sort === "value") {{
        return (b.max_brl_value - a.max_brl_value) || (b.score - a.score);
      }}
      if (state.sort === "year") {{
        return b.year.localeCompare(a.year) || (b.score - a.score);
      }}
      return (b.score - a.score) || b.year.localeCompare(a.year);
    }});
    return list;
  }}

  function axisBadge(ax) {{
    if (ax === "HIBRIDO_TI_AMBIENTAL") return '<span class="badge b-hib">Híbrido TI+Ambiental</span>';
    if (ax === "TI_DADOS") return '<span class="badge b-ti">TI &amp; Dados</span>';
    return '<span class="badge b-env">Ambiental &amp; Caatinga</span>';
  }}

  function modBadge(m) {{
    if (m === "PJ") return '<span class="badge b-pj">PJ</span>';
    if (m === "PF_BOLSA_DTI") return '<span class="badge b-bolsa">Bolsa DTI/PF</span>';
    if (m === "PF_CONSULTORIA") return '<span class="badge b-pf">Consultoria PF</span>';
    return '<span class="badge b-ind">Indefinido</span>';
  }}

  function renderEntitiesTable() {{
    document.getElementById("filterBar").style.display = "none";
    document.getElementById("pagination").innerHTML = "";
    document.getElementById("resultInfo").textContent = `${{ENT_SUM.length}} entidades auditadas`;
    const rowsHtml = ENT_SUM.map(r => `
      <tr>
        <td><strong>${{esc(r.entity)}}</strong></td>
        <td class="num">${{r["2024"]}}</td>
        <td class="num">${{r["2025"]}}</td>
        <td class="num">${{r["2026"]}}</td>
        <td class="num"><strong>${{r.total}}</strong></td>
        <td class="num">${{r.binary_docs}}</td>
        <td class="num">${{r.md_sheets}}</td>
        <td class="num">${{Number(r.size_mb).toFixed(2)}} MB</td>
      </tr>
    `).join("");
    document.getElementById("mainContent").innerHTML = `
      <div style="overflow-x:auto;">
        <table>
          <thead>
            <tr>
              <th>Entidade</th>
              <th class="num">2024</th>
              <th class="num">2025</th>
              <th class="num">2026</th>
              <th class="num">Total</th>
              <th class="num">Binários</th>
              <th class="num">Fichas .md</th>
              <th class="num">Tamanho</th>
            </tr>
          </thead>
          <tbody>${{rowsHtml}}</tbody>
        </table>
      </div>
    `;
  }}

  function render() {{
    if (state.tab === "entities") {{
      renderEntitiesTable();
      return;
    }}
    document.getElementById("filterBar").style.display = "grid";

    const list = getFilteredItems();
    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / state.perPage));
    if (state.page > totalPages) state.page = totalPages;

    const start = (state.page - 1) * state.perPage;
    const slice = list.slice(start, start + state.perPage);

    document.getElementById("resultInfo").textContent =
      total === 0
        ? "0 oportunidades encontradas"
        : `Mostrando ${{start + 1}}–${{Math.min(start + state.perPage, total)}} de ${{total}} oportunidades (página ${{state.page}} de ${{totalPages}})`;

    if (slice.length === 0) {{
      document.getElementById("mainContent").innerHTML =
        '<div class="empty">Nenhum edital corresponde aos filtros atuais. Tente limpar os filtros ou mudar a aba.</div>';
      document.getElementById("pagination").innerHTML = "";
      return;
    }}

    document.getElementById("mainContent").innerHTML = '<div class="cards">' + slice.map(it => {{
      const isStar = starred.has(it.id);
      const openBadge = it.status_window === "ABERTO_OU_PRAZO_NOV_DEZ_2026"
        ? `<span class="badge b-open">Prazo Nov/Dez 2026: ${{esc(it.deadline_hint)}}</span>`
        : (it.deadline_hint ? `<span class="badge b-year">Data: ${{esc(it.deadline_hint)}}</span>` : "");
      const valBadge = it.max_brl_str ? `<span class="badge b-val">${{esc(it.max_brl_str)}}</span>` : "";
      return `
        <div class="card">
          <div class="card-top">
            <div class="badges">
              <span class="badge b-entity">${{esc(it.entity)}}</span>
              <span class="badge b-year">${{esc(it.year)}}</span>
              ${{axisBadge(it.axis)}}
              ${{modBadge(it.modality)}}
              <span class="badge b-year">Score ${{it.score}}</span>
              ${{valBadge}}
              ${{openBadge}}
            </div>
            <button class="star-btn ${{isStar ? "starred" : ""}}" data-star="${{it.id}}">
              ${{isStar ? "★ Salvo" : "☆ Salvar"}}
            </button>
          </div>
          <div class="card-title">${{esc(it.title)}}</div>
          <div class="card-meta">Arquivo: <code>${{esc(it.filename)}}</code></div>
          ${{it.snippet ? `<div class="card-snippet">${{esc(it.snippet)}}...</div>` : ""}}
          <div class="card-actions">
            <a class="action-link primary" href="${{esc(it.file_uri)}}" target="_blank">Abrir Arquivo Local</a>
            ${{it.url ? `<a class="action-link" href="${{esc(it.url)}}" target="_blank" rel="noopener">URL de Origem</a>` : ""}}
          </div>
        </div>
      `;
    }}).join("") + '</div>';

    document.querySelectorAll("[data-star]").forEach(btn => {{
      btn.addEventListener("click", () => {{
        const id = Number(btn.dataset.star);
        if (starred.has(id)) starred.delete(id); else starred.add(id);
        localStorage.setItem(STAR_KEY, JSON.stringify(Array.from(starred)));
        render();
      }});
    }});

    document.getElementById("pagination").innerHTML = totalPages <= 1 ? "" : `
      <button class="btn" id="pgPrev" ${{state.page <= 1 ? "disabled" : ""}}>← Anterior</button>
      <span>Página ${{state.page}} de ${{totalPages}}</span>
      <button class="btn" id="pgNext" ${{state.page >= totalPages ? "disabled" : ""}}>Próxima →</button>
    `;
    const prev = document.getElementById("pgPrev");
    const next = document.getElementById("pgNext");
    if (prev) prev.addEventListener("click", () => {{ state.page--; render(); window.scrollTo(0, 0); }});
    if (next) next.addEventListener("click", () => {{ state.page++; render(); window.scrollTo(0, 0); }});
  }}

  function exportFilteredCSV() {{
    const list = getFilteredItems();
    const cols = ["id","entity","year","axis","modality","status_window","score","max_brl_str","deadline_hint","filename","title","url","path"];
    const csvRows = [cols.join(",")];
    list.forEach(r => {{
      csvRows.push(cols.map(c => `"${{String(r[c] ?? "").replace(/"/g, '""')}}"`).join(","));
    }});
    const blob = new Blob(["\\uFEFF" + csvRows.join("\\n")], {{ type: "text/csv;charset=utf-8;" }});
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `funil_filtrado_${{state.tab}}.csv`;
    a.click();
  }}

  // Bind controls
  document.getElementById("q").addEventListener("input", e => {{ state.q = e.target.value; state.page = 1; render(); }});
  document.getElementById("fAxis").addEventListener("change", e => {{ state.axis = e.target.value; state.page = 1; render(); }});
  document.getElementById("fMod").addEventListener("change", e => {{ state.mod = e.target.value; state.page = 1; render(); }});
  document.getElementById("fYear").addEventListener("change", e => {{ state.year = e.target.value; state.page = 1; render(); }});
  document.getElementById("fEntity").addEventListener("change", e => {{ state.entity = e.target.value; state.page = 1; render(); }});
  document.getElementById("fSort").addEventListener("change", e => {{ state.sort = e.target.value; state.page = 1; render(); }});
  document.getElementById("chkStarred").addEventListener("change", e => {{ state.onlyStarred = e.target.checked; state.page = 1; render(); }});
  document.getElementById("btnCsv").addEventListener("click", exportFilteredCSV);
  document.getElementById("btnReset").addEventListener("click", () => {{
    state.q = ""; state.axis = ""; state.mod = ""; state.year = ""; state.entity = ""; state.sort = "score"; state.onlyStarred = false; state.page = 1;
    document.getElementById("q").value = "";
    document.getElementById("fAxis").value = "";
    document.getElementById("fMod").value = "";
    document.getElementById("fYear").value = "";
    document.getElementById("fEntity").value = "";
    document.getElementById("fSort").value = "score";
    document.getElementById("chkStarred").checked = false;
    render();
  }});

  renderKPIs();
  populateEntities();
  renderTabs();
  render();
}})();
</script>
</body>
</html>
"""
    OUT_HTML.write_text(html_doc, encoding="utf-8")
    print(f"HTML gerado: {OUT_HTML} ({OUT_HTML.stat().st_size / 1024:.1f} KB, {len(items)} itens)")


if __name__ == "__main__":
    main()
