import sys
sys.path.insert(0, '/home/eu/Área de trabalho/pjneles')
import os
import time
from urllib.parse import urljoin
from _scraper_utils import (
    get_session, discover_wp_and_sitemap, detect_year, 
    download_file, save_edital_sheet, save_entity_manifest,
    lxml_html, extract_links_from_html
)

session = get_session()

def scrape_fgd():
    base_url = "https://fgduque.org.br/"
    entity_dir = "/home/eu/Área de trabalho/pjneles/FGD"
    print(f"Scraping FGD: {base_url}")
    
    links = discover_wp_and_sitemap(base_url, session)
    print(f"FGD discovered links: {len(links)}")
    
    # Also crawl main page and common paths
    extra_paths = ["", "editais", "selecoes", "licitacoes", "bolsas", "contratacoes", "chamadas"]
    for p in extra_paths:
        u = urljoin(base_url, p)
        try:
            r = session.get(u, timeout=15)
            if r.status_code == 200:
                extracted = extract_links_from_html(r.text, u)
                links.update(extracted)
        except Exception as e:
            print(f"Error crawling FGD path {u}: {e}")
            
    downloaded_count = 0
    items = []
    
    for link, text in links:
        year = detect_year(link, text)
        if year not in ["2024", "2025", "2026"]:
            continue
            
        # Check if it's a direct document or a page
        lower_link = link.lower()
        if any(lower_link.endswith(ext) for ext in ['.pdf', '.doc', '.docx', '.zip', '.rar']):
            dest_dir = os.path.join(entity_dir, year)
            filepath = download_file(link, dest_dir, session=session)
            if filepath:
                downloaded_count += 1
                items.append({
                    "url": link,
                    "title": text,
                    "year": year,
                    "file_path": filepath,
                    "type": "file"
                })
        else:
            # Save edital sheet if it looks like an edital page
            if any(k in lower_link or k in text.lower() for k in ['edital', 'selecao', 'bolsa', 'licitacao', 'chamada', 'contrato']):
                dest_dir = os.path.join(entity_dir, year)
                try:
                    r = session.get(link, timeout=15)
                    if r.status_code == 200 and len(r.text) > 500:
                        sheet_path = save_edital_sheet(link, r.text, dest_dir)
                        if sheet_path:
                            downloaded_count += 1
                            items.append({
                                "url": link,
                                "title": text,
                                "year": year,
                                "file_path": sheet_path,
                                "type": "markdown_sheet"
                            })
                except Exception as e:
                    print(f"Error saving sheet for {link}: {e}")
                    
    save_entity_manifest(entity_dir, items)
    print(f"FGD finished. Downloaded/Saved: {downloaded_count}")

if __name__ == "__main__":
    scrape_fgd()
