import os
import sys
import logging
from pathlib import Path
import requests

sys.path.insert(0, '/home/eu/Área de trabalho/pjneles')
import _scraper_utils

logging.basicConfig(level=logging.INFO, format='%(asctime)s [%(levelname)s] %(message)s')

BASE_DIR = Path('/home/eu/Área de trabalho/pjneles')

ENTITIES = {
    'FADE-UFPE': 'https://fade.org.br/',
    'FADURPE': 'https://fadurpe.com.br/',
    'FUNETEC-PB': 'https://www.funetec.org.br/',
    'PaqTcPB': 'https://paqtc.org.br/'
}

def process_entity(entity, base_url):
    logging.info(f"=== Processando {entity} ({base_url}) ===")
    ent_dir = BASE_DIR / entity
    for y in ['2024', '2025', '2026']:
        (ent_dir / y).mkdir(parents=True, exist_ok=True)
        
    discovery = _scraper_utils.discover_wp_and_sitemap(base_url, after_iso='2024-01-01T00:00:00')
    session = _scraper_utils.get_session()
    
    records = []
    seen_urls = set()

    # 1. WP Media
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
            logging.debug(f"Falha ao baixar media {m_url}: {e}")

    # 2. WP Posts
    for post in discovery.get('wp_posts', []):
        p_url = post.get('link')
        p_title = post.get('title', {}).get('rendered', '')
        p_date = post.get('date', '')
        p_content = post.get('content', {}).get('rendered', '')
        
        year = _scraper_utils.detect_year(p_url, p_title, p_content, p_date)
        if not year:
            continue
            
        links = _scraper_utils.extract_links_from_html(p_content, p_url)
        doc_links = [l for l in links if any(l.lower().endswith(ext) for ext in _scraper_utils.DOC_EXTENSIONS)]
        
        if doc_links:
            for dl in doc_links:
                if dl in seen_urls:
                    continue
                seen_urls.add(dl)
                try:
                    res = _scraper_utils.download_file(
                        url=dl,
                        entity_slug=entity,
                        year=year,
                        session=session,
                        referer=p_url,
                        filename_hint=p_title
                    )
                    if res and res.get('local_path'):
                        records.append({
                            'entity': entity,
                            'year': year,
                            'source_url': p_url,
                            'file_url': dl,
                            'local_path': res['local_path'],
                            'title': p_title,
                            'date': p_date,
                            'sha256': res.get('sha256')
                        })
                except Exception as e:
                    logging.debug(f"Falha ao baixar doc de post {dl}: {e}")
        else:
            if any(kw in p_title.lower() or kw in p_content.lower() for kw in ['edital', 'licita', 'chamada', 'seleção', 'bolsa', 'contrat', 'concurso', 'tomada', 'pregue']):
                try:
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
                except Exception as e:
                    logging.debug(f"Falha ao salvar edital sheet {p_url}: {e}")

    # 3. Sitemap URLs
    for sm in discovery.get('sitemap_urls', []):
        sm_url = sm.get('loc')
        sm_mod = sm.get('lastmod', '')
        if not sm_url or sm_url in seen_urls:
            continue
            
        year = _scraper_utils.detect_year(sm_url, '', '', sm_mod)
        if not year:
            continue
            
        if any(sm_url.lower().endswith(ext) for ext in _scraper_utils.DOC_EXTENSIONS):
            seen_urls.add(sm_url)
            try:
                res = _scraper_utils.download_file(
                    url=sm_url,
                    entity_slug=entity,
                    year=year,
                    session=session
                )
                if res and res.get('local_path'):
                    records.append({
                        'entity': entity,
                        'year': year,
                        'source_url': sm_url,
                        'file_url': sm_url,
                        'local_path': res['local_path'],
                        'title': Path(sm_url).name,
                        'date': sm_mod,
                        'sha256': res.get('sha256')
                    })
            except Exception as e:
                logging.debug(f"Falha ao baixar sitemap doc {sm_url}: {e}")
        else:
            try:
                resp = session.get(sm_url, timeout=10)
                if resp.status_code == 200 and not _scraper_utils._is_html_payload(resp):
                    links = _scraper_utils.extract_links_from_html(resp.text, sm_url)
                    for dl in links:
                        if any(dl.lower().endswith(ext) for ext in _scraper_utils.DOC_EXTENSIONS) and dl not in seen_urls:
                            seen_urls.add(dl)
                            res = _scraper_utils.download_file(
                                url=dl,
                                entity_slug=entity,
                                year=year,
                                session=session,
                                referer=sm_url
                            )
                            if res and res.get('local_path'):
                                records.append({
                                    'entity': entity,
                                    'year': year,
                                    'source_url': sm_url,
                                    'file_url': dl,
                                    'local_path': res['local_path'],
                                    'title': Path(dl).name,
                                    'date': sm_mod,
                                    'sha256': res.get('sha256')
                                })
            except Exception as e:
                logging.debug(f"Erro ao raspar sitemap page {sm_url}: {e}")

    # Save manifest
    manifest_res = _scraper_utils.save_entity_manifest(
        entity_slug=entity,
        records=records,
        notes=f"Extração abrangente (WP REST, sitemaps, mídias e HTML sheets) para {entity} (2024-2026)."
    )
    logging.info(f"=== {entity} Concluído: {len(records)} registros catalogados. Manifestos: {manifest_res} ===")
    return records

if __name__ == '__main__':
    for ent, url in ENTITIES.items():
        try:
            process_entity(ent, url)
        except Exception as e:
            logging.error(f"Erro fatal em {ent}: {e}")
