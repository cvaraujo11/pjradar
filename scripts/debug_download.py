
import sys, os
sys.path.insert(0, '/home/eu/Área de trabalho/pjneles')
import _scraper_utils

session = _scraper_utils.get_session()
wp_data = _scraper_utils.discover_wp_and_sitemap('https://fest.org.br/', session=session)
for u in wp_data.get('sitemap_urls', []):
    loc = u.get('loc', '')
    if any(loc.lower().endswith(ext) for ext in _scraper_utils.DOC_EXTENSIONS):
        print('Found doc in sitemap:', loc, u.get('lastmod'))
        year = _scraper_utils.detect_year(loc, title='', date_str=u.get('lastmod', ''))
        print('  Detected year:', year)
        if not year and any(y in loc for y in ['/2024/', '/2025/', '/2026/']):
            year = '2024' if '/2024/' in loc else ('2025' if '/2025/' in loc else '2026')
            print('  Path year:', year)
        if year in ['2024', '2025', '2026']:
            res = _scraper_utils.download_file(loc, 'FEST', year, session=session)
            print('  Download result:', res)
        break
