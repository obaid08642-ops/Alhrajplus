"""build_locations_data.py — regenerate backend/locations_data/<CC>.json.

Conversion (Phase 2 slice 2A): existing master files (Egypt + Gulf) are
converted faithfully to canonical slug-ID nodes, then seed_data.COUNTRIES
cities/districts are merged in so no previously postable name regresses.
Data completion is slice 2B — edit the JSON (or this pipeline's inputs)
there, not by hand-editing generated counts.

Usage: python build_locations_data.py [--check] [--country CC]
  --check       verify committed JSON matches a fresh conversion (CI guard).
  --country CC  regenerate/check only one country file.

Slice 2B data completion is authored as per-country overlays
(locations_data/<CC>_overlay.json: {"add": [nodes], "update": {id: fields},
"deactivate": [ids]}) applied after conversion+merge, so completion work
survives regeneration instead of being hand-edited into generated JSON.
"""
from __future__ import annotations

import json
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))

from locations_core import (SUPPORTED_COUNTRIES, convert_legacy_records,
                            merge_seed_countries)
from master_egypt_parser import parse_master_file
from master_gulf_parser import parse_gulf_file
from seed_data import COUNTRIES

_HERE = os.path.dirname(__file__)
_OUT_DIR = os.path.join(_HERE, "locations_data")


def apply_overlay(nodes: list, cc: str) -> list:
    """Apply locations_data/<CC>_overlay.json (2B completion) if present."""
    path = os.path.join(_OUT_DIR, f"{cc}_overlay.json")
    if not os.path.exists(path):
        return nodes
    overlay = json.load(open(path, encoding="utf-8"))
    by_id = {n["_id"]: n for n in nodes}
    for node in overlay.get("add", []):
        if node["_id"] in by_id:
            raise ValueError(f"{cc} overlay adds duplicate id {node['_id']}")
        nodes.append(node)
        by_id[node["_id"]] = node
    for node_id, fields in overlay.get("update", {}).items():
        if node_id not in by_id:
            raise ValueError(f"{cc} overlay updates unknown id {node_id}")
        by_id[node_id].update(fields)
    for node_id in overlay.get("deactivate", []):
        if node_id not in by_id:
            raise ValueError(f"{cc} overlay deactivates unknown id {node_id}")
        by_id[node_id]["active"] = False
    return nodes


def build_nodes() -> dict:
    eg_records, _ = parse_master_file(os.path.join(_HERE, "data", "egypt_master.json"))
    gulf_records, _ = parse_gulf_file(os.path.join(_HERE, "data", "gulf_master.txt"))
    nodes = convert_legacy_records(eg_records + gulf_records)
    nodes = merge_seed_countries(nodes, COUNTRIES)
    by_country = {cc: [] for cc in SUPPORTED_COUNTRIES}
    for node in nodes:
        by_country[node["country"]].append(node)
    for cc in by_country:
        by_country[cc] = apply_overlay(by_country[cc], cc)
        by_country[cc].sort(key=lambda n: (n.get("sort") or 0, n["_id"]))
    return by_country


def render(by_country: dict) -> dict:
    # alias_keys/path_ids/depth are derived on load; keep files lean.
    lean = {
        cc: [{k: v for k, v in node.items()
              if k not in ("alias_keys", "path_ids", "depth")}
             for node in by_country[cc]]
        for cc in SUPPORTED_COUNTRIES
    }
    return {
        cc: json.dumps(
            {"country": cc, "schema": 1, "nodes": lean[cc]},
            ensure_ascii=False, indent=1, sort_keys=True) + "\n"
        for cc in SUPPORTED_COUNTRIES
    }


def main() -> int:
    check = "--check" in sys.argv
    only = None
    if "--country" in sys.argv:
        only = sys.argv[sys.argv.index("--country") + 1].upper()
    by_country = build_nodes()
    rendered = render(by_country)
    os.makedirs(_OUT_DIR, exist_ok=True)
    drift = []
    for cc, text in rendered.items():
        if only and cc != only:
            continue
        path = os.path.join(_OUT_DIR, f"{cc}.json")
        if check:
            current = open(path, encoding="utf-8").read() if os.path.exists(path) else ""
            if current != text:
                drift.append(cc)
        else:
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(text)
        counts = {}
        for node in by_country[cc]:
            counts[node["level"]] = counts.get(node["level"], 0) + 1
        print(cc, len(by_country[cc]), counts)
    if drift:
        print("DRIFT in:", ", ".join(drift))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
