import sys
sys.path.insert(0, '/home/eu/Área de trabalho/pjneles')
import os
from _scraper_utils import (
    get_session, discover_wp_and_sitemap, detect_year, 
    download_file, save_edital_sheet, save_entity_manifest
)

ENTITIES = {
    "FGD": "/home/eu/Área de trabalho/pjneles/FGD",
    "FCPC": "/home/eu/Área de trabalho/pjneles/FCPC",
    "FAIFCE": "/home/eu/Área de trabalho/pjneles/FAIFCE",
    "ASTEF": "/home/eu/Área de trabalho/pjneles/ASTEF",
    "FADEX": "/home/eu/Área de trabalho/pjneles/FADEX",
    "FSADU": "/home/eu/Área de trabalho/pjneles/FSADU",
}

for name, base_dir in ENTITIES.items():
    for year in ["2024", "2025", "2026"]:
        os.makedirs(os.path.join(base_dir, year), exist_ok=True)

print("Directories ensured via _scraper_utils environment.")
