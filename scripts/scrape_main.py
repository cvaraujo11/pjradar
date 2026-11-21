import sys
sys.path.insert(0, '/home/eu/Área de trabalho/pjneles')
import os
import requests
from urllib.parse import urljoin
from _scraper_utils import (
    get_session, discover_wp_and_sitemap, detect_year, 
    download_file, save_edital_sheet, save_entity_manifest,
    extract_links_from_html
)

session = get_session()

def scrape_entity(name, base_url, entity_dir):
    print(f"==============================")
    print(f"Scraping {name}: {base_url}")
    print(f"==============================")
    
    links_map = {} # url -> {text, context, year}
    
    # 1. WP & Sitemap discovery
    try:
        wp_data = discover_wp_and_sitemap(base_url, session)
        print(f"[{name}] Sitemaps found: {len(wp_data.get('sitemaps', []))}")
        print(f"[{name}] Sitemap URLs found: {len(wp_data.get('sitemap_urls', []))}")
        print(f"[{name}] WP Posts found: {len(wp_data.get('wp_posts', []))}")
        print(f"[{name}] WP Media found: {len(wp_data.get('wp_media', []))}")
        
        for u_dict in wp_data.get('sitemap_urls', []):
            loc = u_dict.get('loc')
            if loc:
                links_map[loc] = {"text": loc, "context": "sitemap", "year": detect_year(loc, loc)}
                
        for post in wp_data.get('wp_posts', []):
            link = post.get('link')
            title = post.get('title', {}).get('rendered', '')
            date_str = post.get('date', '')
            if link:
                yr = detect_year(link, title + " " + date_str)
                links_map[link] = {"text": title, "context": date_str, "year": yr}
                
        for media in wp_data.get('wp_media', []):
            source_url = media.get('source_url')
            title = media.get('title', {}).get('rendered', '')
            date_str = media.get('date', '')
            if source_url:
                yr = detect_year(source_url, title + " " + date_str)
                links_map[source_url] = {"text": title, "context": date_str, "year": yr}
    except Exception as e:
        print(f"[{name}] WP/Sitemap discovery error: {e}")
        
    # 2. Direct HTML crawl of main page and typical subpages
    subpaths = ["", "editais", "selecoes", "licitacoes", "bolsas", "contratacoes", "chamadas", "concursos", "transparencia", "noticias"]
    for p in subpaths:
        u = urljoin(base_url, p)
        try:
            r = session.get(u, timeout=15)
            if r.status_code == 200:
                html_links = extract_links_from_html(r.text, u)
                for item in html_links:
                    u_link = item['url']
                    txt = item['text']
                    ctx = item['context']
                    yr = detect_year(u_link, txt + " " + ctx)
                    if u_link not in links_map:
                        links_map[u_link] = {"text": txt, "context": ctx, "year": yr}
        except Exception as e:
            print(f"[{name}] Error crawling path {u}: {e}")
            
    print(f"[{name}] Total unique collected links/resources: {len(links_map)}")
    
    downloaded_count = 0
    items = []
    
    for link, info in links_map.items():
        year = info['year']
        if year not in ["2024", "2025", "2026"]:
            continue
            
        lower_link = link.lower()
        is_doc = any(lower_link.endswith(ext) or ext in lower_link for ext in ['.pdf', '.doc', '.docx', '.zip', '.rar', 'download='])
        
        if is_doc:
            dest_dir = os.path.join(entity_dir, year)
            filepath = download_file(link, dest_dir, session=session)
            if filepath:
                downloaded_count += 1
                items.append({
                    "url": link,
                    "title": info['text'],
                    "year": year,
                    "file_path": filepath,
                    "type": "file"
                })
        else:
            # Check if it looks like an edital/selection page
            txt_lower = (info['text'] + " " + info['context'] + " " + link).lower()
            if any(k in txt_lower for k in ['edital', 'selecao', 'bolsa', 'licitacao', 'chamada', 'contrato', 'concurso', 'resultado']):
                dest_dir = os.path.join(entity_dir, year)
                try:
                    r = session.get(link, timeout=15)
                    if r.status_code == 200 and len(r.text) > 500:
                        sheet_path = save_edital_sheet(link, r.text, dest_dir)
                        if sheet_path:
                            downloaded_count += 1
                            items.append({
                                "url": link,
                                "title": info['text'],
                                "year": year,
                                "file_path": sheet_path,
                                "type": "markdown_sheet"
                            })
                except Exception as e:
                    print(f"[{name}] Error saving sheet for {link}: {e}")
                    
    save_entity_manifest(entity_dir, items)
    print(f"[{name}] Finished. Total downloaded/saved for 2024-2026: {downloaded_count}")

if __name__ == "__main__":
    entities = [
        ("FGD", "https://fgduque.org.br/", "/home/eu/Área de trabalho/pjneles/FGD"),
        ("FCPC", "https://fcpc.ufc.br/", "/home/eu/Área de trabalho/pjneles/FCPC"),
        ("FAIFCE", "https://faifce.ifce.edu.br/", "/home/eu/Área de trabalho/pjneles/FAIFCE"),
        ("FADEX", "https://www.fadex.org.br/", "/home/eu/Área de trabalho/pjneles/FADEX"),
    ]
    for name, url, directory in entities:
        try:
            scrape_entity(name, url, directory)
        except Exception as e:
            print(f"CRITICAL ERROR scraping {name}: {e}")
