#!/usr/bin/env python3
"""
Biblioteca compartilhada de coleta, detecção de ano, download seguro e
geração de manifestos para editais (2024–2026) no workspace pjneles.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import unicodedata
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple
from urllib.parse import unquote, urljoin, urlparse

import lxml.etree as etree
import lxml.html as lxml_html
import requests
import urllib3
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)

ROOT_DIR = Path("/home/eu/Área de trabalho/pjneles")
VALID_YEARS = ("2024", "2025", "2026")

DEFAULT_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7",
}

STATIC_NOISE_PATTERNS = [
    r"aviso[-_ ]?de[-_ ]?privacidade",
    r"politica[-_ ]?de[-_ ]?privacidade",
    r"politica[-_ ]?de[-_ ]?cookies",
    r"codigo[-_ ]?de[-_ ]?etica",
    r"estatuto[-_ ]?(?:social|atual)?",
    r"organograma",
    r"regimento[-_ ]?interno",
    r"demonstracoes[-_ ]?contabeis",
    r"balanco[-_ ]?patrimonial",
    r"relatorio[-_ ]?(?:anual|de[-_ ]?atividades|de[-_ ]?gestao)",
    r"^cnpj(?:[-_ ]?filial)?\.pdf$",
    r"certidao[-_ ]?(?:negativa|cnd|fgts)",
    r"ata[-_ ]?de[-_ ]?(?:eleicao|posse|assembleia)",
    r"manual[-_ ]?de[-_ ]?(?:identidade|marca|compras)",
]

DOC_EXTENSIONS = {
    ".pdf",
    ".zip",
    ".rar",
    ".7z",
    ".doc",
    ".docx",
    ".xls",
    ".xlsx",
    ".odt",
    ".ods",
    ".csv",
    ".rtf",
    ".txt",
}

CONTENT_TYPE_EXT_MAP = {
    "application/pdf": ".pdf",
    "application/zip": ".zip",
    "application/x-zip-compressed": ".zip",
    "application/x-rar-compressed": ".rar",
    "application/msword": ".doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.ms-excel": ".xls",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
    "application/vnd.oasis.opendocument.text": ".odt",
    "text/csv": ".csv",
    "text/plain": ".txt",
}


def get_session(timeout: int = 25) -> requests.Session:
    """Cria sessão HTTP resiliente com retries e headers de navegador."""
    session = requests.Session()
    session.headers.update(DEFAULT_HEADERS)
    session.verify = False
    retry = Retry(
        total=3,
        read=3,
        connect=3,
        backoff_factor=0.6,
        status_forcelist=(429, 500, 502, 503, 504),
        allowed_methods=frozenset(["GET", "HEAD"]),
    )
    adapter = HTTPAdapter(max_retries=retry, pool_connections=20, pool_maxsize=20)
    session.mount("http://", adapter)
    session.mount("https://", adapter)
    session.request_timeout = timeout  # type: ignore[attr-defined]
    return session


def ensure_dirs(entity_slug: str) -> Dict[str, Path]:
    """Garante a existência da pasta única da entidade e das subpastas 2024/2025/2026."""
    entity_dir = ROOT_DIR / entity_slug
    entity_dir.mkdir(parents=True, exist_ok=True)
    paths: Dict[str, Path] = {"root": entity_dir}
    for y in VALID_YEARS:
        yp = entity_dir / y
        yp.mkdir(parents=True, exist_ok=True)
        paths[y] = yp
    return paths


def is_institutional_noise(url: str, title: str = "") -> bool:
    """Identifica documentos institucionais estáticos que não são editais/TdRs."""
    path_name = unquote(urlparse(url).path.split("/")[-1]).lower()
    combined = f"{path_name} {title.lower()}".strip()
    for pat in STATIC_NOISE_PATTERNS:
        if re.search(pat, combined, re.I):
            return True
    return False


def _extract_year_from_string(s: str) -> Optional[str]:
    if not s:
        return None
    # Prioridade 1: padrões numéricos típicos de edital (ex: 010/2026, 234_2026, 0033-11/26, 040-2025)
    edital_4 = re.findall(r"(?:\d{1,5}\s*[/._-]\s*)(202[4-6])\b", s)
    if edital_4:
        return edital_4[-1]

    edital_2 = re.findall(
        r"(?:edital|chamada|sele[cç][aã]o|cota[cç][aã]o|convite|processo|tdr|aviso|preg[aã]o)\D{0,25}\d{1,5}\s*[-/._]\s*(?:\d{1,2}\s*[-/]\s*)?(2[4-6])\b",
        s,
        re.I,
    )
    if edital_2:
        return f"20{edital_2[-1]}"

    # Padrão de data DD/MM/YYYY ou YYYY-MM-DD
    iso_dates = re.findall(r"\b(202[4-6])[-/](?:0[1-9]|1[0-2])(?:[-/](?:0[1-9]|[12]\d|3[01]))?\b", s)
    if iso_dates:
        return iso_dates[-1]

    br_dates = re.findall(r"\b(?:0?[1-9]|[12]\d|3[01])[-/.](?:0?[1-9]|1[0-2])[-/.](202[4-6])\b", s)
    if br_dates:
        return br_dates[-1]

    # Caminho WP /uploads/YYYY/ ou /YYYY/
    wp_path = re.findall(r"/(202[4-6])/(?:0[1-9]|1[0-2])/", s)
    if wp_path:
        return wp_path[-1]

    # Qualquer ocorrência explícita de 2024, 2025, 2026 isolada
    years = re.findall(r"(?<!\d)(202[4-6])(?!\d)", s)
    if years:
        return years[-1]

    return None


def _has_older_year(s: str) -> bool:
    if not s:
        return False
    if re.search(r"/(201\d|202[0-3])/(?:0[1-9]|1[0-2])/", s):
        return True
    if re.search(r"(?:\d{1,5}\s*[/._-]\s*)(201\d|202[0-3])\b", s):
        return True
    if re.search(r"\b(201\d|202[0-3])[-/](?:0[1-9]|1[0-2])[-/](?:0[1-9]|[12]\d|3[01])\b", s):
        return True
    if re.search(r"\b(?:0?[1-9]|[12]\d|3[01])[-/.](?:0?[1-9]|1[0-2])[-/.](201\d|202[0-3])\b", s):
        return True
    return False


def detect_year(
    url: str,
    title: str = "",
    text: str = "",
    date_str: str = "",
) -> Optional[str]:
    """
    Detecta o ano ('2024', '2025', '2026') de um edital/documento.
    Retorna None caso seja comprovadamente anterior a 2024 ou sem indicação válida de 2024–2026.
    """
    filename = unquote(urlparse(url).path.split("/")[-1])

    # 1. Título e nome do arquivo têm prioridade máxima (evita erro quando um edital de 2023 é republicado em 2024, ou vice-versa)
    for candidate in (title, filename):
        y = _extract_year_from_string(candidate)
        if y:
            return y

    # 2. Se o próprio título ou filename apontam explicitamente para <= 2023 (ex: Edital-015-2023.pdf)
    if _has_older_year(title) or _has_older_year(filename):
        return None

    # 3. URL completa (ex: /wp-content/uploads/2025/04/...)
    y = _extract_year_from_string(unquote(url))
    if y:
        return y
    if _has_older_year(unquote(url)):
        return None

    # 4. Data explícita de publicação/modificação (lastmod / post date)
    if date_str:
        y = _extract_year_from_string(date_str)
        if y:
            return y
        if _has_older_year(date_str):
            return None

    # 5. Texto de contexto da página/card
    if text:
        y = _extract_year_from_string(text)
        if y:
            return y

    return None


def sanitize_filename(name: str, default_ext: str = "") -> str:
    """Higieniza nome de arquivo mantendo legibilidade e limite seguro."""
    name = unquote(name).strip()
    name = name.split("?")[0].split("#")[0]
    name = os.path.basename(name)
    # Normaliza caracteres de controle e separadores inválidos
    name = re.sub(r"[\\/:*?\"<>|\r\n\t]+", "_", name)
    name = re.sub(r"\s+", "_", name)
    name = re.sub(r"_+", "_", name).strip("._ ")

    if not name:
        name = "documento"

    stem, ext = os.path.splitext(name)
    if not ext and default_ext:
        ext = default_ext
    ext = ext.lower()[:12]

    # Limite de tamanho mantendo extensão
    if len(stem) > 140:
        stem = stem[:140].rstrip("_-.")
    return f"{stem}{ext}"


def _is_html_payload(chunk: bytes) -> bool:
    head = chunk[:512].lstrip().lower()
    return (
        head.startswith(b"<!doctype html")
        or head.startswith(b"<html")
        or b"<head>" in head
        or b"<title>" in head
    )


def download_file(
    url: str,
    entity_slug: str,
    year: str,
    prefix: str = "",
    referer: Optional[str] = None,
    session: Optional[requests.Session] = None,
    filename_hint: Optional[str] = None,
    min_bytes: int = 500,
) -> Dict[str, Any]:
    """
    Baixa um arquivo para <ROOT_DIR>/<entity_slug>/<year>/<filename>.
    Valida tamanho > min_bytes, impede PDFs que na verdade são páginas HTML de erro
    e deduplica por SHA-256 sem sobrescrever arquivos diferentes com mesmo nome.
    """
    if year not in VALID_YEARS:
        return {"status": "skipped", "reason": f"invalid_year:{year}", "url": url}

    dirs = ensure_dirs(entity_slug)
    target_dir = dirs[year]
    sess = session or get_session()

    headers = {}
    if referer:
        headers["Referer"] = referer

    try:
        resp = sess.get(url, headers=headers, timeout=30, allow_redirects=True)
    except Exception as exc:
        return {"status": "error", "reason": f"request_error:{type(exc).__name__}:{exc}", "url": url}

    if resp.status_code >= 400:
        return {"status": "error", "reason": f"http_{resp.status_code}", "url": url}

    content = resp.content
    if len(content) <= min_bytes:
        return {
            "status": "skipped",
            "reason": f"too_small:{len(content)}B",
            "url": url,
        }

    ctype = (resp.headers.get("Content-Type") or "").split(";")[0].strip().lower()
    cd = resp.headers.get("Content-Disposition") or ""
    cd_match = re.search(r'filename\*?=(?:UTF-8\'\')?"?([^";\r\n]+)"?', cd, re.I)

    raw_name = ""
    if cd_match:
        raw_name = cd_match.group(1).strip()
    elif filename_hint:
        raw_name = filename_hint
    else:
        raw_name = urlparse(resp.url).path.split("/")[-1] or urlparse(url).path.split("/")[-1]

    default_ext = CONTENT_TYPE_EXT_MAP.get(ctype, "")
    clean_name = sanitize_filename(raw_name, default_ext=default_ext)
    if prefix:
        clean_prefix = sanitize_filename(prefix).rstrip(".")
        if not clean_name.lower().startswith(clean_prefix.lower()):
            clean_name = sanitize_filename(f"{clean_prefix}__{clean_name}", default_ext=default_ext)

    _, ext = os.path.splitext(clean_name)

    # Verifica HTML disfarçado de documento binário
    if ext in (".pdf", ".zip", ".doc", ".docx", ".xls", ".xlsx", ".rar", ".7z") or ctype == "application/pdf":
        if _is_html_payload(content):
            return {
                "status": "skipped",
                "reason": "html_disguised_as_binary",
                "url": url,
            }
    if ext == ".pdf" and not content[:1024].lstrip().startswith(b"%PDF"):
        # Alguns servidores enviam bytes extras antes de %PDF; checa nos primeiros 2KB
        if b"%PDF-" not in content[:2048]:
            return {
                "status": "skipped",
                "reason": "invalid_pdf_magic",
                "url": url,
            }

    if ext in (".html", ".htm", "") and ctype == "text/html":
        return {
            "status": "skipped",
            "reason": "html_webpage_not_document",
            "url": url,
        }

    sha = hashlib.sha256(content).hexdigest()
    target_path = target_dir / clean_name

    if target_path.exists():
        existing_sha = hashlib.sha256(target_path.read_bytes()).hexdigest()
        if existing_sha == sha:
            return {
                "status": "exists",
                "url": url,
                "final_url": resp.url,
                "path": str(target_path),
                "size": len(content),
                "sha256": sha,
                "year": year,
            }
        stem, ext_part = os.path.splitext(clean_name)
        target_path = target_dir / f"{stem}_{sha[:6]}{ext_part}"
        if target_path.exists():
            return {
                "status": "exists",
                "url": url,
                "final_url": resp.url,
                "path": str(target_path),
                "size": len(content),
                "sha256": sha,
                "year": year,
            }

    target_path.write_bytes(content)
    return {
        "status": "downloaded",
        "url": url,
        "final_url": resp.url,
        "path": str(target_path),
        "size": len(content),
        "sha256": sha,
        "content_type": ctype,
        "year": year,
    }


def _parse_sitemap_xml(xml_bytes: bytes) -> Tuple[List[str], List[Dict[str, str]]]:
    """Retorna (sub_sitemaps, url_entries) de um sitemap XML."""
    sub_sitemaps: List[str] = []
    entries: List[Dict[str, str]] = []
    try:
        root = etree.fromstring(xml_bytes)
    except Exception:
        return sub_sitemaps, entries

    for el in root.iter():
        tag = etree.QName(el).localname if isinstance(el.tag, str) else ""
        if tag == "sitemap":
            loc = None
            lastmod = ""
            for ch in el:
                ctag = etree.QName(ch).localname if isinstance(ch.tag, str) else ""
                if ctag == "loc" and ch.text:
                    loc = ch.text.strip()
                elif ctag == "lastmod" and ch.text:
                    lastmod = ch.text.strip()
            if loc:
                sub_sitemaps.append(loc)
        elif tag == "url":
            loc = None
            lastmod = ""
            for ch in el:
                ctag = etree.QName(ch).localname if isinstance(ch.tag, str) else ""
                if ctag == "loc" and ch.text:
                    loc = ch.text.strip()
                elif ctag == "lastmod" and ch.text:
                    lastmod = ch.text.strip()
            if loc:
                entries.append({"loc": loc, "lastmod": lastmod})
    return sub_sitemaps, entries


def discover_wp_and_sitemap(
    base_url: str,
    session: Optional[requests.Session] = None,
    after_iso: str = "2024-01-01T00:00:00",
    max_wp_pages: int = 25,
) -> Dict[str, Any]:
    """
    Descobre sitemaps XML e endpoints WordPress REST API (/wp-json/wp/v2/)
    a partir de 2024-01-01.
    """
    sess = session or get_session()
    parsed = urlparse(base_url)
    origin = f"{parsed.scheme}://{parsed.netloc}"

    result: Dict[str, Any] = {
        "origin": origin,
        "sitemaps": [],
        "sitemap_urls": [],
        "wp_types": {},
        "wp_posts": [],
        "wp_media": [],
    }

    # 1. Sitemaps
    visited_sitemaps = set()
    to_visit = [
        urljoin(origin, "/sitemap_index.xml"),
        urljoin(origin, "/wp-sitemap.xml"),
        urljoin(origin, "/sitemap.xml"),
    ]
    while to_visit and len(visited_sitemaps) < 60:
        sm_url = to_visit.pop(0)
        if sm_url in visited_sitemaps:
            continue
        visited_sitemaps.add(sm_url)
        try:
            r = sess.get(sm_url, timeout=15)
            if r.status_code != 200 or b"<" not in r.content[:200]:
                continue
            subs, urls = _parse_sitemap_xml(r.content)
            if subs or urls:
                result["sitemaps"].append(sm_url)
            for s in subs:
                # Filtra sub-sitemaps antigos se possível
                if s not in visited_sitemaps:
                    to_visit.append(s)
            for u in urls:
                lm = u.get("lastmod", "")
                if not lm or lm[:4] >= "2024":
                    result["sitemap_urls"].append(u)
        except Exception:
            continue

    # 2. WP REST API types
    try:
        r_types = sess.get(urljoin(origin, "/wp-json/wp/v2/types"), timeout=15)
        if r_types.status_code == 200 and r_types.headers.get("Content-Type", "").startswith("application/json"):
            result["wp_types"] = r_types.json()
    except Exception:
        pass

    # 3. WP REST API posts & media (>= 2024)
    def fetch_wp_collection(endpoint: str) -> List[Dict[str, Any]]:
        items: List[Dict[str, Any]] = []
        for page in range(1, max_wp_pages + 1):
            try:
                r = sess.get(
                    urljoin(origin, endpoint),
                    params={"after": after_iso, "per_page": 100, "page": page},
                    timeout=20,
                )
                if r.status_code != 200:
                    break
                data = r.json()
                if not isinstance(data, list) or not data:
                    break
                items.extend(data)
                total_pages = int(r.headers.get("X-WP-TotalPages", "1") or "1")
                if page >= total_pages:
                    break
            except Exception:
                break
        return items

    result["wp_posts"] = fetch_wp_collection("/wp-json/wp/v2/posts")
    result["wp_media"] = fetch_wp_collection("/wp-json/wp/v2/media")
    return result


def parallel_download(
    items: Iterable[Dict[str, Any]],
    entity_slug: str,
    max_workers: int = 8,
    session: Optional[requests.Session] = None,
) -> List[Dict[str, Any]]:
    """
    Executa download paralelo de uma lista de itens {url, year, title?, prefix?, referer?, source_page?}.
    """
    sess = session or get_session()
    results: List[Dict[str, Any]] = []
    seen_urls = set()
    unique_items = []
    for it in items:
        u = it.get("url")
        if not u or u in seen_urls:
            continue
        seen_urls.add(u)
        unique_items.append(it)

    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        fut_map = {}
        for it in unique_items:
            fut = pool.submit(
                download_file,
                it["url"],
                entity_slug,
                it["year"],
                it.get("prefix", ""),
                it.get("referer"),
                sess,
                it.get("filename_hint"),
            )
            fut_map[fut] = it
        for fut in as_completed(fut_map):
            it = fut_map[fut]
            try:
                res = fut.result()
            except Exception as exc:
                res = {"status": "error", "reason": str(exc), "url": it["url"]}
            merged = {
                "title": it.get("title", ""),
                "source_page": it.get("source_page", ""),
                "year": it["year"],
                **res,
            }
            results.append(merged)
    return results


def save_edital_sheet(
    entity_slug: str,
    year: str,
    slug_name: str,
    title: str,
    source_url: str,
    content_text: str,
    attachments: Optional[List[str]] = None,
) -> Optional[Path]:
    """Salva uma ficha Markdown na pasta do ano quando o edital só existe em HTML/página."""
    if year not in VALID_YEARS:
        return None
    dirs = ensure_dirs(entity_slug)
    fname = sanitize_filename(slug_name, default_ext=".md")
    if not fname.endswith(".md"):
        fname = f"{fname}.md"
    path = dirs[year] / fname
    lines = [
        f"# {title}",
        "",
        f"- **Entidade:** {entity_slug}",
        f"- **Ano:** {year}",
        f"- **URL de origem:** {source_url}",
        "",
    ]
    if attachments:
        lines.append("## Anexos / Links referenciados")
        for att in attachments:
            lines.append(f"- {att}")
        lines.append("")
    lines.append("## Conteúdo extraído")
    lines.append(content_text.strip())
    path.write_text("\n".join(lines), encoding="utf-8")
    return path


def save_entity_manifest(
    entity_slug: str,
    records: List[Dict[str, Any]],
    notes: str = "",
) -> Dict[str, Path]:
    """
    Salva manifesto.json e RESUMO_EDITAIS.md na pasta da entidade e em cada subpasta 2024/2025/2026.
    """
    dirs = ensure_dirs(entity_slug)
    now_iso = datetime.now().isoformat(timespec="seconds")

    # Filtra apenas registros úteis no resumo ou preserva status completo no JSON
    payload = {
        "entity": entity_slug,
        "updated_at": now_iso,
        "notes": notes,
        "counts_by_year": {
            y: sum(
                1
                for r in records
                if str(r.get("year")) == y and r.get("status") in ("downloaded", "exists", "sheet_saved")
            )
            for y in VALID_YEARS
        },
        "total_records": len(records),
        "records": records,
    }

    root_json = dirs["root"] / "manifesto.json"
    root_json.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    md_lines = [
        f"# Resumo de Editais — {entity_slug} (2024–2026)",
        "",
        f"Atualizado em: {now_iso}",
    ]
    if notes:
        md_lines.extend(["", f"> **Observações:** {notes}"])

    md_lines.extend([
        "",
        "| Ano | Documentos baixados / fichas |",
        "| --- | ---: |",
    ])
    for y in VALID_YEARS:
        md_lines.append(f"| {y} | {payload['counts_by_year'][y]} |")

    for y in VALID_YEARS:
        y_recs = [
            r
            for r in records
            if str(r.get("year")) == y and r.get("status") in ("downloaded", "exists", "sheet_saved")
        ]
        md_lines.extend(["", f"## {y} ({len(y_recs)} itens)", ""])
        for r in y_recs:
            fname = os.path.basename(r.get("path", "")) or r.get("url", "")
            title = (r.get("title") or fname).replace("|", "-")
            md_lines.append(f"- **{fname}** — {title} ([origem]({r.get('url', '')}))")

        # Grava também resumo específico na subpasta do ano
        y_json = dirs[y] / "manifesto.json"
        y_json.write_text(
            json.dumps(
                {"entity": entity_slug, "year": y, "updated_at": now_iso, "records": y_recs},
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )
        y_md_lines = [f"# {entity_slug} — Editais {y}", ""]
        for r in y_recs:
            fname = os.path.basename(r.get("path", "")) or r.get("url", "")
            title = (r.get("title") or fname).replace("|", "-")
            y_md_lines.append(f"- **{fname}** — {title} ([origem]({r.get('url', '')}))")
        (dirs[y] / "RESUMO_EDITAIS.md").write_text("\n".join(y_md_lines), encoding="utf-8")

    root_md = dirs["root"] / "RESUMO_EDITAIS.md"
    root_md.write_text("\n".join(md_lines), encoding="utf-8")

    return {"json": root_json, "md": root_md}


def extract_links_from_html(html_text: str, base_url: str) -> List[Dict[str, str]]:
    """Extrai todos os links <a href> com texto e contexto próximo."""
    out: List[Dict[str, str]] = []
    try:
        doc = lxml_html.fromstring(html_text)
    except Exception:
        return out
    for a in doc.xpath("//a[@href]"):
        href = (a.get("href") or "").strip()
        if not href or href.startswith(("#", "javascript:", "mailto:", "tel:")):
            continue
        abs_url = urljoin(base_url, href)
        text = " ".join((a.text_content() or "").split())
        title_attr = (a.get("title") or "").strip()
        parent_text = ""
        parent = a.getparent()
        if parent is not None:
            parent_text = " ".join((parent.text_content() or "").split())[:300]
        out.append(
            {
                "url": abs_url,
                "text": text or title_attr,
                "context": parent_text,
            }
        )
    return out
