/** Componentes de interface reutilizáveis: toasts, confirmação, badges e tabelas. */
import { escapeHtml } from "./markdown.js";

export const ETAPAS = [
  { id: "triagem", rotulo: "Triagem / Radar", cor: "b-ent" },
  { id: "analisando", rotulo: "Em Análise", cor: "b-ti" },
  { id: "proposta", rotulo: "Em Proposta", cor: "b-hib" },
  { id: "enviada", rotulo: "Enviada", cor: "b-env" },
  { id: "arquivada", rotulo: "Arquivada", cor: "b-muted" },
];

export const PRIORIDADES = {
  1: { rotulo: "Alta", cls: "b-open" },
  2: { rotulo: "Média", cls: "b-val" },
  3: { rotulo: "Baixa", cls: "b-muted" },
};

export function toast(mensagem, tipo = "info") {
  const container = document.getElementById("toastContainer");
  if (!container) return;
  const el = document.createElement("div");
  el.className = `toast toast-${tipo}`;
  el.setAttribute("role", "status");
  el.innerHTML = `
    <span class="toast-msg">${escapeHtml(mensagem)}</span>
    <button type="button" class="toast-close" aria-label="Fechar">×</button>`;
  const fechar = () => el.remove();
  el.querySelector(".toast-close").addEventListener("click", fechar);
  container.appendChild(el);
  setTimeout(fechar, 4200);
}

export function confirmar({
  titulo = "Confirmar ação",
  mensagem = "",
  textoConfirmar = "Confirmar",
  textoCancelar = "Cancelar",
  perigoso = false,
}) {
  const dlg = document.getElementById("confirmModal");
  if (!dlg) return Promise.resolve(false);

  document.getElementById("confirmTitle").textContent = titulo;
  document.getElementById("confirmBody").textContent = mensagem;
  const btnOk = document.getElementById("confirmOk");
  const btnCancel = document.getElementById("confirmCancel");
  btnOk.textContent = textoConfirmar;
  btnCancel.textContent = textoCancelar;
  btnOk.className = `btn ${perigoso ? "btn-danger" : "btn-primary"}`;

  return new Promise((resolve) => {
    let resolvido = false;
    const encerrar = (valor) => {
      if (resolvido) return;
      resolvido = true;
      btnOk.removeEventListener("click", onOk);
      btnCancel.removeEventListener("click", onCancel);
      dlg.removeEventListener("cancel", onCancel);
      if (dlg.open) dlg.close();
      resolve(valor);
    };
    const onOk = () => encerrar(true);
    const onCancel = (ev) => {
      ev?.preventDefault?.();
      encerrar(false);
    };
    btnOk.addEventListener("click", onOk);
    btnCancel.addEventListener("click", onCancel);
    dlg.addEventListener("cancel", onCancel);
    dlg.showModal();
  });
}

export function axisBadge(ax) {
  if (ax === "HIBRIDO_TI_AMBIENTAL") return '<span class="badge b-hib">Híbrido</span>';
  if (ax === "TI_DADOS") return '<span class="badge b-ti">TI/Dados</span>';
  if (ax === "AMBIENTAL_CAATINGA") return '<span class="badge b-env">Ambiental</span>';
  return `<span class="badge b-ent">${escapeHtml(ax || "Outros")}</span>`;
}

export function janelaBadge(w) {
  if (w === "NOVO_RADAR") return '<span class="badge b-open">Novo no radar</span>';
  if (w === "ABERTO_OU_PRAZO_NOV_DEZ_2026") return '<span class="badge b-open">Prazo aberto</span>';
  return "";
}

export function stageBadge(stage) {
  const e = ETAPAS.find((x) => x.id === stage) || ETAPAS[0];
  return `<span class="badge ${e.cor}">${escapeHtml(e.rotulo)}</span>`;
}

export function priorityBadge(priority) {
  const p = PRIORIDADES[Number(priority)] || PRIORIDADES[2];
  return `<span class="badge ${p.cls}">P${Number(priority) || 2} · ${p.rotulo}</span>`;
}

const fmtMoeda = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
  maximumFractionDigits: 0,
});

export function formatarMoeda(valorBrl, valorStr = "") {
  if (valorStr && String(valorStr).trim()) return String(valorStr).trim();
  const n = Number(valorBrl || 0);
  return n > 0 ? fmtMoeda.format(n) : "";
}

export function formatarMoedaTotal(valorBrl) {
  return fmtMoeda.format(Number(valorBrl || 0));
}

export function formatarDataCurta(iso) {
  if (!iso) return "";
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  return String(iso).slice(0, 16);
}

export function extrairPrazoIso(deadlineHint) {
  if (!deadlineHint) return "";
  let maior = "";
  for (const m of String(deadlineHint).matchAll(/\b(\d{2})\/(\d{2})\/(\d{4})\b/g)) {
    const dia = Number(m[1]);
    const mes = Number(m[2]);
    const ano = Number(m[3]);
    if (mes < 1 || mes > 12 || dia < 1 || dia > 31) continue;
    const d = new Date(Date.UTC(ano, mes - 1, dia));
    if (d.getUTCFullYear() !== ano || d.getUTCMonth() !== mes - 1 || d.getUTCDate() !== dia) continue;
    const iso = `${String(ano).padStart(4, "0")}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
    if (iso > maior) maior = iso;
  }
  return maior;
}

export function renderTabelasEdital(tables) {
  if (!Array.isArray(tables) || tables.length === 0) {
    return '<p class="muted-text">Nenhuma tabela estruturada extraída deste documento.</p>';
  }
  return tables
    .map((t, idx) => {
      const rows = Array.isArray(t?.rows) ? t.rows : Array.isArray(t) ? t : [];
      if (!rows.length) return "";
      const temCab = rows.length >= 2;
      const cab = temCab ? rows[0] : null;
      const corpo = temCab ? rows.slice(1) : rows;
      const numCols = Math.max(...rows.map((r) => (Array.isArray(r) ? r.length : 0)), 1);
      const celulas = (row, tag) =>
        Array.from({ length: numCols }, (_, c) => `<${tag}>${escapeHtml(Array.isArray(row) ? (row[c] ?? "") : "")}</${tag}>`).join("");
      const rotuloPagina = t?.page ? `Página ${Number(t.page)}` : `Tabela ${idx + 1}`;
      return `
        <div class="edital-table-block">
          <div class="edital-table-cap">${escapeHtml(rotuloPagina)}</div>
          <div class="md-table-wrap">
            <table>
              ${cab ? `<thead><tr>${celulas(cab, "th")}</tr></thead>` : ""}
              <tbody>${corpo.map((r) => `<tr>${celulas(r, "td")}</tr>`).join("")}</tbody>
            </table>
          </div>
        </div>`;
    })
    .filter(Boolean)
    .join("");
}
