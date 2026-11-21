#!/usr/bin/env python3
"""
Gera migrations/0002_seed_kb.sql a partir de knowledge_base/editais/*.json
para popular as tabelas editais, editais_fts e a primeira edição de newsletters no D1.
"""

from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List

ROOT = Path("/home/eu/Área de trabalho/pjneles")
KB_INDEX = ROOT / "knowledge_base" / "index_knowledge_base.json"
KB_EDITAIS_DIR = ROOT / "knowledge_base" / "editais"
OUT_SQL = ROOT / "migrations" / "0002_seed_kb.sql"


def sql_str(val: Any, max_len: int = 0) -> str:
    s = str(val or "")
    if max_len and len(s) > max_len:
        s = s[:max_len]
    # Usa hex literal CAST(X'...' AS TEXT) para evitar quebras do splitter sql.ingest do Wrangler
    # com aspas, ponto-e-vírgula ou quebras de linha no meio do texto dos PDFs.
    hex_val = s.encode("utf-8", errors="ignore").hex()
    return f"CAST(X'{hex_val}' AS TEXT)"


def main() -> None:
    if not KB_INDEX.exists():
        raise FileNotFoundError(f"Arquivo não encontrado: {KB_INDEX}")

    idx = json.loads(KB_INDEX.read_text(encoding="utf-8"))
    docs_meta = idx.get("documents") or []

    lines: List[str] = [
        "-- Seed automático gerado por scripts/prepare_d1_seed.py",
        "DELETE FROM editais_fts;",
        "DELETE FROM editais;",
    ]

    open_items: List[Dict[str, Any]] = []
    count = 0

    for dm in docs_meta:
        jpath = ROOT / "knowledge_base" / dm["json_file"]
        if not jpath.exists():
            continue
        data = json.loads(jpath.read_text(encoding="utf-8"))
        eid = int(data["id"])
        entity = data["entity"]
        year = str(data["year"])
        axis = data["axis"]
        modality = data["modality"]
        status_window = data["status_window"]
        score = float(data.get("score") or 0)
        title = data.get("title") or data["filename"]
        filename = data["filename"]
        source_url = data.get("source_url") or ""
        r2_key = dm["json_file"]
        fin = data.get("financials") or {}
        max_brl = float(fin.get("max_value_brl") or 0)
        max_brl_str = fin.get("max_value_formatted") or ""
        deadline_hint = (data.get("dates") or {}).get("deadline_hint") or ""
        sec = data.get("sections") or {}
        objeto = sec.get("objeto") or ""
        habilitacao = sec.get("habilitacao_e_qualificacao_tecnica") or ""
        criterios = sec.get("criterios_avaliacao_e_barema") or ""
        tables_json = json.dumps(data.get("tables") or [], ensure_ascii=False)
        if len(tables_json) > 12000:
            tables_json = json.dumps((data.get("tables") or [])[:4], ensure_ascii=False)[:12000]
        full_text = data.get("full_text") or ""
        updated_at = data.get("extracted_at") or datetime.now().isoformat(timespec="seconds")

        lines.append(
            "INSERT OR REPLACE INTO editais ("
            "id, entity, year, axis, modality, status_window, score, title, filename, source_url, "
            "r2_key, max_value_brl, max_value_str, deadline_hint, objeto, habilitacao, criterios, "
            "tables_json, full_text, updated_at"
            ") VALUES ("
            f"{eid}, {sql_str(entity)}, {sql_str(year)}, {sql_str(axis)}, {sql_str(modality)}, "
            f"{sql_str(status_window)}, {score}, {sql_str(title, 300)}, {sql_str(filename, 260)}, "
            f"{sql_str(source_url, 600)}, {sql_str(r2_key, 300)}, {max_brl}, {sql_str(max_brl_str, 60)}, "
            f"{sql_str(deadline_hint, 160)}, {sql_str(objeto, 2000)}, {sql_str(habilitacao, 2000)}, "
            f"{sql_str(criterios, 2000)}, {sql_str(tables_json, 8000)}, {sql_str(full_text, 8000)}, "
            f"{sql_str(updated_at)}"
            ");"
        )
        lines.append(
            "INSERT INTO editais_fts (edital_id, entity, year, axis, modality, title, objeto, habilitacao, full_text) "
            f"VALUES ({eid}, {sql_str(entity)}, {sql_str(year)}, {sql_str(axis)}, {sql_str(modality)}, "
            f"{sql_str(title, 300)}, {sql_str(objeto, 2000)}, {sql_str(habilitacao, 2000)}, {sql_str(full_text, 6000)});"
        )
        count += 1

        if status_window == "ABERTO_OU_PRAZO_NOV_DEZ_2026":
            open_items.append(
                {
                    "id": eid,
                    "entity": entity,
                    "year": year,
                    "axis": axis,
                    "modality": modality,
                    "title": title[:140],
                    "max_value_formatted": max_brl_str,
                    "deadline_hint": deadline_hint,
                    "source_url": source_url,
                }
            )

    # Seed da primeira Newsletter semanal com base na varredura de 21/11/2026
    digest_lines = [
        "# Radar PJRadar — Edição Inicial (Semana 21/11/2026)",
        "",
        f"Base carregada com **{count} editais/TdRs estruturados** (2024–2026), destacando **{len(open_items)} oportunidades com prazos em Nov/Dez 2026**:",
        "",
    ]
    for it in open_items[:15]:
        val_txt = f" | Valor: **{it['max_value_formatted']}**" if it["max_value_formatted"] else ""
        dl_txt = f" | Prazo: `{it['deadline_hint']}`" if it["deadline_hint"] else ""
        digest_lines.append(
            f"- **[{it['entity']} · {it['modality']} · {it['axis']}]** {it['title']}{val_txt}{dl_txt}"
        )

    lines.append(
        "INSERT INTO newsletters (week_label, created_at, new_count, digest_markdown, items_json) "
        "SELECT '2026-W47 (21/11/2026)', "
        f"{sql_str(datetime.now().isoformat(timespec='seconds'))}, "
        f"{len(open_items)}, "
        f"{sql_str(chr(10).join(digest_lines))}, "
        f"{sql_str(json.dumps(open_items, ensure_ascii=False))} "
        "WHERE NOT EXISTS (SELECT 1 FROM newsletters);"
    )

    OUT_SQL.parent.mkdir(parents=True, exist_ok=True)
    OUT_SQL.write_text("\n".join(lines), encoding="utf-8")
    size_mb = OUT_SQL.stat().st_size / (1024 * 1024)
    print(f"Seed SQL gerado: {OUT_SQL} ({count} editais, {size_mb:.2f} MB)")


if __name__ == "__main__":
    main()
