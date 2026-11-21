import sys
sys.path.insert(0, '/home/eu/Área de trabalho/pjneles')
import os
import requests
from urllib.parse import urlparse
from _scraper_utils import (
    get_session, discover_wp_and_sitemap, detect_year, 
    download_file, save_edital_sheet, save_entity_manifest,
    extract_links_from_html
)

session = get_session()

ENTITIES_CONFIG = [
    ("FGD", "https://fgduque.org.br/"),
    ("FCPC", "https://fcpc.ufc.br/"),
    ("FAIFCE", "https://faifce.ifce.edu.br/"),
    ("FADEX", "https://www.fadex.org.br/"),
]

def scrape_all():
    for name, base_url in ENTITIES_CONFIG:
        print(f"\n========================================")
        print(f"Scraping entity: {name} ({base_url})")
        print(f"========================================")
        
        records = []
        seen_urls = set()
        
        # 1. WP & Sitemap discovery
        try:
            wp_data = discover_wp_and_sitemap(base_url, session)
            print(f"[{name}] Sitemaps: {len(wp_data.get('sitemaps', []))}, Sitemap URLs: {len(wp_data.get('sitemap_urls', []))}")
            print(f"[{name}] WP Posts: {len(wp_data.get('wp_posts', []))}, WP Media: {len(wp_data.get('wp_media', []))}")
            
            for u_dict in wp_data.get('sitemap_urls', []):
                loc = u_dict.get('loc')
                if loc and loc not in seen_urls:
                    seen_urls.add(loc)
                    yr = detect_year(loc, loc)
                    if yr in ["2024", "2025", "2026"]:
                        records.append({"url": loc, "title": loc, "year": yr, "type": "sitemap_url"})
                        
            for post in wp_data.get('wp_posts', []):
                link = post.get('link')
                title = post.get('title', {}).get('rendered', '')
                date_str = post.get('date', '')
                if link and link not in seen_urls:
                    seen_urls.add(link)
                    yr = detect_year(link, title + " " + date_str)
                    if yr in ["2024", "2025", "2026"]:
                        records.append({"url": link, "title": title, "year": yr, "type": "wp_post", "content_text": title})
                        
            for media in wp_data.get('wp_media', []):
                source_url = media.get('source_url')
                title = media.get('title', {}).get('rendered', '')
                date_str = media.get('date', '')
                if source_url and source_url not in seen_urls:
                    seen_urls.add(source_url)
                    yr = detect_year(source_url, title + " " + date_str)
                    if yr in ["2024", "2025", "2026"]:
                        records.append({"url": source_url, "title": title, "year": yr, "type": "wp_media"})
        except Exception as e:
            print(f"[{name}] WP/Sitemap error: {e}")
            
        # 2. HTML crawl of main pages
        subpaths = ["", "editais", "selecoes", "licitacoes", "bolsas", "contratacoes", "chamadas", "concursos", "transparencia"]
        for p in subpaths:
            u = f"{base_url.rstrip('/')}/{p}" if p else base_url
            try:
                r = session.get(u, timeout=15)
                if r.status_code == 200:
                    links = extract_links_from_html(r.text, u)
                    for item in links:
                        link = item['url']
                        if link in seen_urls:
                            continue
                        seen_urls.add(link)
                        txt = item['text']
                        ctx = item['context']
                        yr = detect_year(link, txt + " " + ctx)
                        if yr in ["2024", "2025", "2026"]:
                            records.append({"url": link, "title": txt, "year": yr, "type": "html_link", "content_text": ctx})
            except Exception as e:
                print(f"[{name}] Crawl error on {u}: {e}")
                
        print(f"[{name}] Total candidates for 2024-2026: {len(records)}")
        
        final_records = []
        for rec in records:
            link = rec['url']
            yr = rec['year']
            lower_link = link.lower()
            is_doc = any(lower_link.endswith(ext) or ext in lower_link for ext in ['.pdf', '.doc', '.docx', '.zip', '.rar', 'download='])
            
            if is_doc:
                res = download_file(link, name, yr, session=session)
                if isinstance(res, dict) and res.get("status") in ("downloaded", "exists"):
                    final_records.append({
                        "url": link,
                        "title": rec['title'],
                        "year": yr,
                        "path": res.get("path"),
                        "status": res.get("status")
                    })
            else:
                # Save edital sheet if it matches edital terms
                txt_lower = (rec['title'] + " " + rec.get('content_text', '') + " " + link).lower()
                if any(k in txt_lower for k in ['edital', 'selecao', 'bolsa', 'licitacao', 'chamada', 'contrato', 'concurso', 'resultado']):
                    try:
                        r = session.get(link, timeout=15)
                        if r.status_code == 200 and len(r.text) > 300:
                            slug_name = urlparse(link).path.strip('/').replace('/', '_') or "edital_page"
                            fpath = save_edital_sheet(
                                entity_slug=name,
                                year=yr,
                                slug_name=slug_name,
                                title=rec['title'] or link,
                                source_url=link,
                                content_text=r.text[:5000]
                            )
                            if fpath:
                                final_records.append({
                                    "url": link,
                                    "title": rec['title'],
                                    "year": yr,
                                    "path": str(fpath),
                                    "status": "sheet_saved"
                                })
                    except Exception as e:
                        print(f"[{name}] Error saving sheet for {link}: {e}")
                        
        save_entity_manifest(name, final_records)
        print(f"[{name}] Completed. Successfully processed/downloaded items: {len(final_records)}")

if __name__ == "__main__":
    scrape_all()
