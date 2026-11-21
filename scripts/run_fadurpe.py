import os
import sys
import logging
from pathlib import Path
import requests

sys.path.insert(0, '/home/eu/Área de trabalho/pjneles')
import _scraper_utils

logging.basicConfig(level=logging.INFO, format='%(asctime)s [%(levelname)s] %(message)s')

BASE_DIR = Path('/home/eu/Área de trabalho/pjneles')
entity = 'FADURPE'
base_url = 'https://fadurpe.com.br/'

ent_dir = BASE_DIR / entity
for y in ['2024', '2025', '2026']:
    (ent_dir / y).mkdir(parents=True, exist_ok=True)
    
discovery = _scraper_utils.discover_wp_and_sitemap(base_url, after_iso='2024-01-01T00:00:00')
session = _scraper_utils.get_session()

records = []
seen_urls = set()

for media in discovery.get('wp_media', []):
    m_url = media.get('source_url')
    if not m_url or m_url in seen_urls:
        continue
    m_title = media.get('title', {}).get('rendered', '')
    m_date = media.get('date', '')
    
    if not any(m_url.lower().endswith(ext) for ext in _scraper_utils.DOC_EXTENSIONS):
        continue
        
    year = _scraper_utils.detect_year(m_url, m_title, '', m_date)
    if not year:
        continue
        
    seen_urls.add(m_url)
    try:
        res = _scraper_utils.download_file(
            url=m_url,
            entity_slug=entity,
            year=year,
            session=session,
            filename_hint=m_title
        )
        if res and res.get('local_path'):
            records.append({
                'entity': entity,
                'year': year,
                'source_url': m_url,
                'file_url': m_url,
                'local_path': res['local_path'],
                'title': m_title or Path(m_url).name,
                'date': m_date,
                'sha256': res.get('sha256')
            })
    except Exception as e:
        logging.debug(f"Falha ao baixar media {m_url}: {e}")

for post in discovery.get('wp_posts', []):
    p_url = post.get('link')
    p_title = post.get('title', {}).get('rendered', '')
    p_date = post.get('date', '')
    p_content = post.get('content', {}).get('rendered', '')
    
    year = _scraper_utils.detect_year(p_url, p_title, p_content, p_date)
    if not year:
        continue
        
    links = _scraper_utils.extract_links_from_html(p_content, p_url)
    doc_links = [l for l in links if any(l.lower().endswith(ext) for ext in _scraper_utils.DOC_EXTENSIONS)]
    
    if doc_links:
        for dl in doc_links:
            if dl in seen_urls:
                continue
            seen_urls.add(dl)
            try:
                res = _scraper_utils.download_file(
                    url=dl,
                    entity_slug=entity,
                    year=year,
                    session=session,
                    referer=p_url,
                    filename_hint=p_title
                )
                if res and res.get('local_path'):
                    records.append({
                        'entity': entity,
                        'year': year,
                        'source_url': p_url,
                        'file_url': dl,
                        'local_path': res['local_path'],
                        'title': p_title,
                        'date': p_date,
                        'sha256': res.get('sha256')
                    })
            except Exception as e:
                logging.debug(f"Falha ao baixar doc de post {dl}: {e}")

manifest_res = _scraper_utils.save_entity_manifest(
    entity_slug=entity,
    records=records,
    notes=f"Extração FADURPE (2024-2026)."
)
logging.info(f"=== FADURPE Concluído: {len(records)} registros catalogados. Manifestos: {manifest_res} ===")
