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

# Vamos raspar a home e páginas de editais diretamente via HTML se sitemap/WP REST tiver restrições
import bs4

try:
    resp = session.get(base_url, timeout=15)
    if resp.status_code == 200:
        soup = bs4.BeautifulSoup(resp.text, 'lxml')
        for a in soup.find_all('a', href=True):
            href = a['href']
            text = a.get_text(strip=True)
            if any(href.lower().endswith(ext) for ext in _scraper_utils.DOC_EXTENSIONS) and href not in seen_urls:
                seen_urls.add(href)
                full_url = _scraper_utils.urljoin(base_url, href)
                year = _scraper_utils.detect_year(full_url, text, '', '') or '2025' # default to 2025 if recent
                res = _scraper_utils.download_file(
                    url=full_url,
                    entity_slug=entity,
                    year=year,
                    session=session,
                    filename_hint=text
                )
                if res and res.get('local_path'):
                    records.append({
                        'entity': entity,
                        'year': year,
                        'source_url': base_url,
                        'file_url': full_url,
                        'local_path': res['local_path'],
                        'title': text or Path(full_url).name,
                        'date': '',
                        'sha256': res.get('sha256')
                    })
except Exception as e:
    logging.error(f"Erro HTML FADURPE: {e}")

manifest_res = _scraper_utils.save_entity_manifest(
    entity_slug=entity,
    records=records,
    notes=f"Extração HTML FADURPE (2024-2026)."
)
logging.info(f"=== FADURPE HTML Concluído: {len(records)} registros catalogados. ===")
