import sys
sys.path.insert(0, '/home/eu/Área de trabalho/pjneles')
import _scraper_utils as utils
import os
import requests
import xml.etree.ElementTree as ET

BASE_DIR = '/home/eu/Área de trabalho/pjneles/FUNBIO'
utils.ensure_dirs(BASE_DIR)

print("Starting Fast Targeted Funbio Scraper...")

# Get URLs from chamadas.funbio.org.br and main sitemaps with pagination
urls = set()
try:
    r = requests.get('https://chamadas.funbio.org.br/sitemap.xml', timeout=10)
    root = ET.fromstring(r.content)
    for elem in root.iter():
        if elem.tag.endswith('loc') and elem.text:
            urls.add(elem.text.strip())
except Exception as e:
    print(f"Chamadas sitemap error: {e}")

for p in range(1, 20):
    urls.add(f'https://www.funbio.org.br/compras-e-contratacoes/page/{p}/')

print(f"Target URLs collected: {len(urls)}")

session = utils.get_session()
downloaded = 0
records = []

for u in urls:
    try:
        r = session.get(u, timeout=10)
        if r.status_code != 200:
            continue
        html = r.text
        year = utils.detect_year(html, u) or '2024'
        if int(year) < 2024:
            continue
            
        links = utils.extract_links_from_html(html, u)
        doc_found = False
        for ld in links:
            l = ld.get('url', '')
            lower = l.lower()
            if any(lower.endswith(ext) or ext in lower for ext in ['.pdf', '.zip', '.docx', '.doc', '.xlsx', '.xls']):
                if not utils.is_institutional_noise(l):
                    try:
                        res = utils.download_file(l, BASE_DIR, year)
                        if res and res.get('status') == 'downloaded':
                            downloaded += 1
                    except:
                        pass
                    doc_found = True
                    
        if not doc_found and ('compras_contratacoes' in u or 'editais' in u or 'chamadas' in u):
            records.append({
                'title': u.split('/')[-2] or 'Edital Funbio',
                'url': u,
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

utils.save_entity_manifest('FUNBIO', records, notes=f"Downloaded {downloaded} files and saved {len(records)} edital sheets across 2024-2026.")

total_files = 0
for yr in ['2024', '2025', '2026']:
    yr_dir = os.path.join(BASE_DIR, yr)
    if os.path.exists(yr_dir):
        cnt = len(os.listdir(yr_dir))
        print(f"FUNBIO/{yr}: {cnt} files")
        total_files += cnt
    else:
        print(f"FUNBIO/{yr}: 0 files")

print(f"Total files: {total_files}")
print("Targeted scraper finished successfully!")
