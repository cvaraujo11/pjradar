import os
import sys
import logging
from pathlib import Path
import requests

sys.path.insert(0, '/home/eu/Área de trabalho/pjneles')
import _scraper_utils

logging.basicConfig(level=logging.INFO, format='%(asctime)s [%(levelname)s] %(message)s')

ENTITIES = {
    'FADE-UFPE': 'https://fade.org.br/',
    'FADURPE': 'https://fadurpe.com.br/',
    'FUNETEC-PB': 'https://www.funetec.org.br/',
    'PaqTcPB': 'https://paqtc.org.br/'
}

BASE_DIR = Path('/home/eu/Área de trabalho/pjneles')

def run_entity(entity, base_url):
    logging.info(f"=== Iniciando extração para {entity} ({base_url}) ===")
    ent_dir = BASE_DIR / entity
    for y in ['2024', '2025', '2026']:
        (ent_dir / y).mkdir(parents=True, exist_ok=True)
        
    discovery = _scraper_utils.discover_wp_and_sitemap(base_url, after_iso='2024-01-01T00:00:00')
    logging.info(f"{entity} discovery: {len(discovery.get('sitemap_urls', []))} sitemap URLs, WP posts: {len(discovery.get('wp_posts', []))}, WP media: {len(discovery.get('wp_media', []))}")
    
    records = []
    seen_urls = set()

    # 1. Process WP posts
    session = _scraper_utils.get_session()
    for post in discovery.get('wp_posts', []):
        p_url = post.get('link')
        p_title = post.get('title', {}).get('rendered', '')
        p_date = post.get('date', '')
        p_content = post.get('content', {}).get('rendered', '')
        
        year = _scraper_utils.detect_year(p_url, p_title, p_content, p_date)
        if not year:
            continue
            
        # Extract links from content
        links = _scraper_utils.extract_links_from_html(p_content, p_url)
        
        # Also check if the post itself is a document or has attachments
        doc_links = [l for l in links if any(l.lower().endswith(ext) for ext in _scraper_utils.DOC_EXTENSIONS)]
        
        if doc_links:
            for dl in doc_links:
                if dl in seen_urls:
                    continue
                seen_urls.add(dl)
                
                # Download file
                out_path = ent_dir / year
                saved = _scraper_utils.download_file(dl, out_path, session=session)
                if saved:
                    records.append({
                        'entity': entity,
                        'year': year,
                        'source_url': p_url,
                        'file_url': dl,
                        'local_path': str(saved),
                        'title': p_title,
                        'date': p_date
                    })
        else:
            # Save edital sheet if it has text content and looks like an edital/licitacao
            if any(kw in p_title.lower() or kw in p_content.lower() for kw in ['edital', 'licita', 'chamada', 'seleção', 'bolsa', 'contrat', 'concurso', 'tomada', 'pregue']):
                sheet_path = _scraper_utils.save_edital_sheet(
                    entity_slug=entity,
                    year=year,
                    title=p_title,
                    url=p_url,
                    text_content=p_content,
                    base_dir=BASE_DIR
                )
                if sheet_path:
                    records.append({
                        'entity': entity,
                        'year': year,
                        'source_url': p_url,
                        'file_url': p_url,
                        'local_path': str(sheet_path),
                        'title': p_title,
                        'date': p_date,
                        'type': 'html_sheet'
                    })

    # 2. Process WP media directly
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
        out_path = ent_dir / year
        saved = _scraper_utils.download_file(m_url, out_path, session=session)
        if saved:
            records.append({
                'entity': entity,
                'year': year,
                'source_url': m_url,
                'file_url': m_url,
                'local_path': str(saved),
                'title': m_title or Path(m_url).name,
                'date': m_date
            })

    # 3. Process sitemap URLs
    for sm in discovery.get('sitemap_urls', []):
        sm_url = sm.get('loc')
        sm_mod = sm.get('lastmod', '')
        if not sm_url or sm_url in seen_urls:
            continue
            
        year = _scraper_utils.detect_year(sm_url, '', '', sm_mod)
        if not year:
            continue
            
        # If sitemap URL is directly a document
        if any(sm_url.lower().endswith(ext) for ext in _scraper_utils.DOC_EXTENSIONS):
            seen_urls.add(sm_url)
            out_path = ent_dir / year
            saved = _scraper_utils.download_file(sm_url, out_path, session=session)
            if saved:
                records.append({
                    'entity': entity,
                    'year': year,
                    'source_url': sm_url,
                    'file_url': sm_url,
                    'local_path': str(saved),
                    'title': Path(sm_url).name,
                    'date': sm_mod
                })
        else:
            # Crawl page for documents
            try:
                resp = session.get(sm_url, timeout=15)
                if resp.status_code == 200 and not _scraper_utils._is_html_payload(resp):
                    links = _scraper_utils.extract_links_from_html(resp.text, sm_url)
                    for dl in links:
                        if any(dl.lower().endswith(ext) for ext in _scraper_utils.DOC_EXTENSIONS) and dl not in seen_urls:
                            seen_urls.add(dl)
                            out_path = ent_dir / year
                            saved = _scraper_utils.download_file(dl, out_path, session=session)
                            if saved:
                                records.append({
                                    'entity': entity,
                                    'year': year,
                                    'source_url': sm_url,
                                    'file_url': dl,
                                    'local_path': str(saved),
                                    'title': Path(dl).name,
                                    'date': sm_mod
                                })
            except Exception as e:
                logging.debug(f"Erro ao raspar sitemap URL {sm_url}: {e}")

    # Save Manifest
    manifest_res = _scraper_utils.save_entity_manifest(
        entity_slug=entity,
        records=records,
        notes=f"Extração automatizada de editais, seleções e licitações para {entity} (2024-2026)."
    )
    logging.info(f"=== Concluído {entity}: {len(records)} registros salvos. Manifestos em {manifest_res} ===")
    return records

if __name__ == '__main__':
    for ent, url in ENTITIES.items():
        try:
            run_entity(ent, url)
        except Exception as e:
            logging.error(f"Erro fatal em {ent}: {e}")
