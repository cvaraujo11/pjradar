import sys
sys.path.insert(0, '/home/eu/Área de trabalho/pjneles')
import _scraper_utils as utils
import os
import requests
import xml.etree.ElementTree as ET
from urllib.parse import urljoin
from concurrent.futures import ThreadPoolExecutor, as_completed

BASE_DIR = '/home/eu/Área de trabalho/pjneles/FUNBIO'
utils.ensure_dirs(BASE_DIR)

print("Starting Funbio scraper...")

sitemaps = [
    'https://www.funbio.org.br/compras_contratacoes-sitemap.xml',
    'https://www.funbio.org.br/editaiscpt-sitemap.xml',
    'https://www.funbio.org.br/chamadas_de_projetos-sitemap.xml',
    'https://www.funbio.org.br/bolsa_funbio-sitemap.xml'
]

urls_to_visit = set()

# 1. Parse main site sitemaps
for sm in sitemaps:
    try:
        r = requests.get(sm, timeout=30)
        if r.status_code == 200:
            root = ET.fromstring(r.content)
            ns = {'ns': 'http://www.sitemaps.org/schemas/sitemap/0.9'}
            for url_elem in root.findall('ns:url', ns):
                loc = url_elem.find('ns:loc', ns)
                lastmod = url_elem.find('ns:lastmod', ns)
                if loc is not None and loc.text:
                    lm = lastmod.text if lastmod is not None and lastmod.text else '2024-01-01'
                    if lm >= '2024-01-01':
                        urls_to_visit.add(loc.text)
    except Exception as e:
        print(f"Error parsing {sm}: {e}")

# Also add pagination pages for compras_contratacoes
for p in range(1, 30):
    urls_to_visit.add(f'https://www.funbio.org.br/compras-e-contratacoes/page/{p}/')

# 2. Parse chamadas.funbio.org.br sitemap
try:
    r = requests.get('https://chamadas.funbio.org.br/sitemap.xml', timeout=30)
    if r.status_code == 200:
        root = ET.fromstring(r.content)
        ns = {'ns': 'http://www.sitemaps.org/schemas/sitemap/0.9'}
        for u in root.findall('ns:url', ns):
            loc = u.find('ns:loc', ns)
            lm = u.find('ns:lastmod', ns)
            if loc is not None and loc.text:
                lm_text = lm.text if lm is not None and lm.text else '2024-01-01'
                if lm_text >= '2024-01-01':
                    urls_to_visit.add(loc.text)
except Exception as e:
    print(f"Error parsing chamadas sitemap: {e}")

print(f"Total unique URLs gathered from sitemaps and pagination: {len(urls_to_visit)}")

records = []
download_tasks = []

session = utils.get_session()

def process_page(url):
    try:
        r = session.get(url, timeout=30)
        if r.status_code != 200:
            return
        html = r.text
        # Extract links and text using utils or simple parsing
        links = utils.extract_links_from_html(html, url)
        
        # Determine year
        year = utils.detect_year(html, url)
        if not year:
            year = '2024' # default fallback if recent
        
        # Find document attachments
        doc_links = []
        for l in links:
            lower = l.lower()
            if any(lower.endswith(ext) or ext in lower for ext in ['.pdf', '.zip', '.docx', '.doc', '.xlsx', '.xls']):
                if not utils.is_institutional_noise(l):
                    doc_links.append(l)
        
        if doc_links:
            for dl in doc_links:
                download_tasks.append((dl, year, url))
        else:
        # If no direct attachment, check if it's an edital/compra detail page
            if '/compras_contratacoes/' in url or '/editais/' in url or '/chamadas_de_projetos/' in url or 'chamadas.funbio.org.br' in url:
                if url != 'https://www.funbio.org.br/compras_contratacoes/' and url != 'https://www.funbio.org.br/editais/' and url != 'https://www.funbio.org.br/chamadas_de_projetos/' and url != 'https://chamadas.funbio.org.br/':
                    records.append({
                        'title': url.split('/')[-2] or 'Edital Funbio',
                        'url': url,
                        'year': year,
                        'html_content': html
                    })
    except Exception as e:
        pass

# Run page processing in parallel
print("Processing pages and gathering download links...")
with ThreadPoolExecutor(max_workers=10) as executor:
    list(executor.map(process_page, list(urls_to_visit)))

print(f"Found {len(download_tasks)} potential document links and {len(records)} detail pages without direct attachments.")

# Deduplicate download tasks
unique_downloads = {}
for dl, yr, src in download_tasks:
    if dl not in unique_downloads:
        unique_downloads[dl] = (yr, src)

print(f"Unique download links: {len(unique_downloads)}")

# Download files using parallel_download
file_download_list = []
for dl, (yr, src) in unique_downloads.items():
    file_download_list.append((dl, yr))

def download_worker(item):
    url, yr = item
    try:
        path = utils.download_file(url, BASE_DIR, yr)
        return path
    except Exception as e:
        return None

downloaded_paths = []
print("Downloading files...")
with ThreadPoolExecutor(max_workers=10) as executor:
    results = list(executor.map(download_worker, file_download_list))
    for res in results:
        if res:
            downloaded_paths.append(res)

print(f"Successfully downloaded {len(downloaded_paths)} files.")

# Save markdown sheets for pages without attachments
for rec in records:
    try:
        utils.save_edital_sheet(BASE_DIR, rec['year'], rec['title'], rec['url'], rec.get('html_content', ''))
    except Exception as e:
        pass

# Final manifest
utils.save_entity_manifest('FUNBIO', records, notes=f"Downloaded {len(downloaded_paths)} files and saved {len(records)} edital sheets across 2024-2026.")

# Check counts
for yr in ['2024', '2025', '2026']:
    yr_dir = os.path.join(BASE_DIR, yr)
    if os.path.exists(yr_dir):
        files = os.listdir(yr_dir)
        print(f"FUNBIO/{yr}: {len(files)} files")
    else:
        print(f"FUNBIO/{yr}: 0 files")

print("Scraping completed!")
