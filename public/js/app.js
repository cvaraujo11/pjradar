/** Orquestração da interface PJRadar (Funil Kanban, Chat SSE, Base FTS5, Radar e Propostas). */
import {
  apiDelete,
  apiGet,
  apiPatch,
  apiPost,
  apiPut,
  carregarPrefs,
  gravarChaveProvedor,
  gravarToken,
  lerChaveProvedor,
  lerToken,
  salvarPrefs,
  streamChat,
} from "./api.js";
import {
  baixarArquivo,
  copiarTexto,
  exportarMarkdown,
  exportarWordDoc,
  imprimirDocumento,
} from "./exportar.js";
import { escapeHtml, renderMarkdown } from "./markdown.js";
import {
  axisBadge,
  confirmar,
  ETAPAS,
  extrairPrazoIso,
  formatarDataCurta,
  formatarMoeda,
  formatarMoedaTotal,
  janelaBadge,
  priorityBadge,
  renderTabelasEdital,
  stageBadge,
  toast,
} from "./ui.js";

const VIEW_META = {
  funil: { title: "Funil de Oportunidades", sub: "Triagem, análise e envio de propostas" },
  chat: { title: "Chat & Gerador de Propostas", sub: "Contexto estruturado no D1 + streaming em tempo real" },
  kb: { title: "Base de Editais (D1/R2)", sub: "Busca FTS5, tabelas extraídas e consulta por entidade" },
  newsletter: { title: "Radar Semanal", sub: "Monitoramento automático dos portais e boletins" },
  proposals: { title: "Propostas Salvas", sub: "Edição e exportação em Markdown, Word (.doc) e PDF" },
};

const prefs = carregarPrefs();
const state = {
  view: "funil",
  provedores: [],
  entities: [],
  funil: { items: [], resumo: null, migracaoPendente: false },
  chatEditais: [],
  selectedEdital: null,
  similarIds: new Set(),
  historico: [],
  streamCtrl: null,
  drawerEdital: null,
  proposals: [],
  selectedProposalId: null,
  editingProposal: false,
  dragEditalId: null,
};

const elProvider = document.getElementById("llmProvider");
const elModel = document.getElementById("llmModel");
const elThinking = document.getElementById("llmThinking");
const elKey = document.getElementById("llmKey");

function chaveAtivaParaLlm() {
  const p = state.provedores.find((x) => x.id === elProvider.value);
  if (!p || !p.exigeChave) return "";
  return (elKey.value || lerChaveProvedor(p.id) || "").trim();
}

// ---- Provedores & Configurações ----
function atualizarUiChaveSettings() {
  const p = state.provedores.find((x) => x.id === elProvider.value);
  const label = document.getElementById("settingsProviderLabel");
  if (!p) {
    label.textContent = "Nenhum provedor selecionado.";
    elKey.value = "";
    elKey.disabled = true;
    return;
  }
  label.textContent = `Provedor ativo: ${p.nome}`;
  elKey.value = lerChaveProvedor(p.id);
  elKey.disabled = !p.exigeChave;
  elKey.placeholder = !p.exigeChave
    ? "Workers AI não precisa de chave"
    : p.configuradoNoServidor
      ? "Chave do servidor ativa (opcional preencher)"
      : "Cole sua chave de API deste provedor";
}

async function atualizarModelosAoVivo(id) {
  const p = state.provedores.find((x) => x.id === id);
  if (!p) return;
  const chave = p.exigeChave ? lerChaveProvedor(id).trim() : "";
  if (p.exigeChave && !p.configuradoNoServidor && !chave) return;
  try {
    const r = await apiGet(`/api/llm/modelos?provedor=${encodeURIComponent(id)}`);
    if (!r.ao_vivo || !r.items?.length || elProvider.value !== id) return;
    const atual = elModel.value;
    const padrao = r.items.includes(p.modeloPadrao) ? p.modeloPadrao : r.items[0];
    elModel.innerHTML = r.items
      .map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}${m === padrao ? " (padrão)" : ""}</option>`)
      .join("");
    elModel.value = r.items.includes(atual) ? atual : padrao;
  } catch {
    /* mantém lista sugerida */
  }
}

function preencherModelos() {
  const p = state.provedores.find((x) => x.id === elProvider.value);
  elModel.innerHTML = (p?.modelos || [])
    .map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}${m === p.modeloPadrao ? " (padrão)" : ""}</option>`)
    .join("");
  const salvo = prefs.modelos?.[elProvider.value];
  elModel.value = salvo && p?.modelos.includes(salvo) ? salvo : p?.modeloPadrao || "";
  atualizarUiChaveSettings();
  atualizarModelosAoVivo(elProvider.value);
}

function preencherProvedores(lista) {
  state.provedores = lista;
  elProvider.innerHTML = lista
    .map((p) => {
      const marca = !p.exigeChave ? " · sem chave" : p.configuradoNoServidor ? " · servidor" : "";
      return `<option value="${escapeHtml(p.id)}">${escapeHtml(p.nome)}${marca}</option>`;
    })
    .join("");
  const prefer =
    prefs.provedor && lista.some((p) => p.id === prefs.provedor)
      ? prefs.provedor
      : (lista.find((p) => p.configuradoNoServidor && p.exigeChave) || lista[0])?.id;
  elProvider.value = prefer || "";
  preencherModelos();
}

elProvider.addEventListener("change", () => {
  preencherModelos();
  prefs.provedor = elProvider.value;
  salvarPrefs(prefs);
});
elModel.addEventListener("change", () => {
  prefs.modelos = { ...(prefs.modelos || {}), [elProvider.value]: elModel.value };
  salvarPrefs(prefs);
});
elThinking.checked = Boolean(prefs.raciocinio);
elThinking.addEventListener("change", () => {
  prefs.raciocinio = elThinking.checked;
  salvarPrefs(prefs);
});

const settingsModal = document.getElementById("settingsModal");
document.getElementById("btnSettings").addEventListener("click", () => {
  atualizarUiChaveSettings();
  document.getElementById("apiTokenInput").value = lerToken();
  settingsModal.showModal();
});
document.getElementById("btnCloseSettings").addEventListener("click", () => settingsModal.close());
document.getElementById("btnToggleKey").addEventListener("click", (ev) => {
  const mostrando = elKey.type === "text";
  elKey.type = mostrando ? "password" : "text";
  ev.currentTarget.textContent = mostrando ? "Mostrar" : "Ocultar";
});
document.getElementById("btnSaveSettings").addEventListener("click", () => {
  prefs.provedor = elProvider.value;
  prefs.modelos = { ...(prefs.modelos || {}), [elProvider.value]: elModel.value };
  prefs.raciocinio = elThinking.checked;
  salvarPrefs(prefs);
  if (!elKey.disabled) {
    gravarChaveProvedor(elProvider.value, elKey.value.trim());
  }
  toast("Preferências de LLM salvas neste navegador.", "ok");
  atualizarModelosAoVivo(elProvider.value);
});
document.getElementById("btnSaveToken").addEventListener("click", async () => {
  gravarToken(document.getElementById("apiTokenInput").value.trim());
  const ok = await iniciar();
  if (ok) {
    settingsModal.close();
    toast("Conectado à API.", "ok");
  }
});
document.getElementById("btnClearToken").addEventListener("click", () => {
  document.getElementById("apiTokenInput").value = "";
  gravarToken("");
  toast("Token removido do navegador.", "info");
});

// ---- Status & Entidades ----
function popularSelectsEntidade(entities) {
  state.entities = entities;
  for (const id of ["funilEntity", "kbEntity"]) {
    const sel = document.getElementById(id);
    const atual = sel.value;
    sel.innerHTML =
      '<option value="">Todas entidades</option>' +
      entities.map((e) => `<option value="${escapeHtml(e)}">${escapeHtml(e)}</option>`).join("");
    if (entities.includes(atual)) sel.value = atual;
  }
}

async function loadStatus() {
  const foot = document.getElementById("sidebarStatus");
  try {
    const h = await apiGet("/api/status");
    preencherProvedores(h.provedores || []);
    if (Array.isArray(h.entities)) popularSelectsEntidade(h.entities);
    document.getElementById("navCountKb").textContent = String(Number(h.d1_editais_count) || 0);
    document.getElementById("navCountProposals").textContent = String(Number(h.proposals_count) || 0);
    const ativos = (h.provedores || []).filter((p) => p.configuradoNoServidor).map((p) => p.nome);
    const quem = h.identidade?.tipo === "access" ? h.identidade.email : h.identidade?.tipo || "ativo";
    foot.innerHTML = `
      <div class="status-ok">API conectada · ${escapeHtml(quem)}</div>
      <div>LLMs: ${escapeHtml(ativos.join(", ") || "Workers AI")}</div>
      <div>Radar: ${h.last_newsletter ? escapeHtml(h.last_newsletter.week_label) : "nenhum"}</div>
    `;
    document.getElementById("settingsStatusText").textContent = `Sessão ativa (${quem}).`;
    return true;
  } catch (e) {
    foot.innerHTML = `<div class="status-err">${escapeHtml(e.message)}</div>`;
    document.getElementById("settingsStatusText").textContent = e.message;
    if (e.status === 401 || e.status === 503) {
      toast("Autenticação necessária: configure o token em Configurações.", "erro");
    }
    return false;
  }
}

// ---- Navegação ----
function fecharMenuMobile() {
  document.getElementById("sidebar").classList.remove("open");
  document.getElementById("sidebarBackdrop").classList.remove("open");
}

function abrirView(view) {
  if (!VIEW_META[view]) return;
  state.view = view;
  document.querySelectorAll(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  document.querySelectorAll(".view-pane").forEach((p) => p.classList.toggle("active", p.id === `view-${view}`));
  document.getElementById("viewTitle").textContent = VIEW_META[view].title;
  document.getElementById("viewSub").textContent = VIEW_META[view].sub;
  fecharMenuMobile();

  const onErr = (e) => toast(e.message, "erro");
  if (view === "funil") loadFunil().catch(onErr);
  if (view === "chat" && state.chatEditais.length === 0) loadChatEditais().catch(onErr);
  if (view === "kb") loadKb().catch(onErr);
  if (view === "newsletter") loadNewsletters().catch(onErr);
  if (view === "proposals") loadProposals().catch(onErr);
}

document.querySelectorAll(".nav-item").forEach((btn) => {
  btn.addEventListener("click", () => abrirView(btn.dataset.view));
});
document.getElementById("btnMenuMobile").addEventListener("click", () => {
  document.getElementById("sidebar").classList.toggle("open");
  document.getElementById("sidebarBackdrop").classList.toggle("open");
});
document.getElementById("sidebarBackdrop").addEventListener("click", fecharMenuMobile);

// ---- Drawer Lateral de Edital ----
const drawer = document.getElementById("editalDrawer");
const drawerBackdrop = document.getElementById("drawerBackdrop");

function fecharDrawer() {
  drawer.classList.remove("open");
  drawer.setAttribute("aria-hidden", "true");
  drawerBackdrop.hidden = true;
}
document.getElementById("btnDrawerClose").addEventListener("click", fecharDrawer);
drawerBackdrop.addEventListener("click", fecharDrawer);

async function abrirDrawerEdital(id) {
  const d = await apiGet(`/api/editais/${id}`);
  const ed = d.edital;
  state.drawerEdital = ed;

  document.getElementById("drawerBadges").innerHTML = `
    <span class="badge b-ent">${escapeHtml(ed.entity)} · ${escapeHtml(ed.year)}</span>
    ${axisBadge(ed.axis)}
    <span class="badge b-pj">${escapeHtml(ed.modality)}</span>
    ${janelaBadge(ed.status_window)}
    ${stageBadge(ed.pipeline_stage || "triagem")}
  `;
  document.getElementById("drawerTitle").textContent = ed.title;
  const valor = formatarMoeda(ed.max_value_brl, ed.max_value_str);
  document.getElementById("drawerMeta").innerHTML =
    (valor ? `Valor: <strong>${escapeHtml(valor)}</strong>` : "Valor: N/I") +
    (ed.deadline_hint ? ` · Prazo no texto: <strong>${escapeHtml(ed.deadline_hint)}</strong>` : "") +
    (ed.source_url
      ? ` · <a href="${escapeHtml(ed.source_url)}" target="_blank" rel="noopener noreferrer">abrir fonte</a>`
      : "");

  document.getElementById("drawerStage").value = ed.pipeline_stage || "triagem";
  document.getElementById("drawerPriority").value = String(ed.pipeline_priority || 2);
  document.getElementById("drawerDeadline").value = ed.pipeline_deadline || "";
  document.getElementById("drawerNotes").value = ed.pipeline_notes || "";

  const sugestao = extrairPrazoIso(ed.deadline_hint || "");
  const btnSugerir = document.getElementById("btnDrawerSuggestDeadline");
  if (sugestao && sugestao !== ed.pipeline_deadline) {
    btnSugerir.style.display = "inline-flex";
    btnSugerir.textContent = `Usar ${formatarDataCurta(sugestao)}`;
    btnSugerir.onclick = () => {
      document.getElementById("drawerDeadline").value = sugestao;
      btnSugerir.style.display = "none";
    };
  } else {
    btnSugerir.style.display = "none";
  }

  document.getElementById("drawerBody").innerHTML = `
    <h4>Objeto Extraído</h4>
    <div class="section-box">${escapeHtml(ed.objeto || "Não extraído")}</div>
    <h4>Habilitação &amp; Qualificação</h4>
    <div class="section-box">${escapeHtml(ed.habilitacao || "Não extraído")}</div>
    <h4>Critérios / Barema</h4>
    <div class="section-box">${escapeHtml(ed.criterios || "Não extraído")}</div>
    <h4>Tabelas Extraídas</h4>
    ${renderTabelasEdital(ed.tables)}
    <details style="margin-top:12px;">
      <summary style="cursor:pointer; font-size:0.84rem; font-weight:600;">Prévia do texto completo / JSON</summary>
      <pre class="json-box">${escapeHtml(JSON.stringify(ed, null, 2).slice(0, 8000))}</pre>
    </details>
  `;

  drawerBackdrop.hidden = false;
  drawer.classList.add("open");
  drawer.setAttribute("aria-hidden", "false");
}

document.getElementById("btnDrawerChat").addEventListener("click", async () => {
  if (!state.drawerEdital) return;
  const id = state.drawerEdital.id;
  fecharDrawer();
  abrirView("chat");
  await selectChatEdital(id);
});

document.getElementById("btnDrawerJson").addEventListener("click", () => {
  const ed = state.drawerEdital;
  if (!ed) return;
  baixarArquivo(`${ed.entity}_${ed.year}_${ed.id}.json`, JSON.stringify(ed, null, 2), "application/json");
});

document.getElementById("drawerPipelineForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  if (!state.drawerEdital) return;
  const btn = document.getElementById("btnDrawerSavePipeline");
  btn.disabled = true;
  try {
    const payload = {
      stage: document.getElementById("drawerStage").value,
      priority: Number(document.getElementById("drawerPriority").value),
      deadline_date: document.getElementById("drawerDeadline").value,
      notes: document.getElementById("drawerNotes").value,
    };
    const r = await apiPut(`/api/editais/${state.drawerEdital.id}/pipeline`, payload);
    state.drawerEdital.pipeline_stage = r.pipeline.stage;
    state.drawerEdital.pipeline_priority = r.pipeline.priority;
    state.drawerEdital.pipeline_deadline = r.pipeline.deadline_date;
    state.drawerEdital.pipeline_notes = r.pipeline.notes;
    if (state.selectedEdital?.id === state.drawerEdital.id) {
      Object.assign(state.selectedEdital, state.drawerEdital);
    }
    toast("Acompanhamento salvo no D1.", "ok");
    if (state.view === "funil") await loadFunil({ silencioso: true });
    if (state.view === "kb") await loadKb();
  } catch (e) {
    toast(e.message, "erro");
  } finally {
    btn.disabled = false;
  }
});

// ---- Visão 1: Funil Kanban ----
function renderKpis(resumo) {
  const box = document.getElementById("funilKpis");
  if (!resumo) return;
  const ativos =
    (resumo.contagens.analisando || 0) +
    (resumo.contagens.proposta || 0) +
    (resumo.contagens.enviada || 0);
  document.getElementById("navCountFunil").textContent = String(ativos);
  document.getElementById("navCountKb").textContent = String(resumo.totalEditais || 0);
  document.getElementById("navCountProposals").textContent = String(resumo.totalPropostas || 0);

  box.innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label">Editais na Base</div>
      <div class="kpi-val">${Number(resumo.totalEditais || 0)}</div>
      <div class="kpi-sub">${Number(resumo.contagens.triagem || 0)} em triagem</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Em Andamento</div>
      <div class="kpi-val">${ativos}</div>
      <div class="kpi-sub">${resumo.contagens.analisando || 0} análise · ${resumo.contagens.proposta || 0} proposta · ${resumo.contagens.enviada || 0} enviada</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Valor Mapeado</div>
      <div class="kpi-val">${escapeHtml(formatarMoedaTotal(resumo.valorEmAndamentoBrl || 0))}</div>
      <div class="kpi-sub">Soma nos editais ativos</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Propostas Salvas</div>
      <div class="kpi-val">${Number(resumo.totalPropostas || 0)}</div>
      <div class="kpi-sub">${resumo.contagens.arquivada || 0} arquivada(s)</div>
    </div>
  `;
}

async function moverEtapaFunil(editalId, novaEtapa) {
  const item = state.funil.items.find((x) => x.id === editalId);
  const anterior = item?.pipeline_stage;
  if (item && anterior === novaEtapa) return;
  if (item) {
    item.pipeline_stage = novaEtapa;
    renderKanban();
  }
  try {
    await apiPut(`/api/editais/${editalId}/pipeline`, { stage: novaEtapa });
    await loadFunil({ silencioso: true });
    toast("Etapa atualizada.", "ok");
  } catch (e) {
    if (item && anterior) {
      item.pipeline_stage = anterior;
      renderKanban();
    }
    toast(e.message, "erro");
  }
}

function renderKanban() {
  const board = document.getElementById("kanbanBoard");
  const mostrarArquivadas = document.getElementById("chkShowArchived").checked;
  const etapasVisiveis = mostrarArquivadas ? ETAPAS : ETAPAS.filter((e) => e.id !== "arquivada");
  const contagens = state.funil.resumo?.contagens || {};

  board.innerHTML = etapasVisiveis
    .map((etapa) => {
      const cards = state.funil.items.filter((it) => (it.pipeline_stage || "triagem") === etapa.id);
      const totalCol = contagens[etapa.id] ?? cards.length;
      return `
      <div class="kanban-col" data-stage="${etapa.id}">
        <div class="kanban-col-head">
          <span>${escapeHtml(etapa.rotulo)}</span>
          <span class="badge ${etapa.cor}">${Number(totalCol)}</span>
        </div>
        <div class="kanban-col-body">
          ${
            cards
              .map((it) => {
                const valor = formatarMoeda(it.max_value_brl, it.max_value_str);
                const prazo = it.pipeline_deadline
                  ? `Prazo: ${formatarDataCurta(it.pipeline_deadline)}`
                  : it.deadline_hint
                    ? it.deadline_hint.slice(0, 32)
                    : "";
                return `
              <article class="kanban-card" draggable="true" data-card-id="${Number(it.id)}">
                <div class="badges-row">
                  <span class="badge b-ent">${escapeHtml(it.entity)} · ${escapeHtml(it.year)}</span>
                  ${axisBadge(it.axis)}
                  <span class="badge b-pj">${escapeHtml(it.modality)}</span>
                  ${it.pipeline_explicit ? priorityBadge(it.pipeline_priority) : ""}
                </div>
                <div class="kanban-card-title" data-open-drawer="${Number(it.id)}" tabindex="0" role="button">${escapeHtml(it.title)}</div>
                <div class="kanban-card-meta">
                  ${valor ? `<span class="badge b-val">${escapeHtml(valor)}</span>` : ""}
                  ${prazo ? `<span>${escapeHtml(prazo)}</span>` : ""}
                  ${it.pipeline_notes ? '<span title="Contém notas">Notas ✓</span>' : ""}
                </div>
                <div class="kanban-card-foot">
                  <select class="stage-select" data-move-id="${Number(it.id)}" aria-label="Mover etapa">
                    ${ETAPAS.map(
                      (op) =>
                        `<option value="${op.id}"${op.id === (it.pipeline_stage || "triagem") ? " selected" : ""}>${escapeHtml(op.rotulo)}</option>`
                    ).join("")}
                  </select>
                  <button type="button" class="btn btn-sm" data-open-drawer="${Number(it.id)}">Abrir</button>
                </div>
              </article>`;
              })
              .join("") || '<p class="muted-text" style="text-align:center; padding:18px 8px;">Solte um edital aqui</p>'
          }
        </div>
      </div>`;
    })
    .join("");

  board.querySelectorAll("[data-open-drawer]").forEach((el) => {
    const abrir = () => abrirDrawerEdital(Number(el.dataset.openDrawer)).catch((e) => toast(e.message, "erro"));
    el.addEventListener("click", abrir);
    if (el.tagName !== "BUTTON") {
      el.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") abrir();
      });
    }
  });

  board.querySelectorAll("[data-move-id]").forEach((sel) => {
    sel.addEventListener("change", () => moverEtapaFunil(Number(sel.dataset.moveId), sel.value));
  });

  board.querySelectorAll(".kanban-card").forEach((card) => {
    card.addEventListener("dragstart", (ev) => {
      state.dragEditalId = Number(card.dataset.cardId);
      card.classList.add("dragging");
      ev.dataTransfer?.setData("text/plain", String(state.dragEditalId));
    });
    card.addEventListener("dragend", () => {
      card.classList.remove("dragging");
      state.dragEditalId = null;
    });
  });

  board.querySelectorAll(".kanban-col").forEach((col) => {
    col.addEventListener("dragover", (ev) => {
      ev.preventDefault();
      col.classList.add("drag-over");
    });
    col.addEventListener("dragleave", () => col.classList.remove("drag-over"));
    col.addEventListener("drop", (ev) => {
      ev.preventDefault();
      col.classList.remove("drag-over");
      const rawId = ev.dataTransfer?.getData("text/plain");
      const id = Number(rawId || state.dragEditalId);
      if (id) moverEtapaFunil(id, col.dataset.stage);
    });
  });
}

async function loadFunil({ silencioso = false } = {}) {
  const params = new URLSearchParams({
    q: document.getElementById("funilSearch").value.trim(),
    axis: document.getElementById("funilAxis").value,
    modality: document.getElementById("funilMod").value,
    entity: document.getElementById("funilEntity").value,
  });
  const res = await apiGet(`/api/funil?${params.toString()}`);
  state.funil = res;
  if (Array.isArray(res.entities)) popularSelectsEntidade(res.entities);

  const alertEl = document.getElementById("funilMigrationAlert");
  if (res.migracaoPendente) {
    alertEl.style.display = "block";
    alertEl.innerHTML =
      "Tabela <code>pipeline</code> ainda não existe neste banco. Rode <code>npm run db:remote:0004</code> (ou <code>npx wrangler d1 execute pjradar-db --local --file=migrations/0004_funil.sql</code>) para habilitar movimentação no Kanban.";
  } else {
    alertEl.style.display = "none";
  }

  renderKpis(res.resumo);
  if (!silencioso || state.view === "funil") renderKanban();
}

let funilTimer = null;
document.getElementById("funilSearch").addEventListener("input", () => {
  clearTimeout(funilTimer);
  funilTimer = setTimeout(() => loadFunil().catch((e) => toast(e.message, "erro")), 260);
});
for (const id of ["funilAxis", "funilMod", "funilEntity"]) {
  document.getElementById(id).addEventListener("change", () => loadFunil().catch((e) => toast(e.message, "erro")));
}
document.getElementById("chkShowArchived").addEventListener("change", renderKanban);
document.getElementById("btnFunilRefresh").addEventListener("click", () => loadFunil().catch((e) => toast(e.message, "erro")));

// ---- Visão 2: Chat com Streaming ----
async function loadChatEditais(q = "") {
  const res = await apiGet(`/api/editais?limit=80&q=${encodeURIComponent(q)}`);
  state.chatEditais = res.items || [];
  const el = document.getElementById("chatEditalList");
  el.innerHTML =
    state.chatEditais
      .map(
        (it) => `
      <div class="edital-item ${state.selectedEdital?.id === it.id ? "selected" : ""}" data-eid="${Number(it.id)}" tabindex="0" role="button">
        <div class="badges-row">
          <span class="badge b-ent">${escapeHtml(it.entity)} · ${escapeHtml(it.year)}</span>
          ${axisBadge(it.axis)}
          <span class="badge b-pj">${escapeHtml(it.modality)}</span>
          ${janelaBadge(it.status_window)}
        </div>
        <div class="edital-item-title">${escapeHtml(it.title)}</div>
      </div>`
      )
      .join("") || '<p class="muted-text">Nenhum edital encontrado.</p>';

  el.querySelectorAll("[data-eid]").forEach((node) => {
    const abrir = () => selectChatEdital(Number(node.dataset.eid)).catch((e) => toast(e.message, "erro"));
    node.addEventListener("click", abrir);
    node.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") abrir();
    });
  });
}

function tituloExportacaoChat() {
  return state.selectedEdital
    ? `Proposta — ${state.selectedEdital.entity} — ${state.selectedEdital.title}`
    : "Resposta PJRadar";
}

function metaExportacaoChat(turno) {
  return {
    entidade: state.selectedEdital ? `${state.selectedEdital.entity} (${state.selectedEdital.year})` : "Consulta livre",
    modelo: turno.modelo || "",
    data: new Date().toLocaleDateString("pt-BR"),
  };
}

function novaConversa() {
  if (state.streamCtrl) {
    state.streamCtrl.abort();
    state.streamCtrl = null;
  }
  state.historico = [];
  renderConversa();
}

function renderConversa() {
  const out = document.getElementById("chatOutput");
  if (state.historico.length === 0) {
    out.innerHTML =
      '<div class="chat-empty">Selecione um edital à esquerda para carregar o contexto estruturado e os similares do D1, ou escreva seu pedido abaixo.</div>';
    return;
  }

  out.innerHTML = state.historico
    .map((t, idx) => {
      if (t.role === "user") {
        return `
          <div class="turno user">
            <div class="turno-head"><span class="turno-quem">Você</span></div>
            <div class="turno-corpo">${escapeHtml(t.content)}</div>
          </div>`;
      }
      if (t.erro) {
        return `
          <div class="turno erro">
            <div class="turno-head"><span class="turno-quem">Erro</span></div>
            <div class="turno-corpo">${escapeHtml(t.content)}</div>
          </div>`;
      }
      const acoes = !t.streaming && t.content
        ? `<div class="turno-actions">
             <button type="button" class="btn btn-sm" data-chat-copy="${idx}">Copiar Markdown</button>
             <button type="button" class="btn btn-sm" data-chat-md="${idx}">.md</button>
             <button type="button" class="btn btn-sm" data-chat-doc="${idx}">Word (.doc)</button>
             <button type="button" class="btn btn-sm" data-chat-print="${idx}">PDF / Imprimir</button>
           </div>`
        : "";
      return `
        <div class="turno assistant" data-turno-idx="${idx}">
          <div class="turno-head">
            <span class="turno-quem">${escapeHtml(t.modelo || "Assistente")}</span>
            ${t.streaming ? `<span class="turno-status">${escapeHtml(t.statusMsg || "Gerando...")}</span>` : ""}
          </div>
          <div class="turno-corpo">
            <div class="md-body${t.streaming ? " streaming-cursor" : ""}">${renderMarkdown(t.content || "")}</div>
            ${acoes}
          </div>
        </div>`;
    })
    .join("");

  out.querySelectorAll("[data-chat-copy]").forEach((b) =>
    b.addEventListener("click", async () => {
      const t = state.historico[Number(b.dataset.chatCopy)];
      if (t) {
        await copiarTexto(t.content);
        toast("Markdown copiado.", "ok");
      }
    })
  );
  out.querySelectorAll("[data-chat-md]").forEach((b) =>
    b.addEventListener("click", () => {
      const t = state.historico[Number(b.dataset.chatMd)];
      if (t) exportarMarkdown(tituloExportacaoChat(), t.content);
    })
  );
  out.querySelectorAll("[data-chat-doc]").forEach((b) =>
    b.addEventListener("click", () => {
      const t = state.historico[Number(b.dataset.chatDoc)];
      if (t) exportarWordDoc(tituloExportacaoChat(), t.content, metaExportacaoChat(t));
    })
  );
  out.querySelectorAll("[data-chat-print]").forEach((b) =>
    b.addEventListener("click", () => {
      const t = state.historico[Number(b.dataset.chatPrint)];
      if (t) imprimirDocumento(tituloExportacaoChat(), t.content, metaExportacaoChat(t));
    })
  );

  out.scrollTop = out.scrollHeight;
}

async function selectChatEdital(id) {
  const data = await apiGet(`/api/editais/${id}`);
  if (state.selectedEdital?.id !== data.edital.id) novaConversa();
  state.selectedEdital = data.edital;
  state.similarIds = new Set((data.similar || []).map((s) => s.id));

  document.getElementById("selectedTitle").textContent = `[${data.edital.entity} · ${data.edital.year}] ${data.edital.title}`;
  const valor = formatarMoeda(data.edital.max_value_brl, data.edital.max_value_str);
  document.getElementById("selectedMeta").innerHTML =
    `Eixo: <strong>${escapeHtml(data.edital.axis)}</strong> | Modalidade: <strong>${escapeHtml(data.edital.modality)}</strong>` +
    (valor ? ` | Valor: <strong>${escapeHtml(valor)}</strong>` : "") +
    (data.edital.deadline_hint ? ` | Prazo: <strong>${escapeHtml(data.edital.deadline_hint)}</strong>` : "") +
    (data.edital.source_url
      ? ` | <a href="${escapeHtml(data.edital.source_url)}" target="_blank" rel="noopener noreferrer">fonte original</a>`
      : "");

  const btnDrawer = document.getElementById("btnOpenSelectedDrawer");
  btnDrawer.style.display = "inline-flex";
  btnDrawer.onclick = () => abrirDrawerEdital(data.edital.id).catch((e) => toast(e.message, "erro"));

  const simBox = document.getElementById("similarBox");
  const simList = document.getElementById("similarList");
  if (data.similar && data.similar.length) {
    simBox.style.display = "block";
    simList.innerHTML = data.similar
      .map(
        (s) => `
      <label class="sim-check">
        <input type="checkbox" class="sim-chk" value="${Number(s.id)}" checked />
        <div>
          <strong>[${escapeHtml(s.entity)} · ${escapeHtml(s.year)}]</strong> ${escapeHtml(s.title)}
          ${s.max_value_str ? `<span class="badge b-val">${escapeHtml(s.max_value_str)}</span>` : ""}
        </div>
      </label>`
      )
      .join("");
    simList.querySelectorAll(".sim-chk").forEach((chk) => {
      chk.addEventListener("change", () => {
        const sid = Number(chk.value);
        if (chk.checked) state.similarIds.add(sid);
        else state.similarIds.delete(sid);
      });
    });
  } else {
    simBox.style.display = "none";
  }

  await loadChatEditais(document.getElementById("chatSearch").value);
}

async function sendChat(customMsg) {
  if (state.streamCtrl) return;
  const input = document.getElementById("chatInput");
  const msg = (customMsg || input.value).trim();
  if (!msg) return;
  if (!customMsg) input.value = "";

  const btnSend = document.getElementById("btnSendChat");
  const btnStop = document.getElementById("btnStopChat");
  const badge = document.getElementById("modelBadge");
  btnSend.disabled = true;
  btnStop.style.display = "inline-flex";

  const historicoAnterior = state.historico
    .filter((t) => !t.erro && !t.streaming && t.content)
    .map(({ role, content }) => ({ role, content }));

  state.historico.push({ role: "user", content: msg });
  const turnoAssistente = {
    role: "assistant",
    content: "",
    modelo: `${elProvider.value}:${elModel.value}`,
    streaming: true,
    statusMsg: "Conectando ao provedor...",
  };
  state.historico.push(turnoAssistente);
  const idxTurno = state.historico.length - 1;
  renderConversa();

  const ctrl = new AbortController();
  state.streamCtrl = ctrl;
  let rafId = 0;

  const atualizarCorpoStreaming = () => {
    rafId = 0;
    const out = document.getElementById("chatOutput");
    const pertoDoFim = out.scrollHeight - out.scrollTop - out.clientHeight < 120;
    const turnoEl = out.querySelector(`[data-turno-idx="${idxTurno}"]`);
    const mdEl = turnoEl?.querySelector(".md-body");
    const statusEl = turnoEl?.querySelector(".turno-status");
    if (mdEl) mdEl.innerHTML = renderMarkdown(turnoAssistente.content);
    if (statusEl) statusEl.textContent = turnoAssistente.statusMsg || "";
    if (pertoDoFim) out.scrollTop = out.scrollHeight;
  };

  const agendarRender = () => {
    if (!rafId) rafId = requestAnimationFrame(atualizarCorpoStreaming);
  };

  try {
    await streamChat(
      {
        message: msg,
        historico: historicoAnterior,
        targetEditalId: state.selectedEdital ? state.selectedEdital.id : null,
        similarEditalIds: Array.from(state.similarIds),
        provedor: elProvider.value,
        modelo: elModel.value,
        raciocinio: elThinking.checked,
        saveAsProposal: document.getElementById("chkSaveProposal").checked,
      },
      {
        apiKey: chaveAtivaParaLlm(),
        signal: ctrl.signal,
        onStatus(info) {
          turnoAssistente.modelo = `${info.provedor}:${info.modelo || ""}`;
          turnoAssistente.statusMsg = `Gerando com ${info.nome}...`;
          badge.textContent = `${info.nome} · gerando`;
          agendarRender();
        },
        onDelta(texto) {
          turnoAssistente.content += texto;
          agendarRender();
        },
        onDone(data) {
          turnoAssistente.content = data.reply;
          turnoAssistente.modelo = data.modelUsed;
          turnoAssistente.streaming = false;
          const desvio = (data.tentativas || []).filter((t) => !t.ok);
          badge.textContent = `${data.modelUsed}${desvio.length ? ` (após ${desvio.length} falha(s))` : ""}${data.proposalId ? " · Salvo #" + data.proposalId : ""}`;
          badge.title = (data.tentativas || [])
            .map((t) => `${t.provedor}: ${t.ok ? "ok" : t.erro} (${t.ms} ms)`)
            .join("\n");
          if (data.proposalId) {
            const cEl = document.getElementById("navCountProposals");
            cEl.textContent = String((Number(cEl.textContent) || 0) + 1);
            toast(`Proposta #${data.proposalId} salva no D1.`, "ok");
          }
        },
        onError(err) {
          const detalhes = (err.tentativas || []).map((t) => `- ${t.provedor}: ${t.erro}`).join("\n");
          const msgErro = (err.error || "Erro ao gerar resposta.") + (detalhes ? `\n${detalhes}` : "");
          if (turnoAssistente.content) {
            turnoAssistente.streaming = false;
            state.historico.push({ role: "assistant", erro: true, content: msgErro });
          } else {
            turnoAssistente.streaming = false;
            turnoAssistente.erro = true;
            turnoAssistente.content = msgErro;
          }
          badge.textContent = "Falha na geração";
        },
      }
    );
  } catch (e) {
    if (e.name === "AbortError") {
      if (turnoAssistente.content.trim()) {
        turnoAssistente.streaming = false;
      } else {
        state.historico.splice(idxTurno, 1);
      }
      badge.textContent = "Interrompido";
      toast("Geração interrompida.", "info");
    } else {
      const detalhes = (e.data?.tentativas || []).map((t) => `- ${t.provedor}: ${t.erro}`).join("\n");
      turnoAssistente.streaming = false;
      turnoAssistente.erro = true;
      turnoAssistente.content = e.message + (detalhes ? `\n${detalhes}` : "");
      badge.textContent = "Erro";
    }
  } finally {
    if (rafId) cancelAnimationFrame(rafId);
    state.streamCtrl = null;
    btnSend.disabled = false;
    btnStop.style.display = "none";
    renderConversa();
  }
}

document.getElementById("btnStopChat").addEventListener("click", () => state.streamCtrl?.abort());
document.querySelectorAll(".quick-prompts [data-prompt]").forEach((b) => {
  b.addEventListener("click", () => sendChat(b.dataset.prompt));
});
document.getElementById("btnSendChat").addEventListener("click", () => sendChat());
document.getElementById("chatInput").addEventListener("keydown", (ev) => {
  if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) sendChat();
});
document.getElementById("btnNewChat").addEventListener("click", novaConversa);

let searchTimer = null;
document.getElementById("chatSearch").addEventListener("input", (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadChatEditais(e.target.value).catch((err) => toast(err.message, "erro")), 250);
});

// ---- Visão 3: Base de Editais ----
async function loadKb() {
  const params = new URLSearchParams({
    limit: "100",
    q: document.getElementById("kbSearch").value.trim(),
    axis: document.getElementById("kbAxis").value,
    modality: document.getElementById("kbMod").value,
    year: document.getElementById("kbYear").value,
    entity: document.getElementById("kbEntity").value,
    stage: document.getElementById("kbStage").value,
  });
  const res = await apiGet(`/api/editais?${params.toString()}`);
  const items = res.items || [];
  document.getElementById("kbCount").textContent = `${items.length} edital(is) encontrado(s) no D1`;
  const listEl = document.getElementById("kbList");

  listEl.innerHTML =
    items
      .map((it) => {
        const valor = formatarMoeda(it.max_value_brl, it.max_value_str);
        return `
      <div class="edital-item" data-kbid="${Number(it.id)}" tabindex="0" role="button">
        <div class="badges-row">
          <span class="badge b-ent">${escapeHtml(it.entity)} · ${escapeHtml(it.year)}</span>
          ${axisBadge(it.axis)}
          <span class="badge b-pj">${escapeHtml(it.modality)}</span>
          ${janelaBadge(it.status_window)}
          ${stageBadge(it.pipeline_stage || "triagem")}
          ${valor ? `<span class="badge b-val">${escapeHtml(valor)}</span>` : ""}
        </div>
        <div class="edital-item-title">${escapeHtml(it.title)}</div>
      </div>`;
      })
      .join("") || '<p class="muted-text">Nenhum edital encontrado com estes filtros.</p>';

  listEl.querySelectorAll("[data-kbid]").forEach((n) => {
    const abrir = async () => {
      listEl.querySelectorAll(".edital-item").forEach((x) => x.classList.remove("selected"));
      n.classList.add("selected");
      const d = await apiGet(`/api/editais/${n.dataset.kbid}`);
      const ed = d.edital;
      const det = document.getElementById("kbDetail");
      const valor = formatarMoeda(ed.max_value_brl, ed.max_value_str);
      det.innerHTML = `
        <div class="badges-row" style="margin-bottom:6px;">
          <span class="badge b-ent">${escapeHtml(ed.entity)} · ${escapeHtml(ed.year)}</span>
          ${axisBadge(ed.axis)}
          <span class="badge b-pj">${escapeHtml(ed.modality)}</span>
          ${stageBadge(ed.pipeline_stage || "triagem")}
        </div>
        <h3 style="margin:0 0 6px;">${escapeHtml(ed.title)}</h3>
        <p class="meta-line" style="margin-bottom:10px;">
          <strong>Arquivo:</strong> <code>${escapeHtml(ed.filename)}</code> ·
          <strong>Valor:</strong> ${escapeHtml(valor || "N/I")} ·
          <strong>Prazo:</strong> ${escapeHtml(ed.deadline_hint || "N/I")}
          ${ed.source_url ? ` · <a href="${escapeHtml(ed.source_url)}" target="_blank" rel="noopener noreferrer">fonte original</a>` : ""}
        </p>
        <div class="btn-group" style="margin-bottom:12px;">
          <select id="kbQuickStage" class="stage-select" aria-label="Mover etapa no funil">
            ${ETAPAS.map(
              (op) => `<option value="${op.id}"${op.id === (ed.pipeline_stage || "triagem") ? " selected" : ""}>Etapa: ${escapeHtml(op.rotulo)}</option>`
            ).join("")}
          </select>
          <button type="button" class="btn btn-primary btn-sm" id="btnSendToChat">Abrir no Chat</button>
          <button type="button" class="btn btn-sm" id="btnKbDrawer">Editar no Funil</button>
          <button type="button" class="btn btn-sm" id="btnDlJson">Baixar .json</button>
        </div>
        <h4>Objeto Extraído</h4>
        <div class="section-box">${escapeHtml(ed.objeto || "Não extraído")}</div>
        <h4>Habilitação &amp; Qualificação</h4>
        <div class="section-box">${escapeHtml(ed.habilitacao || "Não extraído")}</div>
        <h4>Critérios / Barema</h4>
        <div class="section-box">${escapeHtml(ed.criterios || "Não extraído")}</div>
        <h4>Tabelas Extraídas</h4>
        ${renderTabelasEdital(ed.tables)}
        <details style="margin-top:10px;">
          <summary style="cursor:pointer; font-size:0.84rem; font-weight:600;">JSON Completo (prévia)</summary>
          <pre class="json-box">${escapeHtml(JSON.stringify(ed, null, 2).slice(0, 8000))}</pre>
        </details>
      `;

      document.getElementById("kbQuickStage").addEventListener("change", async (ev) => {
        try {
          await apiPut(`/api/editais/${ed.id}/pipeline`, { stage: ev.target.value });
          toast("Etapa atualizada no funil.", "ok");
          loadKb().catch(() => {});
        } catch (err) {
          toast(err.message, "erro");
        }
      });
      document.getElementById("btnKbDrawer").addEventListener("click", () => abrirDrawerEdital(ed.id));
      document.getElementById("btnDlJson").addEventListener("click", () => {
        baixarArquivo(`${ed.entity}_${ed.year}_${ed.id}.json`, JSON.stringify(ed, null, 2), "application/json");
      });
      document.getElementById("btnSendToChat").addEventListener("click", async () => {
        abrirView("chat");
        await selectChatEdital(ed.id);
      });
    };
    n.addEventListener("click", () => abrir().catch((e) => toast(e.message, "erro")));
    n.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") abrir().catch((e) => toast(e.message, "erro"));
    });
  });
}

document.getElementById("btnKbSearch").addEventListener("click", () => loadKb().catch((e) => toast(e.message, "erro")));
document.getElementById("kbSearch").addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") loadKb().catch((e) => toast(e.message, "erro"));
});
for (const id of ["kbAxis", "kbMod", "kbYear", "kbEntity", "kbStage"]) {
  document.getElementById(id).addEventListener("change", () => loadKb().catch((e) => toast(e.message, "erro")));
}

// ---- Visão 4: Radar Semanal ----
async function loadNewsletters() {
  const res = await apiGet("/api/newsletter");
  const items = res.items || [];
  const box = document.getElementById("newsletterList");
  box.innerHTML =
    items
      .map((nl, idx) => {
        let fontes = [];
        try {
          fontes = JSON.parse(nl.sources_json || "[]");
        } catch {
          fontes = [];
        }
        const fontesHtml = fontes.length
          ? `<div class="badges-row" style="margin-bottom:10px;">${fontes
              .map(
                (f) =>
                  `<span class="badge ${f.ok ? "b-env" : "b-open"}" title="${escapeHtml(f.erro || `${f.itens} itens em ${f.ms} ms`)}">${escapeHtml(f.entidade)} ${f.ok ? "✓" : "✗"}</span>`
              )
              .join("")}</div>`
          : "";
        return `
      <article class="nl-card">
        <div class="nl-card-head">
          <div>
            <strong>Edição ${escapeHtml(nl.week_label)}</strong>
            <span class="badge b-ent" style="margin-left:6px;">Novidades: ${Number(nl.new_count) || 0} · ${escapeHtml(formatarDataCurta(nl.created_at))}</span>
          </div>
          <div class="btn-group">
            <button type="button" class="btn btn-sm" data-nl-md="${idx}">.md</button>
            <button type="button" class="btn btn-sm" data-nl-doc="${idx}">Word (.doc)</button>
            <button type="button" class="btn btn-sm" data-nl-print="${idx}">PDF / Imprimir</button>
          </div>
        </div>
        ${fontesHtml}
        <div class="md-body">${renderMarkdown(nl.digest_markdown || "")}</div>
      </article>`;
      })
      .join("") || '<p class="muted-text">Nenhuma edição gerada ainda.</p>';

  box.querySelectorAll("[data-nl-md]").forEach((b) =>
    b.addEventListener("click", () => {
      const nl = items[Number(b.dataset.nlMd)];
      if (nl) exportarMarkdown(`Boletim_${nl.week_label}`, nl.digest_markdown);
    })
  );
  box.querySelectorAll("[data-nl-doc]").forEach((b) =>
    b.addEventListener("click", () => {
      const nl = items[Number(b.dataset.nlDoc)];
      if (nl) exportarWordDoc(`Boletim PJRadar — ${nl.week_label}`, nl.digest_markdown, { data: formatarDataCurta(nl.created_at) });
    })
  );
  box.querySelectorAll("[data-nl-print]").forEach((b) =>
    b.addEventListener("click", () => {
      const nl = items[Number(b.dataset.nlPrint)];
      if (nl) imprimirDocumento(`Boletim PJRadar — ${nl.week_label}`, nl.digest_markdown, { data: formatarDataCurta(nl.created_at) });
    })
  );
}

document.getElementById("btnRunRadar").addEventListener("click", async () => {
  const btn = document.getElementById("btnRunRadar");
  btn.disabled = true;
  btn.textContent = "Varrendo portais...";
  try {
    const d = await apiPost("/api/newsletter/run", {});
    await loadNewsletters();
    await loadStatus();
    toast(
      `Varredura concluída: ${d.relevantes} relevantes, ${d.inseridos} inéditos, ${d.fontesComFalha} falha(s)${d.emailEnviado ? ", e-mail enviado" : ""}.`,
      "ok"
    );
  } catch (e) {
    toast(e.message, "erro");
  } finally {
    btn.disabled = false;
    btn.textContent = "Executar Varredura Agora";
  }
});

// ---- Visão 5: Propostas Salvas ----
function renderProposalDetail() {
  const box = document.getElementById("proposalDetail");
  const p = state.proposals.find((x) => x.id === state.selectedProposalId);
  if (!p) {
    box.innerHTML =
      '<p class="muted-text">Selecione uma proposta à esquerda para visualizar, editar ou exportar em Markdown, Word (.doc) ou PDF.</p>';
    return;
  }

  const meta = {
    entidade: p.entity ? `${p.entity} (${p.year || ""})` : "",
    modelo: p.model_used || "",
    data: formatarDataCurta(p.created_at),
  };

  if (state.editingProposal) {
    box.innerHTML = `
      <div class="panel-head">
        <h2>Editar Proposta #${Number(p.id)}</h2>
        <div class="btn-group">
          <button type="button" class="btn btn-sm" id="btnPropCancelEdit">Cancelar</button>
          <button type="button" class="btn btn-primary btn-sm" id="btnPropSaveEdit">Salvar alterações</button>
        </div>
      </div>
      <label style="display:block; font-size:0.8rem; font-weight:600; color:var(--muted); margin-bottom:4px;">Título</label>
      <input type="text" id="propEditTitle" value="${escapeHtml(p.title)}" style="margin-bottom:10px;" />
      <label style="display:block; font-size:0.8rem; font-weight:600; color:var(--muted); margin-bottom:4px;">Conteúdo (Markdown)</label>
      <textarea id="propEditMarkdown" rows="20" style="font-family: ui-monospace, monospace; font-size:0.83rem;">${escapeHtml(p.proposal_markdown)}</textarea>
    `;
    document.getElementById("btnPropCancelEdit").addEventListener("click", () => {
      state.editingProposal = false;
      renderProposalDetail();
    });
    document.getElementById("btnPropSaveEdit").addEventListener("click", async () => {
      const novoTitulo = document.getElementById("propEditTitle").value.trim();
      const novoMd = document.getElementById("propEditMarkdown").value.trim();
      if (!novoTitulo || !novoMd) {
        toast("Título e conteúdo não podem ficar vazios.", "erro");
        return;
      }
      try {
        await apiPatch(`/api/proposals/${p.id}`, { title: novoTitulo, proposal_markdown: novoMd });
        p.title = novoTitulo;
        p.proposal_markdown = novoMd;
        state.editingProposal = false;
        renderProposalsList();
        renderProposalDetail();
        toast("Proposta atualizada no D1.", "ok");
      } catch (e) {
        toast(e.message, "erro");
      }
    });
    return;
  }

  box.innerHTML = `
    <div class="panel-head">
      <div>
        <h2>#${Number(p.id)} — ${escapeHtml(p.title)}</h2>
        <p class="meta-line">
          ${escapeHtml(p.model_used || "")} · ${escapeHtml(formatarDataCurta(p.created_at))}
          ${p.entity ? ` · ${escapeHtml(p.entity)} ${escapeHtml(p.year || "")}` : ""}
          ${p.tokens_out ? ` · ${Number(p.tokens_in) || 0}/${Number(p.tokens_out)} tokens` : ""}
        </p>
      </div>
      <div class="btn-group">
        <button type="button" class="btn btn-sm" id="btnPropEdit">Editar</button>
        <button type="button" class="btn btn-sm" id="btnPropCopy">Copiar</button>
        <button type="button" class="btn btn-sm" id="btnPropMd">.md</button>
        <button type="button" class="btn btn-sm" id="btnPropDoc">Word (.doc)</button>
        <button type="button" class="btn btn-sm" id="btnPropPrint">PDF / Imprimir</button>
        ${p.edital_id ? '<button type="button" class="btn btn-sm" id="btnPropOpenChat">Abrir Edital no Chat</button>' : ""}
        <button type="button" class="btn btn-danger btn-sm" id="btnPropDelete">Apagar</button>
      </div>
    </div>
    <div class="md-body">${renderMarkdown(p.proposal_markdown || "")}</div>
  `;

  document.getElementById("btnPropEdit").addEventListener("click", () => {
    state.editingProposal = true;
    renderProposalDetail();
  });
  document.getElementById("btnPropCopy").addEventListener("click", async () => {
    await copiarTexto(p.proposal_markdown);
    toast("Markdown copiado.", "ok");
  });
  document.getElementById("btnPropMd").addEventListener("click", () => exportarMarkdown(p.title, p.proposal_markdown));
  document.getElementById("btnPropDoc").addEventListener("click", () => exportarWordDoc(p.title, p.proposal_markdown, meta));
  document.getElementById("btnPropPrint").addEventListener("click", () => imprimirDocumento(p.title, p.proposal_markdown, meta));
  document.getElementById("btnPropOpenChat")?.addEventListener("click", async () => {
    abrirView("chat");
    await selectChatEdital(p.edital_id);
  });
  document.getElementById("btnPropDelete").addEventListener("click", async () => {
    const ok = await confirmar({
      titulo: "Apagar proposta",
      mensagem: `Tem certeza que deseja apagar a proposta #${p.id} ("${p.title}")?`,
      textoConfirmar: "Apagar",
      perigoso: true,
    });
    if (!ok) return;
    try {
      await apiDelete(`/api/proposals/${p.id}`);
      state.selectedProposalId = null;
      await loadProposals();
      await loadStatus();
      toast(`Proposta #${p.id} removida.`, "ok");
    } catch (e) {
      toast(e.message, "erro");
    }
  });
}

function renderProposalsList() {
  const nav = document.getElementById("proposalsListNav");
  document.getElementById("proposalsCount").textContent = String(state.proposals.length);
  nav.innerHTML =
    state.proposals
      .map(
        (p) => `
      <div class="edital-item ${state.selectedProposalId === p.id ? "selected" : ""}" data-pid="${Number(p.id)}" tabindex="0" role="button">
        <div class="badges-row">
          <span class="badge b-ent">#${Number(p.id)}</span>
          ${p.entity ? `<span class="badge b-env">${escapeHtml(p.entity)}</span>` : ""}
          <span class="badge b-muted">${escapeHtml(formatarDataCurta(p.created_at))}</span>
        </div>
        <div class="edital-item-title">${escapeHtml(p.title)}</div>
      </div>`
      )
      .join("") || '<p class="muted-text">Nenhuma proposta salva ainda.</p>';

  nav.querySelectorAll("[data-pid]").forEach((el) => {
    const abrir = () => {
      state.selectedProposalId = Number(el.dataset.pid);
      state.editingProposal = false;
      renderProposalsList();
      renderProposalDetail();
    };
    el.addEventListener("click", abrir);
    el.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") abrir();
    });
  });
}

async function loadProposals() {
  const res = await apiGet("/api/proposals");
  state.proposals = res.items || [];
  if (state.proposals.length && !state.proposals.some((x) => x.id === state.selectedProposalId)) {
    state.selectedProposalId = state.proposals[0].id;
  }
  state.editingProposal = false;
  renderProposalsList();
  renderProposalDetail();
}

document.getElementById("btnRefreshProposals").addEventListener("click", () => loadProposals().catch((e) => toast(e.message, "erro")));

// ---- Atalhos de teclado ----
document.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape" && drawer.classList.contains("open")) {
    fecharDrawer();
    return;
  }
  if (ev.key === "/" && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || document.querySelector("dialog[open]")) return;
    const alvo =
      state.view === "funil"
        ? document.getElementById("funilSearch")
        : state.view === "chat"
          ? document.getElementById("chatSearch")
          : state.view === "kb"
            ? document.getElementById("kbSearch")
            : null;
    if (alvo) {
      ev.preventDefault();
      alvo.focus();
    }
  }
});

// ---- Inicialização ----
async function iniciar() {
  const ok = await loadStatus();
  if (ok) {
    await loadFunil().catch((e) => toast(e.message, "erro"));
  }
  return ok;
}

iniciar();
