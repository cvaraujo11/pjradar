#!/usr/bin/env python3
"""
Funil de 4 etapas (PyMuPDF + SQLite FTS5) para triagem, indexação,
classificação e extração profunda dos editais e TdRs de 2024–2026.
"""

from __future__ import annotations

import csv
import json
import os
import re
import sqlite3
import sys
import xml.etree.ElementTree as ET
import zipfile
from concurrent.futures import ProcessPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import pymupdf

ROOT = Path("/home/eu/Área de trabalho/pjneles")
DB_PATH = ROOT / "catalogo_editais.sqlite"
REPORT_MD = ROOT / "FUNIL_OPORTUNIDADES_FILTRADAS.md"
REPORT_CSV = ROOT / "funil_oportunidades_filtradas.csv"
YEARS = ("2024", "2025", "2026")

# --- Etapa 1: Regras de triagem por nome/título ---
EXCLUDE_FILENAME_RE = re.compile(
    r"(?:resultado[-_ ]?(?:final|preliminar|parcial)|homologac[aã]o|convocac[aã]o|"
    r"gabarito|deferid[oa]s?|indeferid[oa]s?|inscrit[oa]s|classificac[aã]o|"
    r"lista[-_ ]?de[-_ ]?aprovad|ata[-_ ]?(?:de[-_ ]?)?(?:reuni|julgamento|sess[aã]o|abertura|registro)|"
    r"extrato[-_ ]?de[-_ ]?(?:contrato|aditivo|distrato|apostilamento)|"
    r"relatorio[-_ ]?de[-_ ]?desempenho|analise[-_ ]?de[-_ ]?recurso|"
    r"comunicado[-_ ]?de[-_ ]?desclassific|despacho|portaria[-_ ]?(?:de[-_ ]?)?(?:ferias|nomeacao)|"
    r"folder|cartilha|declaracao[-_ ]?de[-_ ]?dependentes|vale[-_ ]?transporte|salario[-_ ]?familia)",
    re.I,
)

PHYSICAL_GOODS_OR_STUDENT_RE = re.compile(
    r"(?:\breagente\b|\bbecker\b|\bcaneta\b|\bcombust[ií]vel\b|\bnobreak\b|"
    r"\bpe[cç]as\b|\bmobili[aá]rio\b|\bcadeira\b|\bar[-_ ]?condicionado\b|"
    r"\bpassagem\b|\bhospedagem\b|\bbuffet\b|\bcoffee[-_ ]?break\b|\bcamiseta\b|"
    r"\breforma[-_ ]?predial\b|\bobra[-_ ]?(?:de|civil)\b|\bve[ií]culo\b|\bcaminhonete\b|"
    r"\bmedicamento\b|\bmaterial[-_ ]?de[-_ ]?(?:escrit[oó]rio|limpeza|expediente|laborat[oó]rio|constru[cç][aã]o)\b|"
    r"\bdetector[-_ ]?de[-_ ]?g[aá]s\b|\bpipeta\b|\bvidraria\b|\bcartucho\b|\btoner\b|"
    r"\bestagi[aá]ri[oa]s?\b|\bmonitoria\b|\bvestibular\b|\baluno[-_ ]?especial\b|"
    r"\bensino[-_ ]?m[eé]dio\b|\binstrumentos[-_ ]?musicais\b|\bconteiner(?:es)?\b)",
    re.I,
)

KEEP_PURCHASE_KW_RE = re.compile(
    r"(?:software|sistema|dados|etl|ti\b|servidor|nuvem|cloud|web|plataforma|"
    r"ambiental|caatinga|consultoria|geoprocess|mapeamento|invent[aá]rio|bot[aâ]nic|"
    r"florest|ecolog|diagn[oó]stic|socioambiental|restaura[cç]|monitoramento)",
    re.I,
)

# --- Etapa 3: Termos ponderados para os dois eixos ---
ENV_WEIGHTS: List[Tuple[re.Pattern[str], float, str]] = [
    (re.compile(r"\bcaatinga\b", re.I), 4.0, "caatinga"),
    (re.compile(r"\braso\s+da\s+catarina\b", re.I), 5.0, "raso_da_catarina"),
    (re.compile(r"\bsemi[aá]rido\b", re.I), 3.0, "semiarido"),
    (re.compile(r"\bfundo(?:s)?\s+(?:e\s+fecho\s+)?de\s+pasto\b", re.I), 5.0, "fundo_de_pasto"),
    (re.compile(r"\brecaatingar\b", re.I), 4.5, "recaatingar"),
    (re.compile(r"\bicmbio\b", re.I), 4.0, "icmbio"),
    (re.compile(r"\bunidades?\s+de\s+conserva[cç][aã]o\b", re.I), 3.5, "unidade_conservacao"),
    (re.compile(r"\bsocioambiental(?:is)?\b", re.I), 3.5, "socioambiental"),
    (re.compile(r"\bplano\s+de\s+manejo\b", re.I), 3.5, "plano_manejo"),
    (re.compile(r"\brestaura[cç][aã]o\s+(?:ecol[oó]gica|florestal|ambiental|da\s+caatinga)\b", re.I), 4.0, "restauracao"),
    (re.compile(r"\bcomunidades?\s+tradiciona(?:l|is)\b", re.I), 3.5, "comunidades_tradicionais"),
    (re.compile(r"\boficinas?\s+participativas?\b", re.I), 3.5, "oficina_participativa"),
    (re.compile(r"\bgeoprocessamento\b", re.I), 3.5, "geoprocessamento"),
    (re.compile(r"\bsensoriamento\s+remoto\b", re.I), 3.5, "sensoriamento_remoto"),
    (re.compile(r"\b(?:biodiversidade|conserva[cç][aã]o\s+da\s+flora|fauna\s+e\s+flora|proflora)\b", re.I), 3.0, "biodiversidade"),
    (re.compile(r"\b(?:gest[aã]o\s+ambiental|an[aá]lise\s+ambiental|monitoramento\s+ambiental|diagn[oó]stico\s+ambiental)\b", re.I), 3.0, "gestao_ambiental"),
    (re.compile(r"\b(?:recursos\s+h[ií]dricos|agroecologia|conviv[eê]ncia\s+com\s+o\s+semi[aá]rido|educa[cç][aã]o\s+ambiental)\b", re.I), 2.5, "hidricos_agroecologia"),
    (re.compile(r"\b(?:florestal|ecol[oó]gic[oa]|ambiental|bioma|flora|fauna|bot[aâ]nic[oa])\b", re.I), 1.5, "ambiental_geral"),
]

TECH_WEIGHTS: List[Tuple[re.Pattern[str], float, str]] = [
    (re.compile(r"\bengenharia\s+de\s+dados\b", re.I), 5.0, "engenharia_dados"),
    (re.compile(r"\bci[eê]ncia\s+de\s+dados\b", re.I), 4.5, "ciencia_dados"),
    (re.compile(r"\b(?:etl|extract[,\s]+transform|extra[cç][aã]o,?\s+transforma[cç][aã]o)\b", re.I), 4.5, "etl"),
    (re.compile(r"\binteroperabilidade\b", re.I), 4.0, "interoperabilidade"),
    (re.compile(r"\bpostgresql\b", re.I), 4.0, "postgresql"),
    (re.compile(r"\btransforma[cç][aã]o\s+digital\b", re.I), 4.0, "transformacao_digital"),
    (re.compile(r"\bdesenvolvimento\s+de\s+(?:sistemas?|software)\b", re.I), 4.0, "dev_sistemas"),
    (re.compile(r"\b(?:webservice|web\s+service|api\s+rest|apis?)\b", re.I), 3.5, "api_webservice"),
    (re.compile(r"\b(?:pain[eé]is\s+de\s+gest[aã]o|painel\s+gerencial|dashboards?|power\s*bi)\b", re.I), 3.5, "dashboards"),
    (re.compile(r"\brelat[oó]rios?\s+gerencia(?:l|is)\b", re.I), 3.0, "relatorios_gerenciais"),
    (re.compile(r"\b(?:banco\s+de\s+dados|modelagem\s+de\s+dados|arquitetura\s+de\s+dados)\b", re.I), 3.0, "banco_dados"),
    (re.compile(r"\b(?:python|typescript|react|next\.?js|node\.?js|sql|linux|docker)\b", re.I), 3.0, "stack_dev"),
    (re.compile(r"\b(?:intelig[eê]ncia\s+artificial|modelos?\s+de\s+linguagem|llms?|machine\s+learning)\b", re.I), 3.5, "ia_llm"),
    (re.compile(r"\b(?:aplicac[aã]o\s+web|sistema\s+web|plataforma\s+digital|plataforma\s+web)\b", re.I), 3.0, "web_platform"),
    (re.compile(r"\b(?:tics?|tdic|tecnologia\s+da\s+informa[cç][aã]o|sistemas?\s+de\s+informa[cç][aã]o)\b", re.I), 2.5, "ti_geral"),
    (re.compile(r"\b(?:testes?\s+unit[aá]rios?|testes?\s+de\s+integra[cç][aã]o|documenta[cç][aã]o\s+t[eé]cnica)\b", re.I), 2.0, "testes_doc"),
]

PJ_RE = re.compile(
    r"\b(?:pessoa\s+jur[ií]dica|\bpj\b|cnpj|empresa\s+especializada|contrata[cç][aã]o\s+de\s+empresa|"
    r"carta[- ]?convite|cota[cç][aã]o|sele[cç][aã]o\s+p[uú]blica|preg[aã]o|tomada\s+de\s+pre[cç]os|"
    r"microempresa|epp|inova\s+simples|nota\s+fiscal\s+de\s+servi[cç]o|habilita[cç][aã]o\s+jur[ií]dica|"
    r"atestado\s+de\s+capacidade\s+t[eé]cnica)\b",
    re.I,
)
BOLSA_RE = re.compile(
    r"\b(?:bolsa\s+dti|bolsista|desenvolvimento\s+tecnol[oó]gico\s+e\s+industrial|chamada\s+de\s+bolsa|"
    r"concess[aã]o\s+de\s+bolsa|plano\s+de\s+trabalho\s+de\s+bolsa|lattes)\b",
    re.I,
)
PF_CONS_RE = re.compile(
    r"\b(?:consultoria\s+individual|consultor\s+individual|pessoa\s+f[ií]sica|\bpf\b|aut[oô]nomo|\brpa\b)\b",
    re.I,
)

BRL_RE = re.compile(r"R\$\s*([\d]{1,3}(?:\.\d{3})*,\d{2})")
DATE_2026_OPEN_RE = re.compile(
    r"\b(?:2[1-9]|30)/11/2026\b|\b(?:0?[1-9]|[12]\d|3[01])/12/2026\b|"
    r"(?:2[1-9]|30)\s+de\s+novembro\s+de\s+2026|\d{1,2}\s+de\s+dezembro\s+de\s+2026",
    re.I,
)


def should_keep_stage1(entity: str, filename: str, title: str, path_str: str) -> bool:
    low_name = f"{filename} {title}".lower()
    if filename in ("manifesto.json", "RESUMO_EDITAIS.md"):
        return False

    # Fichas purchase_* da FUNPEC (ou similares) só passam se tiverem palavra-chave de serviço técnico/TI/ambiental
    if filename.startswith("purchase_"):
        return bool(KEEP_PURCHASE_KW_RE.search(low_name))

    if EXCLUDE_FILENAME_RE.search(low_name):
        # Mantém se o próprio nome mencionar Termo de Referência / Edital de Abertura / Chamada / Seleção
        if not re.search(r"\b(?:termo[-_ ]?de[-_ ]?refer|tdr|termo[-_ ]?de[-_ ]?abertura|carta[-_ ]?convite)\b", low_name):
            return False

    if PHYSICAL_GOODS_OR_STUDENT_RE.search(low_name):
        if not KEEP_PURCHASE_KW_RE.search(low_name):
            return False

    return True


def extract_initial_text(task: Tuple[str, str, str, str, str, str]) -> Tuple[str, str, str, str, str, str, str]:
    """Worker multiprocesso: extrai até 3 páginas iniciais de PDF ou conteúdo de .md/.docx/.zip."""
    entity, year, filename, path_str, url, title = task
    ext = os.path.splitext(filename)[1].lower()
    text = ""
    try:
        if ext == ".pdf":
            doc = pymupdf.open(path_str)
            pages_txt = []
            for i in range(min(3, len(doc))):
                pages_txt.append(doc[i].get_text("text") or "")
            doc.close()
            text = " ".join(" ".join(pages_txt).split())
        elif ext == ".md":
            text = " ".join(Path(path_str).read_text(encoding="utf-8", errors="ignore").split())
        elif ext == ".zip":
            with zipfile.ZipFile(path_str, "r") as zf:
                names = zf.namelist()
                parts = ["ZIP contents: " + ", ".join(names[:30])]
                for zn in names:
                    if zn.lower().endswith(".pdf"):
                        try:
                            zbytes = zf.read(zn)
                            zdoc = pymupdf.open(stream=zbytes, filetype="pdf")
                            for i in range(min(2, len(zdoc))):
                                parts.append(zdoc[i].get_text("text") or "")
                            zdoc.close()
                            if len(" ".join(parts)) > 6000:
                                break
                        except Exception:
                            pass
                text = " ".join(" ".join(parts).split())
        elif ext == ".docx":
            with zipfile.ZipFile(path_str, "r") as zf:
                if "word/document.xml" in zf.namelist():
                    xml_bytes = zf.read("word/document.xml")
                    root = ET.fromstring(xml_bytes)
                    words = [el.text for el in root.iter() if el.text]
                    text = " ".join(" ".join(words).split())
        else:
            # .doc, .xlsx, .csv, etc.
            text = f"{filename} {title}"
    except Exception:
        text = f"{filename} {title}"

    return (entity, year, filename, path_str, url, title, text[:12000])


def score_and_classify(
    entity: str,
    year: str,
    filename: str,
    title: str,
    body: str,
) -> Dict[str, Any]:
    head = f"{title} {filename} {body[:1200]}"
    full = f"{title} {filename} {body}"

    env_score = 0.0
    env_hits: List[str] = []
    for pat, w, label in ENV_WEIGHTS:
        m_full = len(pat.findall(full))
        if m_full > 0:
            m_head = len(pat.findall(head))
            env_score += w * min(m_full, 3) + (w * 0.8 if m_head > 0 else 0.0)
            env_hits.append(label)

    tech_score = 0.0
    tech_hits: List[str] = []
    for pat, w, label in TECH_WEIGHTS:
        m_full = len(pat.findall(full))
        if m_full > 0:
            m_head = len(pat.findall(head))
            tech_score += w * min(m_full, 3) + (w * 0.8 if m_head > 0 else 0.0)
            tech_hits.append(label)

    # Penaliza se parecer claramente área médica/enfermagem/obras sem foco real em dados/software
    if re.search(r"\b(?:enfermagem|odontolog|fisioterap|nutri[cç][aã]o|pedagogia|letramento)\b", head, re.I):
        if tech_score < 8.0:
            tech_score *= 0.4

    env_ok = env_score >= 4.0 and len(env_hits) >= 1
    tech_ok = tech_score >= 4.0 and len(tech_hits) >= 1

    if env_ok and tech_ok:
        axis = "HIBRIDO_TI_AMBIENTAL"
        total_score = env_score + tech_score + 6.0  # bônus híbrido
    elif tech_ok:
        axis = "TI_DADOS"
        total_score = tech_score
    elif env_ok:
        axis = "AMBIENTAL_CAATINGA"
        total_score = env_score
    else:
        axis = "OUTROS_SERVICOS"
        total_score = max(env_score, tech_score)

    # Modalidade
    pj_hits = len(PJ_RE.findall(full))
    bolsa_hits = len(BOLSA_RE.findall(full))
    pf_hits = len(PF_CONS_RE.findall(full))

    if pj_hits > 0 and pj_hits >= bolsa_hits and pj_hits >= pf_hits:
        modality = "PJ"
    elif bolsa_hits > 0 and bolsa_hits >= pf_hits:
        modality = "PF_BOLSA_DTI"
    elif pf_hits > 0:
        modality = "PF_CONSULTORIA"
    elif entity in ("FUNBIO", "WWF-BRASIL", "CI-BRASIL", "ISPN", "IEB") and re.search(r"\b(?:tdr|termo\s+de\s+refer[eê]ncia|cota[cç][aã]o|convite)\b", head, re.I):
        modality = "PJ"
    else:
        modality = "INDEFINIDO"

    # Valor BRL máximo nas 3 primeiras páginas
    max_val = 0.0
    max_val_str = ""
    for m in BRL_RE.findall(full):
        try:
            v = float(m.replace(".", "").replace(",", "."))
            if v > max_val and v < 500_000_000:
                max_val = v
                max_val_str = f"R$ {m}"
        except Exception:
            pass

    # Janela temporal / prazo aberto
    open_dates = DATE_2026_OPEN_RE.findall(full)
    if year == "2026" and open_dates:
        status_window = "ABERTO_OU_PRAZO_NOV_DEZ_2026"
        deadline_hint = ", ".join(sorted(set(open_dates)))[:80]
    elif year == "2026":
        status_window = "RECENTE_2026"
        dates_26 = re.findall(r"\b\d{2}/\d{2}/2026\b", full)
        deadline_hint = dates_26[-1] if dates_26 else "2026"
    else:
        status_window = f"HISTORICO_{year}"
        deadline_hint = year

    return {
        "axis": axis,
        "modality": modality,
        "status_window": status_window,
        "score": round(total_score, 2),
        "env_score": round(env_score, 2),
        "tech_score": round(tech_score, 2),
        "env_hits": env_hits,
        "tech_hits": tech_hits,
        "max_brl_value": max_val,
        "max_brl_str": max_val_str,
        "deadline_hint": deadline_hint,
        "snippet": body[:500],
    }


def deep_extract_finalist(rec: Dict[str, Any]) -> Dict[str, Any]:
    """Etapa 4: lê o PDF completo (até 25 páginas) dos finalistas para extrair Objeto, Valor, Prazos e Habilitação."""
    path_str = rec["path"]
    ext = os.path.splitext(path_str)[1].lower()
    full_text = ""
    try:
        if ext == ".pdf":
            doc = pymupdf.open(path_str)
            pages = [doc[i].get_text("text") or "" for i in range(min(25, len(doc)))]
            doc.close()
            full_text = " ".join(" ".join(pages).split())
        elif ext == ".md":
            full_text = " ".join(Path(path_str).read_text(encoding="utf-8", errors="ignore").split())
        elif ext == ".zip":
            with zipfile.ZipFile(path_str, "r") as zf:
                parts = []
                for zn in zf.namelist():
                    if zn.lower().endswith(".pdf"):
                        try:
                            zd = pymupdf.open(stream=zf.read(zn), filetype="pdf")
                            for i in range(min(10, len(zd))):
                                parts.append(zd[i].get_text("text") or "")
                            zd.close()
                        except Exception:
                            pass
                full_text = " ".join(" ".join(parts).split())
    except Exception:
        full_text = rec.get("snippet", "")

    if not full_text:
        full_text = rec.get("snippet", "")

    # Valor BRL máximo no documento completo
    max_val = rec["max_brl_value"]
    max_str = rec["max_brl_str"]
    for m in BRL_RE.findall(full_text):
        try:
            v = float(m.replace(".", "").replace(",", "."))
            if v > max_val and v < 200_000_000:
                max_val = v
                max_str = f"R$ {m}"
        except Exception:
            pass

    # Objeto resumido
    obj_match = re.search(
        r"(?:1\.\s*DO\s+OBJETO|DO\s+OBJETO|OBJETO\s*:|OBJETIVO\s*:)(.{30,380}?)(?:\s2\.|\sJUSTIFICATIVA|\sDAS\s+CONDI|\sDOS\s+REQUISITOS|\sPRAZO)",
        full_text,
        re.I,
    )
    obj_summary = obj_match.group(1).strip() if obj_match else full_text[:260]

    # Requisitos / Habilitação / Atestados
    req_match = re.search(
        r"(?:HABILITA[CÇ][Aã]O|QUALIFICA[CÇ][Aã]O\s+T[EÉ]CNICA|ATESTADO\s+DE\s+CAPACIDADE|REQUISITOS\s+M[IÍ]NIMOS)(.{20,300})",
        full_text,
        re.I,
    )
    req_summary = req_match.group(0).strip()[:240] if req_match else ""

    # Prazo mais recente no texto completo
    open_dates = DATE_2026_OPEN_RE.findall(full_text)
    all_dates = re.findall(r"\b\d{2}/\d{2}/202[4-6]\b", full_text)
    deadline = ", ".join(sorted(set(open_dates))) if open_dates else (all_dates[-1] if all_dates else rec["deadline_hint"])

    rec["max_brl_value"] = max_val
    rec["max_brl_str"] = max_str
    rec["deadline_hint"] = deadline[:100]
    rec["object_summary"] = obj_summary[:320]
    rec["req_summary"] = req_summary
    if open_dates and rec["year"] == "2026":
        rec["status_window"] = "ABERTO_OU_PRAZO_NOV_DEZ_2026"
    return rec


def main() -> None:
    t0 = datetime.now()
    # Coleta inventário a partir dos manifestos
    entities = sorted(
        [
            d
            for d in os.listdir(ROOT)
            if (ROOT / d).is_dir() and not d.startswith(".") and not d.startswith("_")
        ]
    )

    stage1_tasks: List[Tuple[str, str, str, str, str, str]] = []
    total_scanned = 0

    for ent in entities:
        ent_dir = ROOT / ent
        m_path = ent_dir / "manifesto.json"
        meta_by_path: Dict[str, Dict[str, Any]] = {}
        if m_path.exists():
            try:
                mdata = json.loads(m_path.read_text(encoding="utf-8"))
                for r in mdata.get("records") or []:
                    if r.get("path"):
                        meta_by_path[os.path.abspath(r["path"])] = r
            except Exception:
                pass

        for y in YEARS:
            yp = ent_dir / y
            if not yp.exists():
                continue
            for fname in os.listdir(yp):
                fpath = yp / fname
                if not fpath.is_file():
                    continue
                if fname in ("manifesto.json", "RESUMO_EDITAIS.md"):
                    continue
                total_scanned += 1
                abs_p = str(fpath.resolve())
                meta = meta_by_path.get(abs_p, {})
                title = str(meta.get("title") or fname)
                url = str(meta.get("url") or "")
                if should_keep_stage1(ent, fname, title, abs_p):
                    stage1_tasks.append((ent, y, fname, abs_p, url, title))

    print(f"[Etapa 1] Total escaneado={total_scanned} -> Retidos apos triagem de ruido={len(stage1_tasks)}")

    # Etapa 2: Extração paralela das 3 primeiras páginas
    extracted: List[Tuple[str, str, str, str, str, str, str]] = []
    with ProcessPoolExecutor(max_workers=6) as pool:
        futs = [pool.submit(extract_initial_text, t) for t in stage1_tasks]
        for fut in as_completed(futs):
            try:
                extracted.append(fut.result())
            except Exception:
                pass

    print(f"[Etapa 2] Textos extraidos={len(extracted)}")

    # Etapa 2 + 3: Popula SQLite FTS5 e classifica
    if DB_PATH.exists():
        DB_PATH.unlink()
    conn = sqlite3.connect(str(DB_PATH))
    cur = conn.cursor()
    cur.execute(
        """
        CREATE TABLE editais (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entity TEXT NOT NULL,
            year TEXT NOT NULL,
            filename TEXT NOT NULL,
            path TEXT UNIQUE NOT NULL,
            url TEXT,
            title TEXT,
            axis TEXT NOT NULL,
            modality TEXT NOT NULL,
            status_window TEXT NOT NULL,
            score REAL NOT NULL,
            env_score REAL NOT NULL,
            tech_score REAL NOT NULL,
            max_brl_value REAL,
            max_brl_str TEXT,
            deadline_hint TEXT,
            snippet TEXT
        )
        """
    )
    cur.execute("CREATE INDEX idx_editais_axis ON editais(axis)")
    cur.execute("CREATE INDEX idx_editais_mod ON editais(modality)")
    cur.execute("CREATE INDEX idx_editais_win ON editais(status_window)")
    cur.execute("CREATE INDEX idx_editais_score ON editais(score DESC)")
    cur.execute(
        """
        CREATE VIRTUAL TABLE editais_fts USING fts5(
            edital_id UNINDEXED,
            entity,
            year,
            filename,
            title,
            axis,
            modality,
            body
        )
        """
    )

    classified_rows: List[Dict[str, Any]] = []
    for entity, year, filename, path_str, url, title, body in extracted:
        cls = score_and_classify(entity, year, filename, title, body)
        cur.execute(
            """
            INSERT INTO editais (
                entity, year, filename, path, url, title, axis, modality,
                status_window, score, env_score, tech_score,
                max_brl_value, max_brl_str, deadline_hint, snippet
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                entity,
                year,
                filename,
                path_str,
                url,
                title,
                cls["axis"],
                cls["modality"],
                cls["status_window"],
                cls["score"],
                cls["env_score"],
                cls["tech_score"],
                cls["max_brl_value"],
                cls["max_brl_str"],
                cls["deadline_hint"],
                cls["snippet"],
            ),
        )
        eid = cur.lastrowid
        cur.execute(
            """
            INSERT INTO editais_fts (edital_id, entity, year, filename, title, axis, modality, body)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (eid, entity, year, filename, title, cls["axis"], cls["modality"], body),
        )
        classified_rows.append(
            {
                "id": eid,
                "entity": entity,
                "year": year,
                "filename": filename,
                "path": path_str,
                "url": url,
                "title": title,
                **cls,
            }
        )

    conn.commit()

    # Contagens por eixo e modalidade
    axis_counts: Dict[str, int] = {}
    mod_counts: Dict[str, int] = {}
    for r in classified_rows:
        axis_counts[r["axis"]] = axis_counts.get(r["axis"], 0) + 1
        mod_counts[r["modality"]] = mod_counts.get(r["modality"], 0) + 1
    print("[Etapa 3] Eixos:", axis_counts)
    print("[Etapa 3] Modalidades:", mod_counts)

    # Etapa 4: Seleção de finalistas para extração profunda
    relevant = [r for r in classified_rows if r["axis"] != "OUTROS_SERVICOS"]
    relevant.sort(key=lambda x: (x["year"] == "2026", x["status_window"] == "ABERTO_OU_PRAZO_NOV_DEZ_2026", x["score"]), reverse=True)

    # Seleciona: todos os abertos nov/dez 2026 relevantes, todos híbridos top, top TI/Dados e top Ambiental (até ~180 finalistas)
    selected_ids = set()
    finalists: List[Dict[str, Any]] = []

    def add_pool(items: List[Dict[str, Any]], limit: int) -> None:
        count = 0
        for it in items:
            if it["id"] not in selected_ids:
                selected_ids.add(it["id"])
                finalists.append(it)
                count += 1
                if count >= limit:
                    break

    open_2026 = sorted(
        [r for r in relevant if r["status_window"] == "ABERTO_OU_PRAZO_NOV_DEZ_2026"],
        key=lambda x: x["score"],
        reverse=True,
    )
    hibridos = sorted(
        [r for r in relevant if r["axis"] == "HIBRIDO_TI_AMBIENTAL"],
        key=lambda x: (x["year"], x["score"]),
        reverse=True,
    )
    ti_pj = sorted(
        [r for r in relevant if r["axis"] == "TI_DADOS" and r["modality"] == "PJ"],
        key=lambda x: (x["year"], x["score"]),
        reverse=True,
    )
    env_pj = sorted(
        [r for r in relevant if r["axis"] == "AMBIENTAL_CAATINGA" and r["modality"] == "PJ"],
        key=lambda x: (x["year"], x["score"]),
        reverse=True,
    )
    ti_pf = sorted(
        [r for r in relevant if r["axis"] == "TI_DADOS" and r["modality"] != "PJ"],
        key=lambda x: (x["year"], x["score"]),
        reverse=True,
    )
    env_pf = sorted(
        [r for r in relevant if r["axis"] == "AMBIENTAL_CAATINGA" and r["modality"] != "PJ"],
        key=lambda x: (x["year"], x["score"]),
        reverse=True,
    )

    add_pool(open_2026, 50)
    add_pool(hibridos, 45)
    add_pool(ti_pj, 35)
    add_pool(env_pj, 35)
    add_pool(ti_pf, 20)
    add_pool(env_pf, 20)

    enriched_finalists = [deep_extract_finalist(r) for r in finalists]

    # Atualiza banco SQLite com valores e prazos refinados dos finalistas
    for ef in enriched_finalists:
        cur.execute(
            """
            UPDATE editais
            SET max_brl_value = ?, max_brl_str = ?, deadline_hint = ?, status_window = ?
            WHERE id = ?
            """,
            (ef["max_brl_value"], ef["max_brl_str"], ef["deadline_hint"], ef["status_window"], ef["id"]),
        )
    conn.commit()
    conn.close()

    # Exporta CSV com todos os registros relevantes (até 600 melhores)
    top_for_csv = sorted(relevant, key=lambda x: (x["status_window"] == "ABERTO_OU_PRAZO_NOV_DEZ_2026", x["year"], x["score"]), reverse=True)[:600]
    with REPORT_CSV.open("w", newline="", encoding="utf-8") as fcsv:
        writer = csv.DictWriter(
            fcsv,
            fieldnames=[
                "id", "entity", "year", "axis", "modality", "status_window",
                "score", "env_score", "tech_score", "max_brl_str", "deadline_hint",
                "filename", "title", "url", "path",
            ],
        )
        writer.writeheader()
        for r in top_for_csv:
            writer.writerow({k: r.get(k, "") for k in writer.fieldnames})

    # Gera Relatório Executivo Markdown
    open_final = [r for r in enriched_finalists if r["status_window"] == "ABERTO_OU_PRAZO_NOV_DEZ_2026"]
    hib_final = [r for r in enriched_finalists if r["axis"] == "HIBRIDO_TI_AMBIENTAL"]
    ti_pj_final = [r for r in enriched_finalists if r["axis"] == "TI_DADOS" and r["modality"] == "PJ"]
    env_pj_final = [r for r in enriched_finalists if r["axis"] == "AMBIENTAL_CAATINGA" and r["modality"] == "PJ"]

    elapsed = (datetime.now() - t0).total_seconds()
    md = [
        "# Funil de Oportunidades Filtradas (2024–2026)",
        "",
        f"- **Executado em:** {datetime.now().isoformat(timespec='seconds')} ({elapsed:.1f}s)",
        f"- **Acervo bruto escaneado:** {total_scanned} arquivos em 28 entidades",
        f"- **Etapa 1 (após triagem de ruído):** {len(stage1_tasks)} editais/TdRs/chamadas indexados no `catalogo_editais.sqlite`",
        f"- **Classificação nos Eixos:**",
        f"  - `HIBRIDO_TI_AMBIENTAL`: **{axis_counts.get('HIBRIDO_TI_AMBIENTAL', 0)}**",
        f"  - `TI_DADOS`: **{axis_counts.get('TI_DADOS', 0)}**",
        f"  - `AMBIENTAL_CAATINGA`: **{axis_counts.get('AMBIENTAL_CAATINGA', 0)}**",
        f"  - `OUTROS_SERVICOS`: **{axis_counts.get('OUTROS_SERVICOS', 0)}**",
        f"- **Modalidades (todo o índice):** PJ={mod_counts.get('PJ', 0)} | Bolsa DTI/PF={mod_counts.get('PF_BOLSA_DTI', 0)} | Consultoria PF={mod_counts.get('PF_CONSULTORIA', 0)} | Indefinido={mod_counts.get('INDEFINIDO', 0)}",
        "",
        "## 1. Oportunidades com Prazo em Novembro/Dezembro de 2026 (Verificar Abertura Imediata)",
        "",
    ]

    def append_items(items: List[Dict[str, Any]], limit: int) -> None:
        if not items:
            md.append("_Nenhum registro encontrado nesta categoria._\n")
            return
        for r in items[:limit]:
            val = f" | **Valor:** {r['max_brl_str']}" if r.get("max_brl_str") else ""
            dl = f" | **Prazo/Data:** {r['deadline_hint']}" if r.get("deadline_hint") else ""
            md.append(f"### [{r['entity']} · {r['year']}] {r['title'][:110]}")
            md.append(
                f"- **Eixo:** `{r['axis']}` | **Modalidade:** `{r['modality']}` | **Score:** {r['score']}{val}{dl}"
            )
            md.append(f"- **Arquivo local:** [{r['filename']}](file://{r['path']})")
            if r.get("url"):
                md.append(f"- **URL origem:** {r['url']}")
            if r.get("object_summary"):
                md.append(f"- **Objeto/Trecho:** {r['object_summary']}")
            if r.get("req_summary"):
                md.append(f"- **Habilitação/Requisitos:** {r['req_summary']}")
            md.append("")

    append_items(open_final, 25)
    md.extend(["## 2. Editais Híbridos: TI/Dados + Gestão Ambiental/Caatinga (2024–2026)", ""])
    append_items(hib_final, 25)
    md.extend(["## 3. Top Contratações PJ em TI, Engenharia de Dados e Sistemas (2024–2026)", ""])
    append_items(ti_pj_final, 25)
    md.extend(["## 4. Top Contratações PJ em Gestão Ambiental, Caatinga e Território (2024–2026)", ""])
    append_items(env_pj_final, 25)

    md.extend(
        [
            "## 5. Como fazer consultas instantâneas no `catalogo_editais.sqlite`",
            "",
            "```bash",
            "python3 -c \"",
            "import sqlite3",
            "conn = sqlite3.connect('/home/eu/Área de trabalho/pjneles/catalogo_editais.sqlite')",
            "q = 'caatinga OR \\\"raso da catarina\\\" OR \\\"fundo de pasto\\\"'",
            "for row in conn.execute('SELECT f.entity, f.year, f.modality, f.filename, e.max_brl_str, e.path FROM editais_fts f JOIN editais e ON e.id = f.edital_id WHERE editais_fts MATCH ? ORDER BY f.year DESC LIMIT 15', (q,)):",
            "    print(row)",
            "\"",
            "```",
            "",
        ]
    )

    REPORT_MD.write_text("\n".join(md), encoding="utf-8")
    print(f"FUNNEL COMPLETE in {elapsed:.1f}s -> {REPORT_MD}")


if __name__ == "__main__":
    main()
