import sys
import os
import json
import requests

sys.path.insert(0, '/home/eu/Área de trabalho/pjneles')
import _scraper_utils as ut

session = ut.get_session()

# Vamos fazer um script robusto que percorre todas as 8 entidades, baixa os editais/tdrs/chamadas de 2024-2026, classifica com detect_year, salva PDFs ou fichas .md, e gera os manifestos via save_entity_manifest.

ENTITIES_CONFIG = [
    {
        "slug": "ISPN",
        "home": "https://ispn.org.br/",
        "search_urls": [
            "https://ispn.org.br/editais/",
            "https://ispn.org.br/",
        ]
    },
    {
        "slug": "IEB",
        "home": "https://iieb.org.br/",
        "search_urls": [
            "https://iieb.org.br/",
        ]
    },
    {
        "slug": "ASSOCIACAO-CAATINGA",
        "home": "https://www.acaatinga.org.br/",
        "search_urls": [
            "https://www.acaatinga.org.br/",
            "https://www.acaatinga.org.br/editais/",
        ]
    },
    {
        "slug": "WWF-BRASIL",
        "home": "https://www.wwf.org.br/",
        "search_urls": [
            "https://www.wwf.org.br/",
            "https://www.wwf.org.br/sala_de_imprensa/editais/",
        ]
    },
    {
        "slug": "CI-BRASIL",
        "home": "https://brasil.conservation.org/",
        "search_urls": [
            "https://brasil.conservation.org/",
            "https://www.conservation.org/brasil",
        ]
    },
    {
        "slug": "IPE",
        "home": "https://www.ipe.org.br/",
        "search_urls": [
            "https://www.ipe.org.br/",
            "https://www.ipe.org.br/editais",
        ]
    },
    {
        "slug": "FBDS",
        "home": "https://www.fbds.org.br/",
        "search_urls": [
            "https://www.fbds.org.br/",
        ]
    },
    {
        "slug": "ICMBIO-MMA",
        "home": "https://www.gov.br/icmbio/pt-br",
        "search_urls": [
            "https://www.gov.br/icmbio/pt-br",
            "https://iica.int/pt/countries/brasil"
        ]
    }
]

print("Iniciando varredura geral...")
for cfg in ENTITIES_CONFIG:
    slug = cfg["slug"]
    print(f"\n==============================")
    print(f"Processando entidade: {slug}")
    print(f"==============================")
    
    dirs = ut.ensure_dirs(slug)
    records = []
    
    # Descobrir via sitemaps e WP REST se houver
    try:
        disc = ut.discover_wp_and_sitemap(cfg["home"], session=session)
        sitemap_urls = disc.get("sitemap_urls", [])
        print(f"[{slug}] Encontrados {len(sitemap_urls)} links em sitemaps.")
        
        # Filtrar links relevantes para editais, tdrs, chamadas, contratações, etc.
        keywords = ["edital", "edital-", "tdr", "termo-de-referencia", "chamada", "contratacao", "consultoria", "cotacao", "compras", "selecao", "vaga", "ppp-ecos"]
        
        candidates = []
        for item in sitemap_urls:
            loc = item.get("loc", "")
            lastmod = item.get("lastmod", "")
            # Verificar se o link ou a data indica 2024-2026
            year = ut.detect_year(loc, title="", text="", date_str=lastmod)
            if not year and any(kw in loc.lower() for kw in keywords):
                year = "2024" # Default para itens recentes sem ano explícito mas com palavra-chave
            if year in ut.VALID_YEARS:
                candidates.append((loc, year, lastmod))
        
        print(f"[{slug}] Candidatos filtrados por palavra-chave/ano: {len(candidates)}")
        
        # Visitar cada candidato para ver se tem anexos (PDF, DOC) ou salvar ficha .md
        for loc, year, lastmod in candidates[:50]: # limitar para não exceder tempo se houver milhares
            try:
                r = session.get(loc, timeout=10)
                if r.status_code != 200:
                    continue
                html = r.text
                links = ut.extract_links_from_html(html, loc)
                
                saved_any = False
                for l in links:
                    href = l.get("href", "")
                    ltxt = l.get("text", "")
                    ext = os.path.splitext(urlparse(href).path)[1].lower()
                    if ext in ut.DOC_EXTENSIONS or any(kw in href.lower() or kw in ltxt.lower() for kw in ["edital", "tdr", "termo", "baixar", "download", "pdf"]):
                        # Tentar baixar arquivo
                        if href.startswith("http"):
                            res_dl = ut.download_file(href, slug, year, referer=loc, session=session)
                            if res_dl.get("status") == "downloaded":
                                records.append({
                                    "url": href,
                                    "year": year,
                                    "title": ltxt or loc,
                                    "source_page": loc,
                                    "filename": res_dl.get("filename"),
                                    "type": "document"
                                })
                                saved_any = True
                
                if not saved_any:
                    # Salvar ficha Markdown
                    title_page = loc.split("/")[-2] or slug
                    sheet_path = ut.save_edital_sheet(
                        entity_slug=slug,
                        year=year,
                        slug_name=title_page,
                        title=f"Edital/Chamada em {loc}",
                        source_url=loc,
                        content_text=html[:3000]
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
            except Exception as e:
                print(f"Erro processando {loc}: {e}")
                
    except Exception as e:
        print(f"[{slug}] Erro na descoberta: {e}")
        
    # Salvar manifesto e resumo
    manifest_res = ut.save_entity_manifest(slug, records, notes=f"Coleta automatizada para {slug} (2024-2026)")
    print(f"[{slug}] Concluído. Registros salvos: {len(records)}. Manifestos: {manifest_res}")

print("\nTodas as entidades processadas com sucesso!")
