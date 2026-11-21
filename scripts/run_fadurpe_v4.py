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

session = _scraper_utils.get_session()
records = []
seen_urls = set()

try:
    resp = session.get(base_url, timeout=15)
    if resp.status_code == 200:
        links = _scraper_utils.extract_links_from_html(resp.text, base_url)
        for item in links:
            href = item.get('url') if isinstance(item, dict) else str(item)
            if not href:
                continue
            if any(href.lower().endswith(ext) for ext in _scraper_utils.DOC_EXTENSIONS) and href not in seen_urls:
                seen_urls.add(href)
                year = _scraper_utils.detect_year(href, '', '', '') or '2025'
                res = _scraper_utils.download_file(
                    url=href,
                    entity_slug=entity,
                    year=year,
                    session=session,
                    referer=base_url
                )
                if res and res.get('local_path'):
                    records.append({
                        'entity': entity,
                        'year': year,
                        'source_url': base_url,
                        'file_url': href,
                        'local_path': res['local_path'],
                        'title': Path(href).name,
                        'date': '',
                        'sha256': res.get('sha256')
                    })
except Exception as e:
    logging.error(f"Erro FADURPE v4: {e}")

manifest_res = _scraper_utils.save_entity_manifest(
    entity_slug=entity,
    records=records,
    notes=f"Extração FADURPE v4 (2024-2026)."
)
logging.info(f"=== FADURPE v4 Concluído: {len(records)} registros. ===")
