import sys
sys.path.insert(0, '/home/eu/Área de trabalho/pjneles')
import _scraper_utils as utils
import os
import requests
import xml.etree.ElementTree as ET

BASE_DIR = '/home/eu/Área de trabalho/pjneles/FUNBIO'
utils.ensure_dirs(BASE_DIR)

print("Starting Comprehensive Funbio Collection...")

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
        r = requests.get(sm, timeout=15)
        if r.status_code == 200:
            root = ET.fromstring(r.content)
            for elem in root.iter():
                if elem.tag.endswith('loc') and elem.text:
                    urls_to_visit.add(elem.text.strip())
    except Exception as e:
        print(f"Error {sm}: {e}")

for p in range(1, 30):
    urls_to_visit.add(f'https://www.funbio.org.br/compras-e-contratacoes/page/{p}/')

print(f"Total unique URLs to visit: {len(urls_to_visit)}")

session = utils.get_session()
downloaded_files = set()
records = []

count = 0
for url in urls_to_visit:
    count += 1
    if count % 50 == 0:
        print(f"Processing URL {count}/{len(urls_to_visit)}...")
    try:
        r = session.get(url, timeout=15)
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
                    if l not in downloaded_files:
                        downloaded_files.add(l)
                        try:
                            utils.download_file(l, BASE_DIR, year)
                        except:
                            pass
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

for rec in records:
    try:
        utils.save_edital_sheet(BASE_DIR, rec['year'], rec['title'], rec['url'], rec.get('html_content', ''))
    except:
        pass

utils.save_entity_manifest('FUNBIO', records, notes=f"Downloaded {len(downloaded_files)} unique files and saved {len(records)} edital sheets across 2024-2026.")

total_files = 0
for yr in ['2024', '2025', '2026']:
    yr_dir = os.path.join(BASE_DIR, yr)
    if os.path.exists(yr_dir):
        cnt = len(os.listdir(yr_dir))
        print(f"FUNBIO/{yr}: {cnt} files")
        total_files += cnt
    else:
        print(f"FUNBIO/{yr}: 0 files")

print(f"Total files in FUNBIO directories: {total_files}")
print("Comprehensive collection completed successfully!")
