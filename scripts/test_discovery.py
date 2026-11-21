import sys
import os
import json
import requests
from bs4 import BeautifulSoup
from urllib.parse import urljoin, urlparse

sys.path.insert(0, '/home/eu/Área de trabalho/pjneles')
import _scraper_utils as ut

ENTITIES = [
    "ISPN",
    "IEB",
    "ASSOCIACAO-CAATINGA",
    "WWF-BRASIL",
    "CI-BRASIL",
    "IPE",
    "FBDS",
    "ICMBIO-MMA"
]

session = ut.get_session()

def test_entity(name, url):
    print(f"\n=== Testando {name} ({url}) ===")
    try:
        res = session.get(url, timeout=15)
        print(f"Status: {res.status_code}")
        disc = ut.discover_wp_and_sitemap(url, session=session)
        print(f"Sitemaps encontrados: {len(disc.get('sitemap_urls', []))}")
        print(f"WP REST API endpoints: {list(disc.get('wp_api_endpoints', {}).keys())}")
        soup = BeautifulSoup(res.text, 'lxml')
        links = ut.extract_links_from_html(res.text, url)
        print(f"Total links extraídos da home: {len(links)}")
        return disc
    except Exception as e:
        print(f"Erro ao testar {name}: {e}")
        return {}

urls = {
    "ISPN": "https://ispn.org.br/",
    "IEB": "https://iieb.org.br/",
    "ASSOCIACAO-CAATINGA": "https://www.acaatinga.org.br/",
    "WWF-BRASIL": "https://www.wwf.org.br/",
    "CI-BRASIL": "https://www.conservation.org/brasil",
    "IPE": "https://www.ipe.org.br/",
    "FBDS": "https://www.fbds.org.br/",
    "ICMBIO-MMA": "https://www.gov.br/icmbio/pt-br"
}

for name, u in urls.items():
    test_entity(name, u)
