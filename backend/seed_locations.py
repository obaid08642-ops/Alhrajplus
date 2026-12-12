"""seed_locations.py — Phase 2 slice 2A location seed importer.

Usage (manual, from inside backend/):
    python seed_locations.py                # import all seed countries
    python seed_locations.py EG             # one country
    python seed_locations.py EG data/EG.txt # GeoNames dump -> canonical nodes

Idempotent upsert by slug id; admin-edited nodes preserved; nothing wiped.
Seed files live in locations_data/<CC>.json (+ <CC>_partN.json parts
for large countries, merged by locations_core; regenerate with
build_locations_data.py).
"""
import asyncio
import os
import sys

from dotenv import load_dotenv
from motor.motor_asyncio import AsyncIOMotorClient

load_dotenv(os.path.join(os.path.dirname(__file__), ".env"))


async def main(country: str = "", path: str = ""):
    mongo = AsyncIOMotorClient(os.environ["MONGO_URL"])
    db = mongo[os.environ.get("DB_NAME", "haraj_plus")]
    from locations_core import convert_legacy_records, import_nodes, import_seed
    if path:
        from locations import link_parents, parse_geonames_file
        cc = country.upper()
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            records = parse_geonames_file(fh.read(), cc)
        link_parents(records)
        nodes = convert_legacy_records(records)
        print(f"[seed] {cc}: {len(nodes)} canonical nodes from GeoNames")
        print(await import_nodes(db, nodes))
    else:
        print(await import_seed(db, country.upper() or None))
    mongo.close()


if __name__ == "__main__":
    asyncio.run(main(*(sys.argv[1:3] + ["", ""])[:2]))
