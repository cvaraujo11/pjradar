
import sys, os, time
from urllib.parse import urljoin
sys.path.insert(0, '/home/eu/Área de trabalho/pjneles')
import _scraper_utils

ENTITIES = {
    'FEST': ['https://fest.org.br/editais/', 'https://fest.org.br/'],
    'FINATEC': ['https://www.finatec.org.br/trabalhe-conosco/', 'https://www.finatec.org.br/compras-e-licitacoes/', 'https://www.finatec.org.br/'],
    'FUNPEC': ['https://funpec.br/'],
    'FADESP': ['https://portalfadesp.org.br/']
}

session = _scraper_utils.get_session()

def scrape_entity(entity):
    print(f'=== SCRAPING {entity} ===')
    records = []
    downloaded_urls = set()
    
    base_url = ENTITIES[entity][0]
    wp_data = _scraper_utils.discover_wp_and_sitemap(base_url, session=session)
    print(f'{entity} sitemap urls:', len(wp_data.get('sitemap_urls', [])))
    
    candidates = {} # url -> (title, date_str)
    
    for u in wp_data.get('sitemap_urls', []):
        loc = u.get('loc')
        if loc:
            candidates[loc] = ('', u.get('lastmod', ''))
            
    for start_url in ENTITIES[entity]:
        try:
            r = session.get(start_url, timeout=20)
            if r.status_code == 200:
                links = _scraper_utils.extract_links_from_html(r.text, start_url)
                for item in links:
                    l = item.get('url')
                    if l:
                        candidates[l] = (item.get('text', ''), '')
        except Exception as e:
            print(f'Error fetching {start_url}: {e}')
            
    print(f'{entity}: Total candidates collected: {len(candidates)}')
    
    for url, (title, date_str) in candidates.items():
        if any(url.lower().endswith(ext) for ext in _scraper_utils.DOC_EXTENSIONS):
            if _scraper_utils.is_institutional_noise(url, title):
                continue
            year = _scraper_utils.detect_year(url, title=title, date_str=date_str)
            if year in ['2024', '2025', '2026']:
                if url not in downloaded_urls:
                    downloaded_urls.add(url)
                    res = _scraper_utils.download_file(url, entity, year, session=session)
                    if res.get('success') or res.get('skipped'):
                        records.append({
                            'url': url,
                            'title': title or os.path.basename(url),
                            'year': year,
                            'filepath': str(res.get('filepath', '')),
                            'status': res.get('status', 'downloaded')
                        })
            else:
                # Let's check if the URL path contains 2024, 2025 or 2026 even if detect_year returned None or older
                if any(y in url for y in ['/2024/', '/2025/', '/2026/']):
                    y = '2024' if '/2024/' in url else ('2025' if '/2025/' in url else '2026')
                    if url not in downloaded_urls:
                        downloaded_urls.add(url)
                        res = _scraper_utils.download_file(url, entity, y, session=session)
                        if res.get('success') or res.get('skipped'):
                            records.append({
                                'url': url,
                                'title': title or os.path.basename(url),
                                'year': y,
                                'filepath': str(res.get('filepath', '')),
                                'status': res.get('status', 'downloaded')
                            })

    manifest_res = _scraper_utils.save_entity_manifest(entity, records, notes=f'Automated extraction for {entity} 2024-2026')
    print(f'{entity} finished. Records saved: {len(records)}')
    print(manifest_res)

if __name__ == '__main__':
    for ent in ['FEST', 'FINATEC', 'FUNPEC', 'FADESP']:
        try:
            scrape_entity(ent)
        except Exception as e:
            print(f'Error scraping {ent}: {e}')
