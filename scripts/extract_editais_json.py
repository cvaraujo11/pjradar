#!/usr/bin/env python3
"""
Extrator estruturado em .json para os 120 principais editais e Termos de Referência
do funil (catalogo_editais.sqlite).

- Modo padrão imediato: PyMuPDF + pdfplumber (tabelas) + descompactação em memória de .zip/.docx.
- Modo LlamaParse Cloud opcional: passe --llama-key <LLX_KEY> ou defina LLAMA_CLOUD_API_KEY
  para enviar PDFs para https://api.cloud.llamaindex.ai/api/parsing/upload.
"""

from __future__ import annotations

import argparse
import io
import json
import os
import re
import sqlite3
import sys
import time
import xml.etree.ElementTree as ET
import zipfile
from concurrent.futures import ProcessPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import pdfplumber
import pymupdf
import requests

ROOT = Path("/home/eu/Área de trabalho/pjneles")
DB_PATH = ROOT / "catalogo_editais.sqlite"
KB_DIR = ROOT / "knowledge_base"
EDITAIS_JSON_DIR = KB_DIR / "editais"
INDEX_KB_PATH = KB_DIR / "index_knowledge_base.json"

BRL_RE = re.compile(r"R\$\s*([\d]{1,3}(?:\.\d{3})*,\d{2})")
DATE_RE = re.compile(r"\b\d{2}/\d{2}/202[4-7]\b")

SKIP_NON_EDITAL_RE = re.compile(
    r"(?:carta[-_ ]?aberta|recurso[-_ ]?administrativo|contrarraz[oõ]es|"
    r"ata[-_ ]?de[-_ ]?cancelamento|ata[-_ ]?da[-_ ]?\d)",
    re.I,
)

SECTION_PATTERNS: Dict[str, List[re.Pattern[str]]] = {
    "objeto": [
        re.compile(
            r"(?:1\.\s*DO\s+OBJETO|DO\s+OBJETO|OBJETO\s*:|OBJETIVO\s*:|1\.\s*OBJETO|1\.\s*OBJETIVO)"
            r"(.{40,2200}?)(?=\n?\s*(?:2\.|JUSTIFICATIVA|CONTEXTO|ESCOPO|ESPECIFICA[CÇ][AÃ]O|PRODUTOS|ENTREG[AÁ]VEIS|ATIVIDADES|REQUISITOS|HABILITA[CÇ][AÃ]O))",
            re.I | re.S,
        ),
        re.compile(r"(?:ASSUNTO\s*:|OBJETO\s*:|OBJETIVO\s*:)(.{30,900})", re.I | re.S),
    ],
    "escopo_e_entregaveis": [
        re.compile(
            r"(?:ESCOPO|ATIVIDADES\s+PREVISTAS|PRODUTOS\s+E\s+ENTREG[AÁ]VEIS|ENTREG[AÁ]VEIS|DESCRI[CÇ][AÃ]O\s+DOS\s+SERVI[CÇ]OS|ESPECIFICA[CÇ][AÃ]O\s+T[EÉ]CNICA|METODOLOGIA)"
            r"(.{50,3000}?)(?=\n?\s*(?:\d+\.\s*(?:HABILITA|QUALIFICA|CRIT[EÉ]RIO|PRAZO|VIG[EÊ]NCIA|PAGAMENTO|OR[CÇ]AMENTO|DISPOSI[CÇ][OÕ]ES|APRESENTA[CÇ][AÃ]O)))",
            re.I | re.S,
        ),
    ],
    "habilitacao_e_qualificacao_tecnica": [
        re.compile(
            r"(?:HABILITA[CÇ][AÃ]O|QUALIFICA[CÇ][AÃ]O\s+T[EÉ]CNICA|ATESTADO\s+DE\s+CAPACIDADE|REQUISITOS\s+M[IÍ]NIMOS|ELEGIBILIDADE)"
            r"(.{40,2600}?)(?=\n?\s*(?:\d+\.\s*(?:JULGAMENTO|CRIT[EÉ]RIO|BAREMA|PROPOSTA|PRAZO|VIG[EÊ]NCIA|CONTRATA[CÇ][AÃ]O|PAGAMENTO|DISPOSI[CÇ][OÕ]ES)))",
            re.I | re.S,
        ),
    ],
    "criterios_avaliacao_e_barema": [
        re.compile(
            r"(?:CRIT[EÉ]RIOS\s+DE\s+(?:AVALIA[CÇ][AÃ]O|JULGAMENTO|SELE[CÇ][AÃ]O)|BAREMA|PONTUA[CÇ][AÃ]O|JULGAMENTO\s+DAS\s+PROPOSTAS)"
            r"(.{40,2600}?)(?=\n?\s*(?:\d+\.\s*(?:PRAZO|VIG[EÊ]NCIA|PAGAMENTO|RECURSO|CONTRAT|DISPOSI[CÇ][OÕ]ES)))",
            re.I | re.S,
        ),
    ],
    "prazo_vigencia_e_pagamento": [
        re.compile(
            r"(?:VIG[EÊ]NCIA|PRAZO\s+DE\s+EXECU[CÇ][AÃ]O|CRONOGRAMA\s+DE\s+DESEMBOLSO|FORMA\s+DE\s+PAGAMENTO|OR[CÇ]AMENTO\s+ESTIMADO|REMUNERA[CÇ][AÃ]O)"
            r"(.{40,2000}?)(?=\n?\s*(?:\d+\.\s*(?:DISPOSI[CÇ][OÕ]ES|RESCIS|PENALID|FORO|ANEXO)))",
            re.I | re.S,
        ),
    ],
    "apresentacao_proposta": [
        re.compile(
            r"(?:ENVIO\s+DAS\s+PROPOSTAS|APRESENTA[CÇ][AÃ]O\s+DA\s+PROPOSTA|INSCRI[CÇ][OÕ]ES|RECEBIMENTO\s+DE\s+PROPOSTAS|SUBMISS[AÃ]O)"
            r"(.{40,1800}?)(?=\n?\s*(?:\d+\.\s*(?:CRIT[EÉ]RIO|JULGAMENTO|RESULTADO|DISPOSI[CÇ][OÕ]ES|ANEXO)))",
            re.I | re.S,
        ),
    ],
}


def sanitize_slug(text: str, max_len: int = 48) -> str:
    s = re.sub(r"[^a-zA-Z0-9_-]+", "_", text).strip("_")
    return s[:max_len] or "doc"


def clean_text(s: str) -> str:
    s = re.sub(r"[ \t]+", " ", s)
    s = re.sub(r"\n{3,}", "\n\n", s)
    return s.strip()


def extract_docx_bytes(raw_bytes: bytes) -> Tuple[str, List[List[List[str]]]]:
    """Extrai texto e tabelas XML de um arquivo .docx em memória."""
    text_parts: List[str] = []
    tables: List[List[List[str]]] = []
    try:
        with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
            if "word/document.xml" not in zf.namelist():
                return "", tables
            root = ET.fromstring(zf.read("word/document.xml"))
            ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
            for p in root.findall(".//w:body/w:p", ns):
                txt = "".join(t.text for t in p.findall(".//w:t", ns) if t.text)
                if txt.strip():
                    text_parts.append(txt.strip())
            for tbl in root.findall(".//w:tbl", ns)[:8]:
                t_rows: List[List[str]] = []
                for tr in tbl.findall(".//w:tr", ns)[:35]:
                    cells = []
                    for tc in tr.findall(".//w:tc", ns)[:10]:
                        ctext = " ".join(
                            "".join(t.text for t in p.findall(".//w:t", ns) if t.text).strip()
                            for p in tc.findall(".//w:p", ns)
                        ).strip()
                        cells.append(ctext)
                    if any(cells):
                        t_rows.append(cells)
                if t_rows:
                    tables.append(t_rows)
    except Exception:
        pass
    return "\n".join(text_parts), tables


def extract_pdf_bytes(
    raw_bytes: Optional[bytes] = None,
    file_path: Optional[str] = None,
    max_text_pages: int = 30,
    max_table_pages: int = 10,
) -> Tuple[str, List[Dict[str, Any]]]:
    """Extrai texto (pymupdf) e tabelas (pdfplumber) de PDF."""
    pages_txt: List[str] = []
    tables_out: List[Dict[str, Any]] = []

    try:
        doc = pymupdf.open(stream=raw_bytes, filetype="pdf") if raw_bytes is not None else pymupdf.open(file_path)
        for i in range(min(max_text_pages, len(doc))):
            pt = (doc[i].get_text("text") or "").strip()
            if pt:
                pages_txt.append(f"[Página {i + 1}]\n{pt}")
        doc.close()
    except Exception:
        pass

    try:
        opener = pdfplumber.open(io.BytesIO(raw_bytes)) if raw_bytes is not None else pdfplumber.open(file_path)
        with opener as pdf:
            for i in range(min(max_table_pages, len(pdf.pages))):
                page = pdf.pages[i]
                extracted_tbls = page.extract_tables() or []
                for tbl in extracted_tbls:
                    cleaned_rows = []
                    for row in tbl[:35]:
                        if not row:
                            continue
                        crow = [(" ".join((c or "").split()))[:180] for c in row[:10]]
                        if any(crow):
                            cleaned_rows.append(crow)
                    if len(cleaned_rows) >= 2:
                        tables_out.append({"page": i + 1, "rows": cleaned_rows})
                        if len(tables_out) >= 12:
                            break
                if len(tables_out) >= 12:
                    break
    except Exception:
        pass

    return "\n\n".join(pages_txt), tables_out


def llamaparse_pdf(file_path: str, api_key: str) -> Optional[str]:
    """Envia PDF para LlamaParse Cloud REST API quando LLAMA_CLOUD_API_KEY é fornecida."""
    headers = {"Authorization": f"Bearer {api_key}"}
    try:
        with open(file_path, "rb") as f:
            r = requests.post(
                "https://api.cloud.llamaindex.ai/api/parsing/upload",
                headers=headers,
                files={"file": (os.path.basename(file_path), f, "application/pdf")},
                data={"language": "pt"},
                timeout=45,
            )
        if r.status_code >= 400:
            return None
        job_id = r.json().get("id")
        if not job_id:
            return None
        for _ in range(30):
            time.sleep(2)
            st = requests.get(
                f"https://api.cloud.llamaindex.ai/api/parsing/job/{job_id}",
                headers=headers,
                timeout=20,
            )
            if st.status_code == 200 and st.json().get("status") == "SUCCESS":
                res = requests.get(
                    f"https://api.cloud.llamaindex.ai/api/parsing/job/{job_id}/result/markdown",
                    headers=headers,
                    timeout=30,
                )
                if res.status_code == 200:
                    return res.json().get("markdown") or res.text
                break
            if st.status_code == 200 and st.json().get("status") in ("ERROR", "FAILED"):
                break
    except Exception:
        return None
    return None


def extract_sections(text: str) -> Dict[str, str]:
    sections: Dict[str, str] = {}
    for key, patterns in SECTION_PATTERNS.items():
        found = ""
        for pat in patterns:
            m = pat.search(text)
            if m:
                found = clean_text(m.group(0))[:2400]
                break
        sections[key] = found
    if not sections.get("objeto") and text:
        sections["objeto"] = clean_text(text[:1200])
    return sections


def process_one(args: Tuple[Dict[str, Any], Optional[str], int]) -> Dict[str, Any]:
    row, llama_key, max_chars = args
    path_str = row["path"]
    ext = os.path.splitext(path_str)[1].lower()

    full_text_parts: List[str] = []
    all_tables: List[Dict[str, Any]] = []
    contained_files: List[str] = []
    parser_engine = "pymupdf+pdfplumber (ready for llamaparse)"

    if ext == ".pdf":
        if llama_key:
            lp_md = llamaparse_pdf(path_str, llama_key)
            if lp_md:
                full_text_parts.append(lp_md)
                parser_engine = "llamaparse-cloud"
        if not full_text_parts:
            txt, tbls = extract_pdf_bytes(file_path=path_str, max_text_pages=30, max_table_pages=10)
            if txt:
                full_text_parts.append(txt)
            all_tables.extend(tbls)
    elif ext == ".zip":
        parser_engine = "zip+pymupdf+docx+pdfplumber (ready for llamaparse)"
        try:
            with zipfile.ZipFile(path_str, "r") as zf:
                names = zf.namelist()
                contained_files = names
                # Prioriza TR/TDR/Especificacao/Carta-Convite primeiro
                ordered = sorted(
                    names,
                    key=lambda n: (
                        0 if re.search(r"(?:tdr|tr|especif|termo|carta|edital)", n, re.I) else 1,
                        n.lower(),
                    ),
                )
                for zn in ordered[:10]:
                    zlow = zn.lower()
                    if zlow.endswith(".pdf"):
                        ztxt, ztbls = extract_pdf_bytes(
                            raw_bytes=zf.read(zn),
                            max_text_pages=25,
                            max_table_pages=6,
                        )
                        if ztxt:
                            full_text_parts.append(f"=== ARQUIVO INTERNO: {zn} ===\n{ztxt}")
                        for tb in ztbls:
                            tb["inner_file"] = zn
                            all_tables.append(tb)
                    elif zlow.endswith(".docx"):
                        dtxt, dtbls = extract_docx_bytes(zf.read(zn))
                        if dtxt:
                            full_text_parts.append(f"=== ARQUIVO INTERNO: {zn} ===\n{dtxt}")
                        for dt in dtbls:
                            all_tables.append({"inner_file": zn, "rows": dt})
        except Exception as exc:
            full_text_parts.append(f"Erro ao extrair ZIP: {exc}")
    elif ext == ".docx":
        parser_engine = "docx-xml"
        raw = Path(path_str).read_bytes()
        dtxt, dtbls = extract_docx_bytes(raw)
        if dtxt:
            full_text_parts.append(dtxt)
        for dt in dtbls:
            all_tables.append({"rows": dt})
    elif ext == ".md":
        parser_engine = "markdown-direct"
        full_text_parts.append(Path(path_str).read_text(encoding="utf-8", errors="ignore"))
    else:
        full_text_parts.append(row.get("snippet") or "")

    full_text = clean_text("\n\n".join(full_text_parts))
    if len(full_text) > max_chars:
        full_text = full_text[:max_chars] + "\n...[truncado para limite de contexto JSON]"

    # Valores monetários
    vals_found: List[Tuple[float, str]] = []
    seen_v = set()
    for m in BRL_RE.findall(full_text):
        s_val = f"R$ {m}"
        if s_val in seen_v:
            continue
        seen_v.add(s_val)
        try:
            num = float(m.replace(".", "").replace(",", "."))
            if num < 200_000_000:
                vals_found.append((num, s_val))
        except Exception:
            pass
    vals_found.sort(key=lambda x: x[0], reverse=True)

    max_brl = vals_found[0][0] if vals_found else float(row.get("max_brl_value") or 0.0)
    max_brl_str = vals_found[0][1] if vals_found else (row.get("max_brl_str") or "")

    all_dates = sorted(set(DATE_RE.findall(full_text)))
    sections = extract_sections(full_text)

    slug = sanitize_slug(os.path.splitext(row["filename"])[0], max_len=45)
    out_name = f"{row['entity']}_{row['year']}_{row['id']}_{slug}.json"
    out_path = EDITAIS_JSON_DIR / out_name

    payload = {
        "id": row["id"],
        "entity": row["entity"],
        "year": row["year"],
        "axis": row["axis"],
        "modality": row["modality"],
        "status_window": row["status_window"],
        "score": round(float(row["score"] or 0), 2),
        "title": row["title"] or row["filename"],
        "filename": row["filename"],
        "local_path": row["path"],
        "source_url": row["url"] or "",
        "parser_engine": parser_engine,
        "extracted_at": datetime.now().isoformat(timespec="seconds"),
        "contained_files": contained_files,
        "financials": {
            "max_value_brl": max_brl,
            "max_value_formatted": max_brl_str,
            "all_values_mentioned": [v[1] for v in vals_found[:20]],
        },
        "dates": {
            "deadline_hint": row.get("deadline_hint") or "",
            "all_dates_mentioned": all_dates[:25],
        },
        "sections": sections,
        "tables": all_tables[:15],
        "full_text": full_text,
    }

    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    return {
        "id": row["id"],
        "json_file": f"editais/{out_name}",
        "entity": row["entity"],
        "year": row["year"],
        "axis": row["axis"],
        "modality": row["modality"],
        "status_window": row["status_window"],
        "score": payload["score"],
        "title": payload["title"][:140],
        "max_value_formatted": max_brl_str,
        "deadline_hint": payload["dates"]["deadline_hint"],
        "tables_count": len(payload["tables"]),
        "text_chars": len(full_text),
        "parser_engine": parser_engine,
    }


def select_top_120(conn: sqlite3.Connection) -> List[Dict[str, Any]]:
    conn.row_factory = sqlite3.Row
    all_relevant = [
        dict(r)
        for r in conn.execute(
            """
            SELECT id, entity, year, filename, path, url, title, axis, modality,
                   status_window, score, env_score, tech_score,
                   max_brl_value, max_brl_str, deadline_hint, snippet
            FROM editais
            WHERE axis != 'OUTROS_SERVICOS'
            """
        ).fetchall()
    ]

    # Filtra fora documentos administrativos secundários que não servem de modelo de proposta
    clean_pool = [
        r for r in all_relevant if not SKIP_NON_EDITAL_RE.search(f"{r['filename']} {r['title']}")
    ]

    selected: List[Dict[str, Any]] = []
    seen_ids = set()

    def add_items(candidates: List[Dict[str, Any]], cap: int) -> None:
        for r in candidates:
            if len(selected) >= 120:
                break
            if r["id"] not in seen_ids:
                seen_ids.add(r["id"])
                selected.append(r)
                cap -= 1
                if cap <= 0:
                    break

    # 1. Todos os potenciais abertos Nov/Dez 2026
    open_items = sorted(
        [r for r in clean_pool if r["status_window"] == "ABERTO_OU_PRAZO_NOV_DEZ_2026"],
        key=lambda x: x["score"],
        reverse=True,
    )
    add_items(open_items, 25)

    # 2. Híbridos TI + Ambiental (2026 primeiro, depois 2025/2024 por score)
    hib_items = sorted(
        [r for r in clean_pool if r["axis"] == "HIBRIDO_TI_AMBIENTAL"],
        key=lambda x: (x["year"], x["modality"] == "PJ", x["score"]),
        reverse=True,
    )
    add_items(hib_items, 72)

    # 3. Top PJ TI & Dados
    ti_pj = sorted(
        [r for r in clean_pool if r["axis"] == "TI_DADOS" and r["modality"] == "PJ"],
        key=lambda x: (x["year"], x["score"]),
        reverse=True,
    )
    add_items(ti_pj, 25)

    # 4. Top PJ Ambiental & Caatinga
    env_pj = sorted(
        [r for r in clean_pool if r["axis"] == "AMBIENTAL_CAATINGA" and r["modality"] == "PJ"],
        key=lambda x: (x["year"], x["score"]),
        reverse=True,
    )
    add_items(env_pj, 30)

    # 5. Preenche até 120 se necessário com maior score restante
    rest = sorted(clean_pool, key=lambda x: (x["year"], x["score"]), reverse=True)
    add_items(rest, 120)

    return selected[:120]


def main() -> None:
    parser = argparse.ArgumentParser(description="Extrator JSON estruturado dos top 120 editais")
    parser.add_argument("--llama-key", default=os.environ.get("LLAMA_CLOUD_API_KEY", ""), help="API key do LlamaParse")
    parser.add_argument("--max-chars", type=int, default=35000, help="Máximo de caracteres de full_text por JSON")
    args = parser.parse_args()

    EDITAIS_JSON_DIR.mkdir(parents=True, exist_ok=True)
    # Limpa extração anterior para evitar órfãos
    for old_f in EDITAIS_JSON_DIR.glob("*.json"):
        old_f.unlink()

    conn = sqlite3.connect(str(DB_PATH))
    selected = select_top_120(conn)
    conn.close()

    print(f"Selecionados {len(selected)} editais/TdRs para extração estruturada em .json...")
    llama_key = args.llama_key.strip() or None
    tasks = [(row, llama_key, args.max_chars) for row in selected]

    index_items: List[Dict[str, Any]] = []
    # Se usar LlamaParse Cloud, 4 workers; localmente, 4 processos paralelos
    with ProcessPoolExecutor(max_workers=4) as pool:
        futs = [pool.submit(process_one, t) for t in tasks]
        for fut in as_completed(futs):
            try:
                index_items.append(fut.result())
            except Exception as exc:
                print(f"[ERR] worker: {exc}")

    index_items.sort(
        key=lambda x: (
            x["status_window"] == "ABERTO_OU_PRAZO_NOV_DEZ_2026",
            x["year"],
            x["score"],
        ),
        reverse=True,
    )

    kb_index = {
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "total_documents": len(index_items),
        "parser_mode": "llamaparse-cloud" if llama_key else "local-pymupdf-pdfplumber-zip-docx",
        "counts_by_axis": {
            "HIBRIDO_TI_AMBIENTAL": sum(1 for i in index_items if i["axis"] == "HIBRIDO_TI_AMBIENTAL"),
            "TI_DADOS": sum(1 for i in index_items if i["axis"] == "TI_DADOS"),
            "AMBIENTAL_CAATINGA": sum(1 for i in index_items if i["axis"] == "AMBIENTAL_CAATINGA"),
        },
        "counts_by_modality": {
            "PJ": sum(1 for i in index_items if i["modality"] == "PJ"),
            "PF_BOLSA_DTI": sum(1 for i in index_items if i["modality"] == "PF_BOLSA_DTI"),
            "PF_CONSULTORIA": sum(1 for i in index_items if i["modality"] == "PF_CONSULTORIA"),
            "INDEFINIDO": sum(1 for i in index_items if i["modality"] == "INDEFINIDO"),
        },
        "documents": index_items,
    }
    INDEX_KB_PATH.write_text(json.dumps(kb_index, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"CONCLUIDO: {len(index_items)} JSONs em {EDITAIS_JSON_DIR} + {INDEX_KB_PATH}")


if __name__ == "__main__":
    main()
