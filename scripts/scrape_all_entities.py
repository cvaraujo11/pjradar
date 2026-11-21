import sys
sys.path.insert(0, '/home/eu/Área de trabalho/pjneles')
import _scraper_utils as u
import os
import requests
from urllib.parse import urlparse

def scrape_entity(entity_slug, base_url, seed_urls):
    print(f"\n=== Iniciando coleta para {entity_slug} ===")
    dirs = u.ensure_dirs(entity_slug)
    records = []
    visited = set()
    
    to_visit = list(seed_urls)
    try:
        disc = u.discover_wp_and_sitemap(base_url)
        for sm in disc.get('sitemap_urls', []):
            loc = sm.get('loc')
            if loc:
                to_visit.append(loc)
        for post in disc.get('wp_posts', []):
            link = post.get('link')
            if link:
                to_visit.append(link)
    except Exception as e:
        print(f"Erro no discover para {entity_slug}: {e}")

    sess = u.get_session()
    queue = list(dict.fromkeys(to_visit))
    links_to_process = []
    
    for url in queue[:250]:
        if url in visited:
            continue
        visited.add(url)
        try:
            r = sess.get(url, timeout=12)
            if r.status_code != 200:
                continue
            content_type = r.headers.get('content-type', '').lower()
            if 'text/html' in content_type:
                extracted = u.extract_links_from_html(r.text, url)
                for item in extracted:
                    l_url = item['url']
                    l_text = item['text']
                    if u.is_institutional_noise(l_url, l_text):
                        continue
                    parsed = urlparse(l_url)
                    ext = os.path.splitext(parsed.path)[1].lower()
                    if ext in u.DOC_EXTENSIONS:
                        links_to_process.append({
                            'url': l_url,
                            'title': l_text,
                            'source': url
                        })
                    elif any(k in l_url.lower() or k in l_text.lower() for k in ['edital', 'chamada', 'selec', 'licit', 'compr', 'cotac', 'bolsa', 'contrat', 'aviso', 'processo']):
                        links_to_process.append({
                            'url': l_url,
                            'title': l_text,
                            'source': url
                        })
        except Exception:
            pass

    unique_links = {}
    for item in links_to_process:
        unique_links[item['url']] = item

    print(f"Total de links candidatos para {entity_slug}: {len(unique_links)}")

    for url, item in unique_links.items():
        title = item['title']
        source = item['source']
        
        year = u.detect_year(url, title, '')
        if not year:
            try:
                r_src = sess.get(source, timeout=8)
                year = u.detect_year(source, r_src.text, title)
            except:
                pass
        
        parsed = urlparse(url)
        ext = os.path.splitext(parsed.path)[1].lower()
        
        if ext in u.DOC_EXTENSIONS:
            if year in u.VALID_YEARS:
                target_dir = dirs[year]
                saved_path = u.download_file(url, target_dir, year=year)
                if saved_path:
                    # saved_path pode ser Path ou dict
                    p_str = str(saved_path.get('path')) if isinstance(saved_path, dict) else str(saved_path)
                    records.append({
                        'url': url,
                        'title': title,
                        'year': year,
                        'status': 'downloaded',
                        'path': p_str,
                        'source': source
                    })
                    print(f"[{entity_slug} {year}] Baixado: {p_str}")
        else:
            if year in u.VALID_YEARS:
                try:
                    r_page = sess.get(url, timeout=8)
                    slug_name = u.sanitize_filename(title or 'edital')
                    sheet_path = u.save_edital_sheet(
                        entity_slug=entity_slug,
                        year=year,
                        slug_name=slug_name,
                        title=title or slug_name,
                        source_url=url,
                        content_text=r_page.text[:5000]
                    )
                    if sheet_path:
                        p_str = str(sheet_path.get('path')) if isinstance(sheet_path, dict) else str(sheet_path)
                        records.append({
                            'url': url,
                            'title': title,
                            'year': year,
                            'status': 'sheet_saved',
                            'path': p_str,
                            'source': source
                        })
                        print(f"[{entity_slug} {year}] Ficha salva: {p_str}")
                except Exception:
                    pass

    manifest_res = u.save_entity_manifest(entity_slug, records, notes=f"Coleta automatizada para {entity_slug} (2024-2026)")
    print(f"Manifesto salvo para {entity_slug}: {manifest_res}")
    return records

if __name__ == '__main__':
    entities = [
        ('FADESA', 'https://fadesa.org.br/', ['https://fadesa.org.br/editais', 'https://fadesa.org.br/transparencia', 'https://fadesa.org.br/documentos']),
        ('FAPEX', 'https://www.fapex.org.br/', ['https://fapex.org.br/Fapex/Site/Principal/Edital/index', 'https://fapex.org.br/Fapex/PortalLicitacao/Principal/Home/index']),
        ('FEP', 'https://www.fepba.org.br/home/', ['https://www.fepba.org.br/home/']),
        ('FUNDEPES', 'https://www.fundepes.br/', ['https://www.fundepes.br/']),
        ('FAPESE', 'https://www.fapese.org.br/', ['https://www.fapese.org.br/'])
    ]
    
    for slug, base_url, seeds in entities:
        try:
            scrape_entity(slug, base_url, seeds)
        except Exception as e:
            print(f"Erro fatal em {slug}: {e}")
