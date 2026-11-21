import sys
sys.path.insert(0, '/home/eu/Área de trabalho/pjneles')
import _scraper_utils as utils
import os
import requests
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed

BASE_DIR = '/home/eu/Área de trabalho/pjneles/FUNBIO'
utils.ensure_dirs(BASE_DIR)

print("Starting Robust Funbio scraper...")

urls_to_visit = set()

# 1. Parse sitemaps
sitemaps = [
    'https://www.funbio.org.br/compras_contratacoes-sitemap.xml',
    'https://www.funbio.org.br/editaiscpt-sitemap.xml',
    'https://www.funbio.org.br/chamadas_de_projetos-sitemap.xml',
    'https://www.funbio.org.br/bolsa_funbio-sitemap.xml',
    'https://chamadas.funbio.org.br/sitemap.xml'
]

for sm in sitemaps:
    try:
        r = requests.get(sm, timeout=15)
        if r.status_code == 200:
            root = ET.fromstring(r.content)
            # Find all loc tags regardless of namespace prefix
            for elem in root.iter():
                if elem.tag.endswith('loc') and elem.text:
                    urls_to_visit.add(elem.text.strip())
    except Exception as e:
        print(f"Error parsing {sm}: {e}")

# Add pagination for compras-e-contratacoes
for p in range(1, 35):
    urls_to_visit.add(f'https://www.funbio.org.br/compras-e-contratacoes/page/{p}/')

print(f"Total unique URLs gathered: {len(urls_to_visit)}")

records = []
download_tasks = []
session = utils.get_session()

def process_page(url):
    try:
        r = session.get(url, timeout=15)
        if r.status_code != 200:
            return
        html = r.text
        year = utils.detect_year(html, url) or '2024'
        if int(year) < 2024:
            return # Skip older
            
        links = utils.extract_links_from_html(html, url)
        doc_found = False
        for l in links:
            lower = l.lower()
            if any(lower.endswith(ext) or ext in lower for ext in ['.pdf', '.zip', '.docx', '.doc', '.xlsx', '.xls']):
                if not utils.is_institutional_noise(l):
                    download_tasks.append((l, year, url))
                    doc_found = True
        
        if not doc_found and ('compras_contratacoes' in url or 'editais' in url or 'chamadas' in url):
            if url.strip('/') not in ['https://www.funbio.org.br/compras_contratacoes', 'https://www.funbio.org.br/editais', 'https://www.funbio.org.br/chamadas_de_projetos', 'https://chamadas.funbio.org.br']:
                records.append({
                    'title': url.split('/')[-2] or 'Edital Funbio',
                    'url': url,
                    'year': year,
                    'html_content': html
                })
    except Exception as e:
        pass

print("Processing URLs...")
with ThreadPoolExecutor(max_workers=15) as executor:
    list(executor.map(process_page, list(urls_to_visit)))

print(f"Found {len(download_tasks)} potential files and {len(records)} detail pages.")

# Deduplicate downloads
unique_downloads = {}
for dl, yr, src in download_tasks:
    if dl not in unique_downloads:
        unique_downloads[dl] = (yr, src)

print(f"Unique downloads: {len(unique_downloads)}")

file_download_list = [(dl, yr) for dl, (yr, src) in unique_downloads.items()]

def download_worker(item):
    url, yr = item
    try:
        return utils.download_file(url, BASE_DIR, yr)
    except:
        return None

downloaded_paths = []
print("Downloading files...")
with ThreadPoolExecutor(max_workers=15) as executor:
    results = list(executor.map(download_worker, file_download_list))
    for res in results:
        if res:
            downloaded_paths.append(res)

print(f"Downloaded {len(downloaded_paths)} files.")

# Save edital sheets
for rec in records:
    try:
        utils.save_edital_sheet(BASE_DIR, rec['year'], rec['title'], rec['url'], rec.get('html_content', ''))
    except:
        pass

utils.save_entity_manifest('FUNBIO', records, notes=f"Downloaded {len(downloaded_paths)} files and saved {len(records)} edital sheets across 2024-2026.")

for yr in ['2024', '2025', '2026']:
    yr_dir = os.path.join(BASE_DIR, yr)
    if os.path.exists(yr_dir):
        print(f"FUNBIO/{yr}: {len(os.listdir(yr_dir))} files")
    else:
        print(f"FUNBIO/{yr}: 0 files")

print("Done!")
