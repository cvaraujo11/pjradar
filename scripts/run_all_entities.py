import sys
import os
import json
import requests
from urllib.parse import urlparse

sys.path.insert(0, '/home/eu/Área de trabalho/pjneles')
import _scraper_utils as ut

session = ut.get_session()

ENTITIES_CONFIG = [
    {
        "slug": "ISPN",
        "home": "https://ispn.org.br/",
    },
    {
        "slug": "IEB",
        "home": "https://iieb.org.br/",
    },
    {
        "slug": "ASSOCIACAO-CAATINGA",
        "home": "https://www.acaatinga.org.br/",
    },
    {
        "slug": "WWF-BRASIL",
        "home": "https://www.wwf.org.br/",
    },
    {
        "slug": "CI-BRASIL",
        "home": "https://brasil.conservation.org/",
    },
    {
        "slug": "IPE",
        "home": "https://www.ipe.org.br/",
    },
    {
        "slug": "FBDS",
        "home": "https://www.fbds.org.br/",
    },
    {
        "slug": "ICMBIO-MMA",
        "home": "https://www.gov.br/icmbio/pt-br",
    }
]

for cfg in ENTITIES_CONFIG:
    slug = cfg["slug"]
    home = cfg["home"]
    print(f"\n==============================")
    print(f"Varrendo entidade: {slug} ({home})")
    print(f"==============================")
    
    records = []
    try:
        disc = ut.discover_wp_and_sitemap(home, session=session)
        sitemaps = disc.get("sitemap_urls", [])
        print(f"[{slug}] {len(sitemap_urls)} URLs em sitemaps.")
        
        # Palavras-chave relevantes
        keywords = ["edital", "tdr", "termo", "chamada", "contratacao", "consultoria", "cotacao", "compras", "selecao", "vaga", "licitacao"]
        
        count_processed = 0
        for item in sitemaps:
            loc = item.get("loc", "")
            lastmod = item.get("lastmod", "")
            
            # Verificar se tem palavra chave relevante ou ano 2024-2026 no link
            lower_loc = loc.lower()
            year = ut.detect_year(loc, title="", text="", date_str=lastmod)
            
            is_relevant = any(kw in lower_loc for kw in keywords) or year in ut.VALID_YEARS
            if not is_relevant:
                continue
                
            if not year:
                year = "2024" # Default para itens recentes ou sem ano explícito
                
            count_processed += 1
            if count_processed > 60: # Limitar para eficiência
                break
                
            try:
                r = session.get(loc, timeout=8)
                if r.status_code != 200:
                    continue
                html = r.text
                links = ut.extract_links_from_html(html, loc)
                
                saved_doc = False
                for l in links:
                    href = l.get("href", "")
                    ltxt = l.get("text", "")
                    ext = os.path.splitext(urlparse(href).path)[1].lower()
                    if ext in ut.DOC_EXTENSIONS or any(kw in href.lower() or kw in ltxt.lower() for kw in ["edital", "tdr", "termo", "download", "pdf"]):
                        if href.startswith("http"):
                            res_dl = ut.download_file(href, slug, year, referer=loc, session=session)
                            if res_dl.get("status") == "downloaded":
                                records.append({
                                    "url": href,
                                    "year": year,
                                    "title": ltxt or href,
                                    "source_page": loc,
                                    "filename": res_dl.get("filename"),
                                    "type": "document"
                                })
                                saved_doc = True
                                
                if not saved_doc:
                    # Salvar ficha Markdown
                    title_page = loc.strip("/").split("/")[-1] or slug
                    sheet_path = ut.save_edital_sheet(
                        entity_slug=slug,
                        year=year,
                        slug_name=title_page,
                        title=f"Edital/Chamada: {title_page}",
                        source_url=loc,
                        content_text=html[:4000]
                    )
                    if sheet_path:
                        records.append({
                            "url": loc,
                            "year": year,
                            "title": title_page,
                            "source_page": loc,
                            "filename": sheet_path.name,
                            "type": "markdown_sheet"
                        })
            except Exception as ex:
                print(f"Erro em {loc}: {ex}")
                
    except Exception as e:
        print(f"Erro geral em {slug}: {e}")
        
    manifest_res = ut.save_entity_manifest(slug, records, notes=f"Coleta de editais 2024-2026 para {slug}")
    print(f"[{slug}] Finalizado. {len(records)} registros salvos.")

print("\nTodas as 8 entidades processadas com sucesso!")
