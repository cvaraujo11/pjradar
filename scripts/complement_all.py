#!/usr/bin/env python3
"""
Etapa 3.1: Coleta complementar multithreaded de documentos binários (2024–2026)
para todas as entidades com cobertura parcial ou estruturas dinâmicas/específicas.
"""

from __future__ import annotations

import json
import os
import re
import sys
import traceback
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple
from urllib.parse import unquote, urljoin, urlparse

import lxml.html as lxml_html

sys.path.insert(0, "/home/eu/Área de trabalho/pjneles")
import _scraper_utils as u

EDITAL_KW_RE = re.compile(
    r"(?:edital|sele[cç]|chamad|termo|tdr|\btr[-_]|cotac|convite|licit|preg[aã]o|"
    r"bolsa|consultor|processo|anexo|resultado|errata|homolog|compra|aquisi|"
    r"vaga|projeto|servi[cç]|retifica|ata[-_ ]|dispensa|credenciamento|"
    r"concorr[eê]ncia|tomada|classifica|inscric|prorrog|recurso|gabarito|"
    r"contrat|plano[-_ ]?de[-_ ]?trabalho|recaatingar|floresta)",
    re.I,
)

NOISE_EXTRA_RE = re.compile(
    r"(?:igualdade[-_ ]?salarial|folder|cartilha|livro|guia[-_ ]?de[-_ ]?boas|"
    r"logo|banner|revista|boletim[-_ ]?epidemi|calendario[-_ ]?academico|"
    r"cardapio|manual[-_ ]?do[-_ ]?aluno|portaria[-_ ]?de[-_ ]?ferias)",
    re.I,
)


def is_relevant_doc(url: str, title: str = "") -> bool:
    path_low = unquote(urlparse(url).path).lower()
    ext = os.path.splitext(path_low)[1]
    if ext not in (".pdf", ".zip", ".rar", ".doc", ".docx", ".xls", ".xlsx", ".odt", ".csv"):
        return False
    if u.is_institutional_noise(url, title):
        return False
    combined = f"{path_low} {title}"
    if NOISE_EXTRA_RE.search(combined) and not EDITAL_KW_RE.search(combined):
        return False
    return bool(EDITAL_KW_RE.search(combined))


def strip_html(html_str: str) -> str:
    if not html_str:
        return ""
    try:
        return " ".join(lxml_html.fromstring(html_str).text_content().split())
    except Exception:
        return re.sub(r"<[^>]+>", " ", html_str)


def fetch_wp_paginated(
    sess,
    endpoint_url: str,
    params: Dict[str, Any],
    max_pages: int = 80,
) -> List[Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    for page in range(1, max_pages + 1):
        p = {**params, "page": page}
        try:
            r = sess.get(endpoint_url, params=p, timeout=20)
            if r.status_code != 200:
                break
            if "json" not in (r.headers.get("Content-Type") or "").lower():
                break
            data = r.json()
            if not isinstance(data, list) or not data:
                break
            items.extend(data)
            tot = int(r.headers.get("X-WP-TotalPages", "1") or "1")
            if page >= tot:
                break
        except Exception:
            break
    return items


def collect_wp_media_and_cpts(
    entity_slug: str,
    wp_api_base: str,
    cpts: Optional[List[str]] = None,
    extra_pages: Optional[List[str]] = None,
    strict_kw: bool = True,
) -> List[Dict[str, Any]]:
    """Coleta PDFs/anexos via WP REST API (media mime_type=application/pdf + CPTs) e páginas extras."""
    sess = u.get_session()
    u.ensure_dirs(entity_slug)
    candidates: List[Dict[str, Any]] = []
    sheets: List[Dict[str, Any]] = []
    seen_urls: Set[str] = set()

    # 1. Media (PDFs >= 2024)
    media_ep = f"{wp_api_base.rstrip('/')}/wp/v2/media"
    for mime in ("application/pdf", "application/zip", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"):
        m_items = fetch_wp_paginated(
            sess,
            media_ep,
            {"after": "2024-01-01T00:00:00", "per_page": 100, "mime_type": mime},
            max_pages=60,
        )
        for m in m_items:
            src = m.get("source_url") or ""
            if not src or src in seen_urls:
                continue
            title = strip_html((m.get("title") or {}).get("rendered") or "")
            date_str = m.get("date") or ""
            if strict_kw and not is_relevant_doc(src, title):
                continue
            if not strict_kw and u.is_institutional_noise(src, title):
                continue
            year = u.detect_year(src, title=title, date_str=date_str)
            if year in u.VALID_YEARS:
                seen_urls.add(src)
                candidates.append(
                    {
                        "url": src,
                        "year": year,
                        "title": title or os.path.basename(urlparse(src).path),
                        "source_page": m.get("link") or wp_api_base,
                    }
                )

    # 2. CPTs & posts (>= 2024)
    for cpt in (cpts or []):
        cpt_ep = f"{wp_api_base.rstrip('/')}/wp/v2/{cpt}"
        p_items = fetch_wp_paginated(
            sess,
            cpt_ep,
            {"after": "2024-01-01T00:00:00", "per_page": 100},
            max_pages=40,
        )
        for p in p_items:
            link = p.get("link") or ""
            title = strip_html((p.get("title") or {}).get("rendered") or "")
            date_str = p.get("date") or ""
            content_html = (p.get("content") or {}).get("rendered") or ""
            year = u.detect_year(link, title=title, text=strip_html(content_html)[:600], date_str=date_str)
            if year not in u.VALID_YEARS:
                continue

            # Extrai links de documentos do content.rendered
            found_doc = False
            if content_html:
                for linfo in u.extract_links_from_html(content_html, link or wp_api_base):
                    doc_url = linfo["url"]
                    if doc_url in seen_urls:
                        found_doc = True
                        continue
                    ext = os.path.splitext(urlparse(doc_url).path)[1].lower()
                    if ext in u.DOC_EXTENSIONS and not u.is_institutional_noise(doc_url, linfo["text"]):
                        doc_year = u.detect_year(doc_url, title=linfo["text"] or title, date_str=date_str) or year
                        seen_urls.add(doc_url)
                        candidates.append(
                            {
                                "url": doc_url,
                                "year": doc_year,
                                "title": f"{title} - {linfo['text']}".strip(" -"),
                                "source_page": link,
                            }
                        )
                        found_doc = True

            # Se for CPT específico de edital/vaga/licitacao e não tiver PDF anexado, checa URL da página ou salva ficha
            if not found_doc and cpt in ("vaga", "selection_processes", "bolsista_processes", "purchase", "edital-inovacao", "_licitacoes", "trabalhe-conosco"):
                if link:
                    try:
                        rp = sess.get(link, timeout=15)
                        if rp.status_code == 200:
                            for linfo in u.extract_links_from_html(rp.text, link):
                                doc_url = linfo["url"]
                                ext = os.path.splitext(urlparse(doc_url).path)[1].lower()
                                if ext in u.DOC_EXTENSIONS and not u.is_institutional_noise(doc_url, linfo["text"]):
                                    if doc_url not in seen_urls:
                                        doc_year = u.detect_year(doc_url, title=linfo["text"] or title, date_str=date_str) or year
                                        seen_urls.add(doc_url)
                                        candidates.append(
                                            {
                                                "url": doc_url,
                                                "year": doc_year,
                                                "title": f"{title} - {linfo['text']}".strip(" -"),
                                                "source_page": link,
                                            }
                                        )
                                        found_doc = True
                            if not found_doc:
                                txt = strip_html(rp.text)
                                slug_f = u.sanitize_filename(f"{cpt}_{p.get('id','')}_{title[:60]}", default_ext=".md")
                                spath = u.save_edital_sheet(entity_slug, year, slug_f, title, link, txt[:4000])
                                if spath:
                                    sheets.append({"status": "sheet_saved", "year": year, "title": title, "url": link, "path": str(spath)})
                    except Exception:
                        pass

    # 3. Extra HTML pages
    for page_url in (extra_pages or []):
        try:
            r = sess.get(page_url, timeout=18)
            if r.status_code != 200:
                continue
            for linfo in u.extract_links_from_html(r.text, r.url):
                doc_url = linfo["url"]
                if doc_url in seen_urls:
                    continue
                if is_relevant_doc(doc_url, linfo["text"]):
                    year = u.detect_year(doc_url, title=linfo["text"], text=linfo["context"])
                    if year in u.VALID_YEARS:
                        seen_urls.add(doc_url)
                        candidates.append(
                            {
                                "url": doc_url,
                                "year": year,
                                "title": linfo["text"] or os.path.basename(urlparse(doc_url).path),
                                "source_page": page_url,
                            }
                        )
        except Exception:
            continue

    dl_res = u.parallel_download(candidates, entity_slug, max_workers=10, session=sess) if candidates else []
    return dl_res + sheets


def collect_funbio() -> List[Dict[str, Any]]:
    entity = "FUNBIO"
    sess = u.get_session()
    u.ensure_dirs(entity)

    sitemaps = [
        "https://www.funbio.org.br/compras_contratacoes-sitemap.xml",
        "https://www.funbio.org.br/editaiscpt-sitemap.xml",
        "https://www.funbio.org.br/chamadas_de_projetos-sitemap.xml",
        "https://www.funbio.org.br/bolsa_funbio-sitemap.xml",
    ]
    pages_to_visit: Dict[str, str] = {}
    for sm in sitemaps:
        try:
            r = sess.get(sm, timeout=20)
            if r.status_code == 200:
                _, entries = u._parse_sitemap_xml(r.content)
                for e in entries:
                    lm = e.get("lastmod", "")
                    loc = e.get("loc", "")
                    if not loc:
                        continue
                    y = u.detect_year(loc, date_str=lm)
                    if y in u.VALID_YEARS or (lm and lm[:4] in u.VALID_YEARS):
                        pages_to_visit[loc] = y or lm[:4]
        except Exception:
            pass

    # Também inclui páginas recentes de chamadas.funbio.org.br e /compras-e-contratacoes/
    chamadas_pages = ["https://chamadas.funbio.org.br/"]
    for cp in chamadas_pages:
        try:
            r = sess.get(cp, timeout=18)
            if r.status_code == 200:
                for linfo in u.extract_links_from_html(r.text, cp):
                    lu = linfo["url"]
                    if "chamadas.funbio.org.br" in lu and lu not in pages_to_visit:
                        if any(k in lu.lower() for k in ("edital", "chamada", "2024", "2025", "2026", "sele")):
                            pages_to_visit[lu] = u.detect_year(lu, title=linfo["text"], text=linfo["context"]) or "2026"
        except Exception:
            pass

    candidates: List[Dict[str, Any]] = []
    sheets: List[Dict[str, Any]] = []
    seen_docs: Set[str] = set()

    def scan_funbio_page(url: str, hint_year: str) -> Tuple[List[Dict[str, Any]], Optional[Dict[str, Any]]]:
        docs: List[Dict[str, Any]] = []
        sheet: Optional[Dict[str, Any]] = None
        try:
            r = sess.get(url, timeout=20)
            if r.status_code != 200:
                return docs, sheet
            doc = lxml_html.fromstring(r.text)
            title = " ".join(doc.xpath("//h1//text()")).strip() or " ".join(doc.xpath("//title/text()")).strip()
            body_text = " ".join(doc.xpath("//main//text() | //article//text() | //body//text()"))
            body_text = " ".join(body_text.split())
            # Extrai ano preferencialmente do título/slug/data da página
            y = u.detect_year(url, title=title, text=body_text[:1000], date_str=hint_year) or hint_year
            if y not in u.VALID_YEARS:
                return docs, sheet

            for linfo in u.extract_links_from_html(r.text, url):
                href = linfo["url"]
                ext = os.path.splitext(urlparse(href).path)[1].lower()
                if ext in u.DOC_EXTENSIONS and not u.is_institutional_noise(href, linfo["text"]):
                    dy = u.detect_year(href, title=linfo["text"] or title, date_str=y) or y
                    if dy in u.VALID_YEARS:
                        docs.append(
                            {
                                "url": href,
                                "year": dy,
                                "title": f"{title[:90]} - {linfo['text']}".strip(" -"),
                                "source_page": url,
                                "referer": url,
                            }
                        )
            if not docs:
                slug = urlparse(url).path.strip("/").split("/")[-1] or "funbio_item"
                sp = u.save_edital_sheet(entity, y, slug, title, url, body_text[:5000])
                if sp:
                    sheet = {"status": "sheet_saved", "year": y, "title": title, "url": url, "path": str(sp)}
        except Exception:
            pass
        return docs, sheet

    with ThreadPoolExecutor(max_workers=12) as pool:
        futs = [pool.submit(scan_funbio_page, url, hy) for url, hy in pages_to_visit.items()]
        for fut in as_completed(futs):
            docs, sh = fut.result()
            for d in docs:
                if d["url"] not in seen_docs:
                    seen_docs.add(d["url"])
                    candidates.append(d)
            if sh:
                sheets.append(sh)

    dl_res = u.parallel_download(candidates, entity, max_workers=12, session=sess)
    return dl_res + sheets


def collect_fapex() -> List[Dict[str, Any]]:
    entity = "FAPEX"
    sess = u.get_session()
    u.ensure_dirs(entity)
    detail_urls: Set[str] = set()

    for idx_url in [
        "https://fapex.org.br/Fapex/Site/Principal/Edital/index",
        "https://fapex.org.br/Fapex/PortalLicitacao/Principal/Home/index",
    ]:
        try:
            r = sess.get(idx_url, timeout=20)
            if r.status_code == 200:
                for linfo in u.extract_links_from_html(r.text, idx_url):
                    lu = linfo["url"]
                    if "/Edital/detalhe/id/" in lu or "/detalhe/" in lu:
                        detail_urls.add(lu)
        except Exception:
            pass

    candidates: List[Dict[str, Any]] = []
    seen_docs: Set[str] = set()

    def scan_detail(durl: str) -> List[Dict[str, Any]]:
        out = []
        try:
            r = sess.get(durl, timeout=18)
            if r.status_code != 200:
                return out
            doc = lxml_html.fromstring(r.text)
            text = " ".join(doc.text_content().split())
            title = " ".join(doc.xpath("//h1//text() | //h2//text() | //h3//text()")).strip()[:160]
            y = u.detect_year(durl, title=title, text=text[:1500])
            if y not in u.VALID_YEARS:
                return out
            for linfo in u.extract_links_from_html(r.text, durl):
                lu = linfo["url"]
                ext = os.path.splitext(urlparse(lu).path)[1].lower()
                if ext in u.DOC_EXTENSIONS and not u.is_institutional_noise(lu, linfo["text"]):
                    out.append(
                        {
                            "url": lu,
                            "year": y,
                            "title": title or linfo["text"],
                            "filename_hint": f"FAPEX_{y}_{durl.split('/')[-1]}_{linfo['text'][:40]}{ext}",
                            "source_page": durl,
                            "referer": durl,
                        }
                    )
        except Exception:
            pass
        return out

    with ThreadPoolExecutor(max_workers=12) as pool:
        for res in pool.map(scan_detail, sorted(detail_urls)):
            for it in res:
                if it["url"] not in seen_docs:
                    seen_docs.add(it["url"])
                    candidates.append(it)

    return u.parallel_download(candidates, entity, max_workers=12, session=sess)


def collect_fgd() -> List[Dict[str, Any]]:
    entity = "FGD"
    sess = u.get_session()
    u.ensure_dirs(entity)
    edital_pages: Dict[str, str] = {}

    for page_url in ["https://fgduque.org.br/home", "https://fgduque.org.br/compras", "https://fgduque.org.br/servicos/compras"]:
        try:
            r = sess.get(page_url, timeout=20)
            if r.status_code == 200:
                for linfo in u.extract_links_from_html(r.text, page_url):
                    lu = linfo["url"]
                    if "/edital/" in lu or "/compra/" in lu or "/licitac" in lu:
                        y = u.detect_year(lu, title=linfo["text"], text=linfo["context"])
                        if y in u.VALID_YEARS:
                            edital_pages[lu] = linfo["text"] or y
        except Exception:
            pass

    candidates: List[Dict[str, Any]] = []
    seen_docs: Set[str] = set()

    def scan_fgd(url_title: Tuple[str, str]) -> List[Dict[str, Any]]:
        url, t = url_title
        out = []
        try:
            r = sess.get(url, timeout=18)
            if r.status_code != 200:
                return out
            txt = strip_html(r.text)[:1500]
            y = u.detect_year(url, title=t, text=txt)
            if y not in u.VALID_YEARS:
                return out
            for linfo in u.extract_links_from_html(r.text, url):
                lu = linfo["url"]
                ext = os.path.splitext(urlparse(lu).path)[1].lower()
                if ext in u.DOC_EXTENSIONS and not u.is_institutional_noise(lu, linfo["text"]):
                    out.append(
                        {
                            "url": lu,
                            "year": y,
                            "title": f"{t[:80]} - {linfo['text']}".strip(" -"),
                            "source_page": url,
                            "referer": url,
                        }
                    )
        except Exception:
            pass
        return out

    with ThreadPoolExecutor(max_workers=12) as pool:
        for res in pool.map(scan_fgd, list(edital_pages.items())):
            for it in res:
                if it["url"] not in seen_docs:
                    seen_docs.add(it["url"])
                    candidates.append(it)

    return u.parallel_download(candidates, entity, max_workers=12, session=sess)


def collect_funetec() -> List[Dict[str, Any]]:
    entity = "FUNETEC-PB"
    sess = u.get_session()
    u.ensure_dirs(entity)
    base_root = "https://www.funetec.org.br/"
    sections = [
        "https://www.funetec.org.br/editais/selecoes_publicas/",
        "https://www.funetec.org.br/compras/selecao_publica_compras/",
        "https://www.funetec.org.br/compras/credenciamento/",
    ]
    candidates: List[Dict[str, Any]] = []
    seen_docs: Set[str] = set()

    for sec in sections:
        for page in range(1, 60):
            url = sec if page == 1 else f"{sec.rstrip('/')}/{page}"
            try:
                r = sess.get(url, timeout=18)
                if r.status_code != 200:
                    break
                doc = lxml_html.fromstring(r.text)
                dl_links = doc.xpath("//a[contains(@href, '/baixar/')]")
                if not dl_links:
                    break
                page_years: List[int] = []
                added_on_page = 0
                for a in dl_links:
                    href = (a.get("href") or "").strip()
                    abs_url = urljoin(base_root, href.lstrip("./"))
                    # Sobe até um container razoável do item para ler data + título
                    node = a
                    item_text = ""
                    for _ in range(4):
                        if node.getparent() is not None:
                            node = node.getparent()
                            t = " ".join(node.text_content().split())
                            if len(t) > 25 and len(t) < 700:
                                item_text = t
                                if re.search(r"\d{2}/\d{2}/202\d", t):
                                    break
                    if not item_text:
                        item_text = " ".join((a.getparent().text_content() or "").split())

                    # Extrai data de publicação (DD/MM/YYYY) e ano do edital
                    dates = re.findall(r"\b\d{2}/\d{2}/(20\d{2})\b", item_text)
                    for d_y in dates:
                        page_years.append(int(d_y))

                    y = u.detect_year(abs_url, title=item_text[:200], text=item_text)
                    if y in u.VALID_YEARS and abs_url not in seen_docs:
                        seen_docs.add(abs_url)
                        clean_title = re.sub(r"\b(?:Visualizar|Baixar)\b", "", item_text).strip(" |-")[:120]
                        item_id = urlparse(abs_url).path.split("/")[-1]
                        candidates.append(
                            {
                                "url": abs_url,
                                "year": y,
                                "title": clean_title,
                                "filename_hint": f"FUNETEC_{clean_title[:70]}_{item_id}",
                                "source_page": url,
                                "referer": url,
                            }
                        )
                        added_on_page += 1
                # Para paginação quando toda a página só tem datas <= 2023
                if page_years and max(page_years) < 2024:
                    break
            except Exception:
                break

    return u.parallel_download(candidates, entity, max_workers=12, session=sess)


def collect_fadex() -> List[Dict[str, Any]]:
    entity = "FADEX"
    sess = u.get_session()
    u.ensure_dirs(entity)
    urls = [
        "https://www.fadex.org.br/editais",
        "https://www.fadex.org.br/editais?categoria=pessoa-fisica",
        "https://www.fadex.org.br/editais?categoria=pessoa-juridica",
        "https://www.fadex.org.br/editais?categoria=bolsista",
        "https://www.fadex.org.br/editais?categoria=processos-seletivos",
        "https://www.fadex.org.br/editais?categoria=patrocinio",
    ]
    candidates: List[Dict[str, Any]] = []
    seen_docs: Set[str] = set()

    # Padrão RSC Next.js contendo title, publishedAt e documentUrl
    obj_re = re.compile(
        r'\{[^{}]*?"title"\s*:\s*"([^"]+)"[^{}]*?"publishedAt"\s*:\s*"(20\d{2}-[^"]+)"[^{}]*?"documentUrl"\s*:\s*"(https?://[^"]+)"',
        re.S,
    )
    obj_re_alt = re.compile(
        r'"documentUrl"\s*:\s*"(https?://[^"]+\.(?:pdf|zip|docx?|xlsx?))"',
        re.I,
    )

    for u_page in urls:
        try:
            r = sess.get(u_page, timeout=20)
            if r.status_code != 200:
                continue
            html_unesc = r.text.replace('\\"', '"').replace("\\/", "/")
            for m in obj_re.finditer(html_unesc):
                title, pub_at, doc_url = m.group(1), m.group(2), m.group(3)
                y = pub_at[:4] if pub_at[:4] in u.VALID_YEARS else u.detect_year(doc_url, title=title, date_str=pub_at)
                if y in u.VALID_YEARS and doc_url not in seen_docs:
                    ext = os.path.splitext(urlparse(doc_url).path)[1].lower()
                    if ext in u.DOC_EXTENSIONS:
                        seen_docs.add(doc_url)
                        candidates.append(
                            {
                                "url": doc_url,
                                "year": y,
                                "title": title,
                                "filename_hint": f"FADEX_{y}_{title[:70]}{ext}",
                                "source_page": u_page,
                            }
                        )
            # Fallback para PDFs no google storage cujo JSON tenha outra ordem de campos
            for m2 in obj_re_alt.finditer(html_unesc):
                doc_url = m2.group(1)
                if doc_url in seen_docs or "storage.googleapis.com" not in doc_url:
                    continue
                ctx = html_unesc[max(0, m2.start() - 300) : min(len(html_unesc), m2.end() + 200)]
                pub_m = re.search(r'"publishedAt"\s*:\s*"(20\d{2})-', ctx)
                title_m = re.search(r'"title"\s*:\s*"([^"]+)"', ctx)
                title = title_m.group(1) if title_m else os.path.basename(urlparse(doc_url).path)
                y = pub_m.group(1) if pub_m and pub_m.group(1) in u.VALID_YEARS else u.detect_year(doc_url, title=title, text=ctx)
                if y in u.VALID_YEARS:
                    ext = os.path.splitext(urlparse(doc_url).path)[1].lower()
                    seen_docs.add(doc_url)
                    candidates.append(
                        {
                            "url": doc_url,
                            "year": y,
                            "title": title,
                            "filename_hint": f"FADEX_{y}_{title[:70]}{ext}",
                            "source_page": u_page,
                        }
                    )
        except Exception:
            continue

    return u.parallel_download(candidates, entity, max_workers=12, session=sess)


def collect_fadesp() -> List[Dict[str, Any]]:
    entity = "FADESP"
    sess = u.get_session()
    u.ensure_dirs(entity)
    candidates: List[Dict[str, Any]] = []
    sheets: List[Dict[str, Any]] = []
    seen_docs: Set[str] = set()

    # Tenta REST API via ?rest_route=/wp/v2/...
    for mime in ("application/pdf", "application/zip"):
        items = fetch_wp_paginated(
            sess,
            "https://portalfadesp.org.br/",
            {"rest_route": "/wp/v2/media", "after": "2024-01-01T00:00:00", "per_page": 100, "mime_type": mime},
            max_pages=40,
        )
        for m in items:
            src = m.get("source_url") or ""
            title = strip_html((m.get("title") or {}).get("rendered") or "")
            if src and src not in seen_docs and is_relevant_doc(src, title):
                y = u.detect_year(src, title=title, date_str=m.get("date") or "")
                if y in u.VALID_YEARS:
                    seen_docs.add(src)
                    candidates.append({"url": src, "year": y, "title": title, "source_page": "https://portalfadesp.org.br/"})

    # Tenta posts/pages relacionados a concursos/seleções/compras
    posts = fetch_wp_paginated(
        sess,
        "https://portalfadesp.org.br/",
        {"rest_route": "/wp/v2/posts", "after": "2024-01-01T00:00:00", "per_page": 100},
        max_pages=20,
    )
    for p in posts:
        title = strip_html((p.get("title") or {}).get("rendered") or "")
        link = p.get("link") or ""
        html_c = (p.get("content") or {}).get("rendered") or ""
        if EDITAL_KW_RE.search(title + " " + html_c):
            y = u.detect_year(link, title=title, date_str=p.get("date") or "")
            if y in u.VALID_YEARS:
                for linfo in u.extract_links_from_html(html_c, link):
                    du = linfo["url"]
                    if du not in seen_docs and is_relevant_doc(du, linfo["text"]):
                        seen_docs.add(du)
                        candidates.append({"url": du, "year": y, "title": title, "source_page": link})

    # Também tenta concursos/seleções page_id=704 e compras page_id=40454
    for pid_url in ["https://portalfadesp.org.br/?page_id=704", "https://portalfadesp.org.br/?page_id=40454"]:
        try:
            r = sess.get(pid_url, timeout=15)
            if r.status_code == 200:
                for linfo in u.extract_links_from_html(r.text, pid_url):
                    du = linfo["url"]
                    if du not in seen_docs and is_relevant_doc(du, linfo["text"]):
                        y = u.detect_year(du, title=linfo["text"], text=linfo["context"])
                        if y in u.VALID_YEARS:
                            seen_docs.add(du)
                            candidates.append({"url": du, "year": y, "title": linfo["text"], "source_page": pid_url})
        except Exception:
            pass

    dl_res = u.parallel_download(candidates, entity, max_workers=10, session=sess) if candidates else []
    return dl_res + sheets


def collect_paqtcpb() -> List[Dict[str, Any]]:
    entity = "PaqTcPB"
    sess = u.get_session()
    u.ensure_dirs(entity)
    candidates: List[Dict[str, Any]] = []
    sheets: List[Dict[str, Any]] = []
    seen_docs: Set[str] = set()

    # Busca notícias recentes (660 descendo até 480) que tratam de editais/seleções/chamadas
    def check_noticia(nid: int) -> Tuple[List[Dict[str, Any]], Optional[Dict[str, Any]]]:
        url = f"https://paqtc.org.br/noticia?noticia={nid}"
        docs = []
        sh = None
        try:
            r = sess.get(url, timeout=12)
            if r.status_code != 200:
                return docs, sh
            doc = lxml_html.fromstring(r.text)
            title = " ".join(doc.xpath("//h1//text() | //h2//text() | //h3//text()")).strip()
            body = " ".join(doc.xpath("//main//text() | //section//text() | //article//text()")).strip()
            if not body:
                body = " ".join(doc.text_content().split())
            combined = f"{title} {body}"
            if not EDITAL_KW_RE.search(combined):
                return docs, sh
            y = u.detect_year(url, title=title, text=body[:1200])
            if y not in u.VALID_YEARS:
                return docs, sh
            for linfo in u.extract_links_from_html(r.text, url):
                du = linfo["url"]
                ext = os.path.splitext(urlparse(du).path)[1].lower()
                if ext in u.DOC_EXTENSIONS and not u.is_institutional_noise(du, linfo["text"]):
                    docs.append({"url": du, "year": y, "title": f"{title[:70]} - {linfo['text']}", "source_page": url})
            if not docs:
                sp = u.save_edital_sheet(entity, y, f"noticia_{nid}_{title[:50]}", title or f"Notícia {nid}", url, body[:4000])
                if sp:
                    sh = {"status": "sheet_saved", "year": y, "title": title or f"Notícia {nid}", "url": url, "path": str(sp)}
        except Exception:
            pass
        return docs, sh

    with ThreadPoolExecutor(max_workers=12) as pool:
        for docs, sh in pool.map(check_noticia, range(660, 480, -1)):
            for d in docs:
                if d["url"] not in seen_docs:
                    seen_docs.add(d["url"])
                    candidates.append(d)
            if sh:
                sheets.append(sh)

    dl_res = u.parallel_download(candidates, entity, max_workers=10, session=sess) if candidates else []
    return dl_res + sheets


def collect_wwf_ci_fbds_icmbio() -> Dict[str, List[Dict[str, Any]]]:
    sess = u.get_session()
    results: Dict[str, List[Dict[str, Any]]] = {}

    # 1. WWF-BRASIL
    wwf_docs: List[Dict[str, Any]] = []
    wwf_sheets: List[Dict[str, Any]] = []
    wwf_seen: Set[str] = set()
    wwf_urls = [
        "https://www.wwf.org.br/sobrenos/aquisicoesecontratacoes/",
        "https://www.wwf.org.br/sobrenos/trabalheconosco/",
    ]
    try:
        sm = sess.get("https://www.wwf.org.br/sitemap.xml", timeout=15)
        if sm.status_code == 200:
            _, entries = u._parse_sitemap_xml(sm.content)
            for e in entries:
                loc = e.get("loc", "")
                if any(k in loc.lower() for k in ("aquisic", "contrat", "edital", "trabalhe", "oportun", "chamada")):
                    if loc not in wwf_urls:
                        wwf_urls.append(loc)
    except Exception:
        pass
    for pu in wwf_urls:
        try:
            r = sess.get(pu, timeout=15)
            if r.status_code != 200:
                continue
            txt = strip_html(r.text)
            for linfo in u.extract_links_from_html(r.text, pu):
                du = linfo["url"]
                ext = os.path.splitext(urlparse(du).path)[1].lower()
                if ext in u.DOC_EXTENSIONS and not u.is_institutional_noise(du, linfo["text"]) and du not in wwf_seen:
                    y = u.detect_year(du, title=linfo["text"], text=linfo["context"]) or "2026"
                    if y in u.VALID_YEARS:
                        wwf_seen.add(du)
                        wwf_docs.append({"url": du, "year": y, "title": linfo["text"] or os.path.basename(du), "source_page": pu})
            sp = u.save_edital_sheet("WWF-BRASIL", "2026", f"pagina_{pu.strip('/').split('/')[-1]}", pu, pu, txt[:6000])
            if sp:
                wwf_sheets.append({"status": "sheet_saved", "year": "2026", "title": pu, "url": pu, "path": str(sp)})
        except Exception:
            pass
    results["WWF-BRASIL"] = (u.parallel_download(wwf_docs, "WWF-BRASIL", session=sess) if wwf_docs else []) + wwf_sheets

    # 2. CI-BRASIL
    ci_docs: List[Dict[str, Any]] = []
    ci_sheets: List[Dict[str, Any]] = []
    ci_seen: Set[str] = set()
    try:
        r = sess.get("https://brasil.conservation.org/oportunidades", timeout=18)
        if r.status_code == 200:
            for linfo in u.extract_links_from_html(r.text, r.url):
                du = linfo["url"]
                ext = os.path.splitext(urlparse(du).path)[1].lower()
                if ext in u.DOC_EXTENSIONS and du not in ci_seen:
                    y = u.detect_year(du, title=linfo["text"], text=linfo["context"]) or "2026"
                    if y in u.VALID_YEARS:
                        ci_seen.add(du)
                        ci_docs.append({"url": du, "year": y, "title": linfo["text"] or os.path.basename(du), "source_page": r.url})
            sp = u.save_edital_sheet("CI-BRASIL", "2026", "oportunidades_ci_brasil", "Oportunidades e Contratação de Serviços — CI Brasil", r.url, strip_html(r.text)[:8000])
            if sp:
                ci_sheets.append({"status": "sheet_saved", "year": "2026", "title": "Oportunidades CI Brasil", "url": r.url, "path": str(sp)})
    except Exception:
        pass
    results["CI-BRASIL"] = (u.parallel_download(ci_docs, "CI-BRASIL", session=sess) if ci_docs else []) + ci_sheets

    # 3. FBDS
    fbds_docs: List[Dict[str, Any]] = []
    fbds_sheets: List[Dict[str, Any]] = []
    fbds_seen: Set[str] = set()
    fbds_pages = [
        "https://www.fbds.org.br/",
        "https://floresta-viva.fbds.org.br/",
        "https://floresta-viva.fbds.org.br/apoio-a-recuperacao-socioprodutiva-de-terras-degradadas-do-bioma-caatinga",
        "https://floresta-viva.fbds.org.br/o-edital-recaatingar-da-iniciativa-floresta",
        "https://floresta-viva.fbds.org.br/edital-recaatingar-divulga-resultado-da-analise-preliminar",
        "https://floresta-viva.fbds.org.br/noticias",
    ]
    visited_fbds: Set[str] = set()
    for pu in list(fbds_pages):
        if pu in visited_fbds:
            continue
        visited_fbds.add(pu)
        try:
            r = sess.get(pu, timeout=15)
            if r.status_code != 200:
                continue
            txt = strip_html(r.text)
            for linfo in u.extract_links_from_html(r.text, pu):
                du = linfo["url"]
                ext = os.path.splitext(urlparse(du).path)[1].lower()
                if ext in u.DOC_EXTENSIONS and du not in fbds_seen:
                    y = u.detect_year(du, title=linfo["text"], text=linfo["context"]) or "2026"
                    if y in u.VALID_YEARS:
                        fbds_seen.add(du)
                        fbds_docs.append({"url": du, "year": y, "title": linfo["text"] or os.path.basename(du), "source_page": pu})
                elif "floresta-viva.fbds.org.br" in du and any(k in du.lower() for k in ("edital", "recaatingar", "resultado", "chamada")):
                    if du not in visited_fbds and len(fbds_pages) < 25:
                        fbds_pages.append(du)
            y = u.detect_year(pu, text=txt[:1000]) or "2026"
            if y in u.VALID_YEARS and any(k in (pu + txt).lower() for k in ("edital", "recaatingar", "chamada", "termo")):
                slug = pu.strip("/").split("/")[-1] or "fbds_home"
                sp = u.save_edital_sheet("FBDS", y, slug, slug, pu, txt[:6000])
                if sp:
                    fbds_sheets.append({"status": "sheet_saved", "year": y, "title": slug, "url": pu, "path": str(sp)})
        except Exception:
            pass
    results["FBDS"] = (u.parallel_download(fbds_docs, "FBDS", session=sess) if fbds_docs else []) + fbds_sheets

    # 4. ICMBIO-MMA
    icmbio_docs: List[Dict[str, Any]] = []
    icmbio_sheets: List[Dict[str, Any]] = []
    icmbio_seen: Set[str] = set()
    icmbio_seeds = [
        "https://www.gov.br/icmbio/pt-br/acesso-a-informacao/licitacoes-e-contratos/chamamento-publico",
        "https://www.gov.br/icmbio/pt-br/acesso-a-informacao/licitacoes-e-contratos/licitacoes",
    ]
    icmbio_subpages: Set[str] = set()
    for su in icmbio_seeds:
        try:
            r = sess.get(su, timeout=18)
            if r.status_code != 200:
                continue
            for linfo in u.extract_links_from_html(r.text, su):
                du = linfo["url"]
                ext = os.path.splitext(urlparse(du).path)[1].lower()
                if ext in u.DOC_EXTENSIONS and du not in icmbio_seen:
                    y = u.detect_year(du, title=linfo["text"], text=linfo["context"])
                    if y in u.VALID_YEARS:
                        icmbio_seen.add(du)
                        icmbio_docs.append({"url": du, "year": y, "title": linfo["text"] or os.path.basename(du), "source_page": su})
                elif "gov.br/icmbio" in du and any(k in du.lower() for k in ("2024", "2025", "2026", "edital", "chamamento", "pregao")):
                    icmbio_subpages.add(du)
        except Exception:
            pass
    for subu in sorted(icmbio_subpages)[:50]:
        try:
            r = sess.get(subu, timeout=15)
            if r.status_code != 200:
                continue
            txt = strip_html(r.text)
            y_page = u.detect_year(subu, text=txt[:1000])
            if y_page not in u.VALID_YEARS:
                continue
            found = False
            for linfo in u.extract_links_from_html(r.text, subu):
                du = linfo["url"]
                ext = os.path.splitext(urlparse(du).path)[1].lower()
                if ext in u.DOC_EXTENSIONS and du not in icmbio_seen:
                    dy = u.detect_year(du, title=linfo["text"], text=linfo["context"]) or y_page
                    if dy in u.VALID_YEARS:
                        icmbio_seen.add(du)
                        icmbio_docs.append({"url": du, "year": dy, "title": linfo["text"] or os.path.basename(du), "source_page": subu})
                        found = True
            if not found:
                slug = subu.strip("/").split("/")[-1] or "icmbio_edital"
                sp = u.save_edital_sheet("ICMBIO-MMA", y_page, slug, slug, subu, txt[:5000])
                if sp:
                    icmbio_sheets.append({"status": "sheet_saved", "year": y_page, "title": slug, "url": subu, "path": str(sp)})
        except Exception:
            pass
    results["ICMBIO-MMA"] = (u.parallel_download(icmbio_docs, "ICMBIO-MMA", session=sess) if icmbio_docs else []) + icmbio_sheets
    return results


def merge_and_save_manifest(entity: str, new_records: List[Dict[str, Any]], note_extra: str = "") -> None:
    root_p = u.ROOT_DIR / entity
    m_file = root_p / "manifesto.json"
    existing_records: List[Dict[str, Any]] = []
    old_notes = ""
    if m_file.exists():
        try:
            data = json.loads(m_file.read_text(encoding="utf-8"))
            existing_records = data.get("records") or []
            old_notes = data.get("notes") or ""
        except Exception:
            pass

    by_key: Dict[str, Dict[str, Any]] = {}
    for rec in existing_records + new_records:
        st = rec.get("status")
        if st not in ("downloaded", "exists", "sheet_saved"):
            continue
        p = rec.get("path") or rec.get("url") or ""
        if p and not os.path.exists(p):
            continue
        by_key[p] = rec

    merged = list(by_key.values())
    notes = " | ".join([x for x in (old_notes, note_extra) if x])
    u.save_entity_manifest(entity, merged, notes=notes)


def main() -> None:
    tasks = {}
    with ThreadPoolExecutor(max_workers=6) as pool:
        tasks[pool.submit(collect_funbio)] = "FUNBIO"
        tasks[pool.submit(collect_fapex)] = "FAPEX"
        tasks[pool.submit(collect_fgd)] = "FGD"
        tasks[pool.submit(collect_funetec)] = "FUNETEC-PB"
        tasks[pool.submit(collect_fadex)] = "FADEX"
        tasks[pool.submit(collect_fadesp)] = "FADESP"
        tasks[pool.submit(collect_paqtcpb)] = "PaqTcPB"
        tasks[pool.submit(collect_wp_media_and_cpts, "FINATEC", "https://www.finatec.org.br/wp-json", ["vaga"], ["https://www.finatec.org.br/trabalhe-conosco/", "https://www.finatec.org.br/compras-e-licitacoes/"])] = "FINATEC"
        tasks[pool.submit(collect_wp_media_and_cpts, "FUNPEC", "https://funpec.br/wp-json", ["selection_processes", "bolsista_processes", "purchase", "edital-inovacao"], ["https://funpec.br/processos-seletivos/novos/", "http://funpec.br/servico/compras/"])] = "FUNPEC"
        tasks[pool.submit(collect_wp_media_and_cpts, "FEP", "https://www.fepba.org.br/home/wp-json", ["_licitacoes"], ["https://www.fepba.org.br/home/licitacoes/"])] = "FEP"
        tasks[pool.submit(collect_wp_media_and_cpts, "ISPN", "https://ispn.org.br/wp-json", ["trabalhe-conosco", "posts"], ["https://ispn.org.br/editais/"])] = "ISPN"
        tasks[pool.submit(collect_wp_media_and_cpts, "IEB", "https://iieb.org.br/wp-json", ["posts"], ["https://iieb.org.br/"])] = "IEB"
        tasks[pool.submit(collect_wp_media_and_cpts, "ASSOCIACAO-CAATINGA", "https://www.acaatinga.org.br/wp-json", ["posts"], ["https://www.acaatinga.org.br/"])] = "ASSOCIACAO-CAATINGA"
        tasks[pool.submit(collect_wp_media_and_cpts, "IPE", "https://www.ipe.org.br/wp-json", ["posts"], ["https://www.ipe.org.br/"])] = "IPE"
        tasks[pool.submit(collect_wp_media_and_cpts, "FUNDEPES", "https://www.fundepes.br/wp-json", ["posts"], ["https://www.fundepes.br/editais/"])] = "FUNDEPES"
        tasks[pool.submit(collect_wp_media_and_cpts, "FAPESE", "https://www.fapese.org.br/wp-json", ["posts"], ["https://www.fapese.org.br/editais/"])] = "FAPESE"
        tasks[pool.submit(collect_wwf_ci_fbds_icmbio)] = "_AMBIENTAL_EXTRA"

        for fut in as_completed(tasks):
            label = tasks[fut]
            try:
                res = fut.result()
                if label == "_AMBIENTAL_EXTRA":
                    for ent, recs in res.items():
                        merge_and_save_manifest(ent, recs, "Coleta complementar concluída")
                        dl = sum(1 for r in recs if r.get("status") in ("downloaded", "exists"))
                        sh = sum(1 for r in recs if r.get("status") == "sheet_saved")
                        print(f"[DONE] {ent:22s} -> files={dl}, sheets={sh}")
                else:
                    merge_and_save_manifest(label, res, "Coleta complementar concluída")
                    dl = sum(1 for r in res if r.get("status") in ("downloaded", "exists"))
                    sh = sum(1 for r in res if r.get("status") == "sheet_saved")
                    print(f"[DONE] {label:22s} -> files={dl}, sheets={sh}")
            except Exception as exc:
                print(f"[ERR] {label}: {exc}")
                traceback.print_exc()


if __name__ == "__main__":
    main()
