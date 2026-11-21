import sys
import os
import json

sys.path.insert(0, '/home/eu/Área de trabalho/pjneles')
import _scraper_utils as ut

urls = {
    "ISPN": "https://ispn.org.br/",
    "IEB": "https://iieb.org.br/",
    "ASSOCIACAO-CAATINGA": "https://www.acaatinga.org.br/",
    "WWF-BRASIL": "https://www.wwf.org.br/",
    "CI-BRASIL": "https://brasil.conservation.org/",
    "IPE": "https://www.ipe.org.br/",
    "FBDS": "https://www.fbds.org.br/",
    "ICMBIO-MMA": "https://www.gov.br/icmbio/pt-br"
}

session = ut.get_session()

results = {}
for name, url in urls.items():
    print(f"\n--- Coletando sitemaps/WP para {name} ({url}) ---")
    try:
        disc = ut.discover_wp_and_sitemap(url, session=session)
        sitemaps = disc.get("sitemap_urls", [])
        wp_eps = disc.get("wp_api_endpoints", {})
        print(f"[{name}] Sitemaps: {len(sitemaps)}, WP Endpoints: {list(wp_eps.keys())}")
        results[name] = {
            "sitemaps": sitemaps,
            "wp_endpoints": list(wp_eps.keys())
        }
    except Exception as e:
        print(f"[{name}] Erro: {e}")
        results[name] = {"error": str(e)}

out_path = "/home/eu/.gemini/antigravity/brain/d6978829-754a-4903-8374-c1afdee0f327/scratch/discovery_summary.json"
with open(out_path, "w", encoding="utf-8") as f:
    json.dump(results, f, indent=2, ensure_ascii=False)
print(f"\nResumo salvo em {out_path}")
