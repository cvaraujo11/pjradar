#!/usr/bin/env python3
"""
Etapa 3.2: Auditoria de limpeza (0 bytes / HTML disfarçado de PDF / lixo estático),
regeneração dos manifestos por entidade/ano e geração do índice geral
INDICE_GERAL_EDITAIS_2024_2026.md e INDICE_GERAL_EDITAIS_2024_2026.json.
"""

from __future__ import annotations

import json
import os
import re
import sys
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List

sys.path.insert(0, "/home/eu/Área de trabalho/pjneles")
import _scraper_utils as u

ROOT = u.ROOT_DIR
YEARS = u.VALID_YEARS

HIGHLIGHT_KW = re.compile(
    r"(?:engenharia[-_ ]?de[-_ ]?dados|dados|etl|software|sistema|web|api|ti\b|tic|python|postgres|ia\b|llm|"
    r"caatinga|semi[aá]rido|raso[-_ ]?da[-_ ]?catarina|icmbio|conserva[cç][aã]o|biodiversidade|"
    r"ambiental|ecolog|flora|fauna|restaura[cç][aã]o|consultoria|tdr|termo[-_ ]?de[-_ ]?refer[eê]ncia|"
    r"pessoa[-_ ]?jur[ií]dica|\bpj\b|recaatingar|fundo[-_ ]?de[-_ ]?pasto|socioambiental|geoprocessamento)",
    re.I,
)


def is_corrupt_or_html_file(path: Path) -> bool:
    try:
        size = path.stat().st_size
        if size == 0:
            return True
        ext = path.suffix.lower()
        if ext == ".md":
            return size < 20
        with path.open("rb") as f:
            head = f.read(2048)
        if ext in (".pdf", ".zip", ".doc", ".docx", ".xls", ".xlsx", ".rar"):
            if size < 400:
                return True
            low = head.lstrip().lower()
            if low.startswith(b"<!doctype html") or low.startswith(b"<html"):
                return True
            if ext == ".pdf" and b"%PDF-" not in head:
                return True
        return False
    except Exception:
        return False


def main() -> None:
    entities = sorted(
        [
            d
            for d in os.listdir(ROOT)
            if (ROOT / d).is_dir() and not d.startswith(".") and not d.startswith("_")
        ]
    )

    removed_files: List[str] = []
    summary_rows: List[Dict[str, Any]] = []
    highlights_2026: List[Dict[str, str]] = []

    for ent in entities:
        ent_dir = ROOT / ent
        existing_manifest_path = ent_dir / "manifesto.json"
        url_lookup: Dict[str, Dict[str, Any]] = {}
        notes = ""
        if existing_manifest_path.exists():
            try:
                mdata = json.loads(existing_manifest_path.read_text(encoding="utf-8"))
                notes = mdata.get("notes") or ""
                for rec in mdata.get("records") or []:
                    p = rec.get("path") or ""
                    if p:
                        url_lookup[os.path.abspath(p)] = rec
                        url_lookup[os.path.basename(p)] = rec
            except Exception:
                pass

        counts_files: Dict[str, int] = {y: 0 for y in YEARS}
        counts_sheets: Dict[str, int] = {y: 0 for y in YEARS}
        counts_total: Dict[str, int] = {y: 0 for y in YEARS}
        total_bytes = 0
        final_records: List[Dict[str, Any]] = []

        for y in YEARS:
            yp = ent_dir / y
            yp.mkdir(parents=True, exist_ok=True)
            for fname in sorted(os.listdir(yp)):
                if fname in ("manifesto.json", "RESUMO_EDITAIS.md"):
                    continue
                fpath = yp / fname
                if not fpath.is_file():
                    continue
                if is_corrupt_or_html_file(fpath):
                    removed_files.append(str(fpath))
                    try:
                        fpath.unlink()
                    except Exception:
                        pass
                    continue

                fsize = fpath.stat().st_size
                total_bytes += fsize
                is_sheet = fpath.suffix.lower() == ".md"
                if is_sheet:
                    counts_sheets[y] += 1
                else:
                    counts_files[y] += 1
                counts_total[y] += 1

                rec_meta = url_lookup.get(str(fpath.resolve())) or url_lookup.get(fname) or {}
                title = rec_meta.get("title") or fname
                src_url = rec_meta.get("url") or ""

                final_records.append(
                    {
                        "status": "sheet_saved" if is_sheet else "downloaded",
                        "year": y,
                        "title": title,
                        "url": src_url,
                        "path": str(fpath),
                        "size": fsize,
                    }
                )

                if y == "2026" and HIGHLIGHT_KW.search(f"{fname} {title}"):
                    if len(highlights_2026) < 250:
                        highlights_2026.append(
                            {
                                "entity": ent,
                                "year": y,
                                "file": fname,
                                "title": str(title)[:130],
                                "path": str(fpath),
                                "url": src_url,
                            }
                        )

        # Atualiza manifesto e RESUMO_EDITAIS.md da entidade e de cada subpasta de ano
        u.save_entity_manifest(ent, final_records, notes=notes)

        summary_rows.append(
            {
                "entity": ent,
                "2024": counts_total["2024"],
                "2025": counts_total["2025"],
                "2026": counts_total["2026"],
                "total": sum(counts_total.values()),
                "binary_docs": sum(counts_files.values()),
                "md_sheets": sum(counts_sheets.values()),
                "size_mb": round(total_bytes / (1024 * 1024), 2),
                "notes": notes,
            }
        )

    # Totais gerais
    grand_2024 = sum(r["2024"] for r in summary_rows)
    grand_2025 = sum(r["2025"] for r in summary_rows)
    grand_2026 = sum(r["2026"] for r in summary_rows)
    grand_total = sum(r["total"] for r in summary_rows)
    grand_bin = sum(r["binary_docs"] for r in summary_rows)
    grand_sheets = sum(r["md_sheets"] for r in summary_rows)
    grand_mb = round(sum(r["size_mb"] for r in summary_rows), 2)

    now_iso = datetime.now().isoformat(timespec="seconds")
    index_json = {
        "generated_at": now_iso,
        "period": "2024-01-01 to 2026-11-21",
        "total_entities": len(summary_rows),
        "totals": {
            "2024": grand_2024,
            "2025": grand_2025,
            "2026": grand_2026,
            "total_items": grand_total,
            "binary_documents": grand_bin,
            "markdown_sheets": grand_sheets,
            "total_size_mb": grand_mb,
            "corrupt_removed": len(removed_files),
        },
        "entities": summary_rows,
        "highlights_2026_sample": highlights_2026[:80],
    }

    (ROOT / "INDICE_GERAL_EDITAIS_2024_2026.json").write_text(
        json.dumps(index_json, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    md_lines = [
        "# Índice Geral de Editais, Termos de Referência e Chamadas (2024–2026)",
        "",
        f"- **Gerado em:** {now_iso}",
        f"- **Período coberto:** 01/01/2024 a 21/11/2026",
        f"- **Entidades organizadas:** {len(summary_rows)}",
        f"- **Total de itens em disco:** {grand_total} ({grand_bin} documentos binários PDF/ZIP/DOCX/XLSX + {grand_sheets} fichas `.md`)",
        f"- **Volume total:** {grand_mb:.2f} MB",
        f"- **Arquivos inválidos/corrompidos removidos na auditoria:** {len(removed_files)}",
        "",
        "## Resumo por Entidade e Ano",
        "",
        "| Entidade | 2024 | 2025 | 2026 | Total | Binários | Fichas `.md` | Tamanho (MB) |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for r in summary_rows:
        md_lines.append(
            f"| [{r['entity']}](file://{ROOT / r['entity'] / 'RESUMO_EDITAIS.md'}) "
            f"| {r['2024']} | {r['2025']} | {r['2026']} | **{r['total']}** "
            f"| {r['binary_docs']} | {r['md_sheets']} | {r['size_mb']:.2f} |"
        )
    md_lines.append(
        f"| **TOTAL GERAL** | **{grand_2024}** | **{grand_2025}** | **{grand_2026}** "
        f"| **{grand_total}** | **{grand_bin}** | **{grand_sheets}** | **{grand_mb:.2f}** |"
    )

    # Destaques 2026 para serviços técnicos / TI / dados / gestão ambiental / Caatinga
    md_lines.extend(
        [
            "",
            "## Amostra de Destaques 2026 (TI, Dados, PJ, Caatinga e Gestão Ambiental)",
            "",
        ]
    )
    seen_hl = set()
    added_hl = 0
    for h in highlights_2026:
        key = (h["entity"], h["file"])
        if key in seen_hl:
            continue
        seen_hl.add(key)
        md_lines.append(
            f"- **[{h['entity']}]** `{h['file']}` — {h['title']}"
            + (f" ([origem]({h['url']}))" if h["url"] else "")
        )
        added_hl += 1
        if added_hl >= 80:
            break

    # Notas de indisponibilidade
    offline = [r for r in summary_rows if r["total"] == 0]
    if offline:
        md_lines.extend(["", "## Entidades sem arquivos publicados ou inacessíveis na origem", ""])
        for r in offline:
            md_lines.append(f"- **{r['entity']}**: {r['notes'] or 'Sem registros públicos encontrados no período 2024–2026.'}")

    (ROOT / "INDICE_GERAL_EDITAIS_2024_2026.md").write_text("\n".join(md_lines), encoding="utf-8")
    print(f"AUDIT DONE: entities={len(summary_rows)}, total_items={grand_total}, bin={grand_bin}, sheets={grand_sheets}, removed={len(removed_files)}, size_mb={grand_mb}")


if __name__ == "__main__":
    main()
