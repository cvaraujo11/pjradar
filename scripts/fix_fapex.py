#!/usr/bin/env python3
"""Coleta completa dos editais e licitações da FAPEX (2024–2026)."""
from __future__ import annotations

import os
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Dict, List, Set, Tuple
from urllib.parse import urlparse

import lxml.html as lxml_html

sys.path.insert(0, "/home/eu/Área de trabalho/pjneles")
import _scraper_utils as u


def clean_dom_text(doc) -> str:
    # Remove scripts e styles antes de extrair texto
    for bad in doc.xpath("//script|//style|//noscript"):
        bad.drop_tree()
    return " ".join(doc.text_content().split())


def main() -> None:
    entity = "FAPEX"
    sess = u.get_session()
    u.ensure_dirs(entity)

    detail_map: Dict[str, Tuple[str, str]] = {}  # url -> (year, title)

    # 1. Paginar Editais (/p/1, /p/2, ...)
    for page in range(1, 30):
        idx_url = (
            "https://fapex.org.br/Fapex/Site/Principal/Edital/index"
            if page == 1
            else f"https://fapex.org.br/Fapex/Site/Principal/Edital/index/p/{page}"
        )
        try:
            r = sess.get(idx_url, timeout=18)
            if r.status_code != 200:
                break
            doc = lxml_html.fromstring(r.text)
            anchors = doc.xpath("//a[contains(@href, '/Edital/detalhe/id/')]")
            if not anchors:
                break
            new_on_page = 0
            page_years: List[int] = []
            for a in anchors:
                href = a.get("href") or ""
                if href in detail_map:
                    continue
                node = a
                card_text = ""
                for _ in range(4):
                    if node.getparent() is not None:
                        node = node.getparent()
                        t = " ".join(node.text_content().split())
                        if "Lançamento:" in t or len(t) > 60:
                            card_text = t
                            if "Lançamento:" in t:
                                break
                dates = re.findall(r"\b\d{2}/\d{2}/(20\d{2})\b", card_text)
                for dy in dates:
                    page_years.append(int(dy))
                y = u.detect_year(href, title=card_text[:250], text=card_text)
                if y in u.VALID_YEARS:
                    detail_map[href] = (y, card_text[:180])
                    new_on_page += 1
            if new_on_page == 0 and page > 1:
                break
            if page_years and max(page_years) < 2024:
                break
        except Exception:
            break

    # 2. Portal da Licitação FAPEX (home + categorias)
    lic_roots = ["https://fapex.org.br/Fapex/PortalLicitacao/Principal/Home/index"]
    try:
        r_home = sess.get(lic_roots[0], timeout=18)
        if r_home.status_code == 200:
            for linfo in u.extract_links_from_html(r_home.text, lic_roots[0]):
                lu = linfo["url"]
                if "/PortalLicitacao/Principal/Licitacao/index/" in lu and lu not in lic_roots:
                    lic_roots.append(lu)
    except Exception:
        pass

    for lr in lic_roots:
        for page in range(1, 15):
            pu = lr if page == 1 else f"{lr.rstrip('/')}/p/{page}"
            try:
                r = sess.get(pu, timeout=18)
                if r.status_code != 200:
                    break
                doc = lxml_html.fromstring(r.text)
                anchors = doc.xpath("//a[contains(@href, '/Licitacao/detalhe/id/')]")
                if not anchors:
                    break
                new_here = 0
                page_years = []
                for a in anchors:
                    href = a.get("href") or ""
                    if href in detail_map:
                        continue
                    node = a
                    card_text = ""
                    for _ in range(4):
                        if node.getparent() is not None:
                            node = node.getparent()
                            t = " ".join(node.text_content().split())
                            if len(t) > 40:
                                card_text = t
                                if re.search(r"\d{2}/\d{2}/20\d{2}", t):
                                    break
                    dates = re.findall(r"\b\d{2}/\d{2}/(20\d{2})\b", card_text)
                    for dy in dates:
                        page_years.append(int(dy))
                    y = u.detect_year(href, title=card_text[:250], text=card_text)
                    if y in u.VALID_YEARS:
                        detail_map[href] = (y, card_text[:180])
                        new_here += 1
                if new_here == 0:
                    break
                if page_years and max(page_years) < 2024:
                    break
            except Exception:
                break

    print(f"FAPEX detail pages 2024-2026 discovered: {len(detail_map)}")

    candidates: List[Dict[str, Any]] = []
    seen_docs: Set[str] = set()

    def scan_detail(item: Tuple[str, Tuple[str, str]]) -> List[Dict[str, Any]]:
        durl, (hint_y, hint_title) = item
        out = []
        try:
            r = sess.get(durl, timeout=18)
            if r.status_code != 200:
                return out
            doc = lxml_html.fromstring(r.text)
            body_clean = clean_dom_text(doc)
            y = u.detect_year(durl, title=hint_title, text=body_clean[:2000], date_str=hint_y) or hint_y
            if y not in u.VALID_YEARS:
                return out
            did = durl.rstrip("/").split("/")[-1]
            for linfo in u.extract_links_from_html(r.text, durl):
                lu = linfo["url"]
                ext = os.path.splitext(urlparse(lu).path)[1].lower()
                if ext in u.DOC_EXTENSIONS and not u.is_institutional_noise(lu, linfo["text"]):
                    out.append(
                        {
                            "url": lu,
                            "year": y,
                            "title": hint_title or linfo["text"],
                            "filename_hint": f"FAPEX_{y}_{did}_{linfo['text'][:45]}{ext}",
                            "source_page": durl,
                            "referer": durl,
                        }
                    )
        except Exception:
            pass
        return out

    with ThreadPoolExecutor(max_workers=12) as pool:
        for res in pool.map(scan_detail, list(detail_map.items())):
            for it in res:
                if it["url"] not in seen_docs:
                    seen_docs.add(it["url"])
                    candidates.append(it)

    dl_res = u.parallel_download(candidates, entity, max_workers=12, session=sess) if candidates else []
    print(f"FAPEX download results: total={len(dl_res)}, ok={sum(1 for x in dl_res if x.get('status') in ('downloaded','exists'))}")


if __name__ == "__main__":
    main()
