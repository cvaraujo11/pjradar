import sys
sys.path.insert(0, '/home/eu/Área de trabalho/pjneles')
import _scraper_utils as utils
import os
import requests
import xml.etree.ElementTree as ET

BASE_DIR = '/home/eu/Área de trabalho/pjneles/FUNBIO'
utils.ensure_dirs(BASE_DIR)

print("Starting Corrected Fast Funbio scraper...")

sitemaps = [
    'https://www.funbio.org.br/compras_contratacoes-sitemap.xml',
    'https://www.funbio.org.br/editaiscpt-sitemap.xml',
    'https://www.funbio.org.br/chamadas_de_projetos-sitemap.xml',
    'https://www.funbio.org.br/bolsa_funbio-sitemap.xml',
    'https://chamadas.funbio.org.br/sitemap.xml'
]

urls_to_visit = set()
for sm in sitemaps:
    try:
        r = requests.get(sm, timeout=10)
        if r.status_code == 200:
            root = ET.fromstring(r.content)
            for elem in root.iter():
                if elem.tag.endswith('loc') and elem.text:
                    urls_to_visit.add(elem.text.strip())
    except Exception as e:
        print(f"Error {sm}: {e}")

for p in range(1, 30):
    urls_to_visit.add(f'https://www.funbio.org.br/compras-e-contratacoes/page/{p}/')

print(f"Total URLs to check: {len(urls_to_visit)}")

download_tasks = []
records = []
session = utils.get_session()

count = 0
for url in urls_to_visit:
    count += 1
    if count % 100 == 0:
        print(f"Checked {count}/{len(urls_to_visit)} URLs...")
    try:
        r = session.get(url, timeout=10)
        if r.status_code != 200:
            continue
        html = r.text
        year = utils.detect_year(html, url) or '2024'
        if int(year) < 2024:
            continue
            
        link_dicts = utils.extract_links_from_html(html, url)
        doc_found = False
        for ld in link_dicts:
            l = ld.get('url', '')
            lower = l.lower()
            if any(lower.endswith(ext) or ext in lower for ext in ['.pdf', '.zip', '.docx', '.doc', '.xlsx', '.xls']):
                if not utils.is_institutional_noise(l):
                    download_tasks.append((l, year))
                    doc_found = True
                    
        if not doc_found and ('compras_contratacoes' in url or 'editais' in url or 'chamadas' in url):
            if url.strip('/') not in ['https://www.funbio.org.br/compras_contratacoes', 'https://www.funbio.org.br/editais', 'https://www.funbio.org.br/chamadas_de_projetos', 'https://chamadas.funbio.org.br']:
                records.append({
                    'title': url.split('/')[-2] or 'Edital Funbio',
                    'url': url,
                    'year': year,
                    'html_content': html
                })
    except:
        pass

print(f"Found {len(download_tasks)} files to download and {len(records)} detail pages.")

unique_downloads = {dl: yr for dl, yr in download_tasks}
print(f"Unique files: {len(unique_downloads)}")

downloaded = 0
for dl, yr in unique_downloads.items():
    try:
        path = utils.download_file(dl, BASE_DIR, yr)
        if path:
            downloaded += 1
    except:
        pass

print(f"Successfully downloaded {downloaded} files.")

for rec in records:
    try:
        utils.save_edital_sheet(BASE_DIR, rec['year'], rec['title'], rec['url'], rec.get('html_content', ''))
    except:
        pass

utils.save_entity_manifest('FUNBIO', records, notes=f"Downloaded {downloaded} files and saved {len(records)} edital sheets across 2024-2026.")

for yr in ['2024', '2025', '2026']:
    yr_dir = os.path.join(BASE_DIR, yr)
    if os.path.exists(yr_dir):
        print(f"FUNBIO/{yr}: {len(os.listdir(yr_dir))} files")
    else:
        print(f"FUNBIO/{yr}: 0 files")

print("Corrected scraper completed!")
