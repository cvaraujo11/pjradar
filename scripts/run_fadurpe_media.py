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
        logging.debug(f"Falha media {m_url}: {e}")

manifest_res = _scraper_utils.save_entity_manifest(
    entity_slug=entity,
    records=records,
    notes=f"Extração FADURPE WP Media (2024-2026)."
)
logging.info(f"=== FADURPE Media Concluído: {len(records)} registros. ===")
