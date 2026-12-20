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

Files over ~1MB are split into parts (<CC>.json + <CC>_part2.json…,
<CC>_overlay.json + <CC>_overlay_part2.json…) because upload tooling
rejects single files around 1.2MB (EG.json at 4.6MB once fell out of an
upload chunk silently). The base file carries the "parts" manifest;
locations_core.load_seed_file_nodes / load_overlay merge parts back.
--check verifies every part byte-for-byte, refuses stale parts, and
enforces the per-file cap on seed AND overlay files.
--split-overlays rewrites oversized overlays into parts (authoring-time
only; overlays are inputs, regeneration never rewrites them silently).
"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(__file__))

from locations_core import (LOCATIONS_FILE_MAX_BYTES, SUPPORTED_COUNTRIES,
                            convert_legacy_records, load_overlay,
                            merge_seed_countries, render_overlay_parts,
                            render_seed_parts, write_parts)
from master_egypt_parser import parse_master_file
from master_gulf_parser import parse_gulf_file
from seed_data import COUNTRIES

_HERE = os.path.dirname(__file__)
_OUT_DIR = os.path.join(_HERE, "locations_data")


def apply_overlay(nodes: list, cc: str) -> list:
    """Apply locations_data/<CC>_overlay.json (2B completion) if present."""
    overlay = load_overlay(cc, _OUT_DIR)
    if overlay is None:
        return nodes
    by_id = {n["_id"]: n for n in nodes}
    for node in overlay.get("add", []):
        # load_overlay only proves an _id key exists; a non-string id
        # (list/number in the hand-authored JSON) must fail here with a
        # clear ValueError, not TypeError on the by_id lookup or a
        # numeric id silently entering the slug-ID node set.
        if not isinstance(node.get("_id"), str) or not node["_id"]:
            raise ValueError(f"{cc} overlay add entry without string _id")
        if node["_id"] in by_id:
            raise ValueError(f"{cc} overlay adds duplicate id {node['_id']}")
        nodes.append(node)
        by_id[node["_id"]] = node
    for node_id, fields in overlay.get("update", {}).items():
        if node_id not in by_id:
            raise ValueError(f"{cc} overlay updates unknown id {node_id}")
        if not isinstance(fields, dict):
            raise ValueError(
                f"{cc} overlay update for {node_id} is not an object")
        if "_id" in fields and fields["_id"] != node_id:
            raise ValueError(
                f"{cc} overlay update for {node_id} changes its _id")
        by_id[node_id].update(fields)
    for node_id in overlay.get("deactivate", []):
        if not isinstance(node_id, str):
            raise ValueError(f"{cc} overlay deactivate entry is not a "
                             f"string id: {node_id!r}")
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
    """{cc: {filename: text}} — split into parts under the file cap."""
    # alias_keys/path_ids/depth are derived on load; keep files lean.
    lean = {
        cc: [{k: v for k, v in node.items()
              if k not in ("alias_keys", "path_ids", "depth")}
             for node in by_country[cc]]
        for cc in SUPPORTED_COUNTRIES
    }
    return {cc: render_seed_parts(cc, lean[cc])
            for cc in SUPPORTED_COUNTRIES}


def _overlay_problems(cc: str) -> list:
    """Overlay files must merge cleanly and each stay under the cap."""
    problems = []
    try:
        overlay = load_overlay(cc, _OUT_DIR)
        if overlay is not None:
            # Byte-check: committed overlay parts must be the canonical
            # render of their merged content, so unknown keys / drift
            # cannot hide until the next rewrite silently drops them.
            for name, text in render_overlay_parts(cc, overlay).items():
                path = os.path.join(_OUT_DIR, name)
                current = open(path, encoding="utf-8").read() \
                    if os.path.exists(path) else ""
                if current != text:
                    problems.append(f"{name} not canonical "
                                    f"(run --split-overlays)")
    except (ValueError, OSError) as exc:
        problems.append(f"{cc} overlay: {exc}")
    for entry in sorted(os.listdir(_OUT_DIR)):
        if entry.startswith(f"{cc}_overlay") and entry.endswith(".json"):
            size = os.path.getsize(os.path.join(_OUT_DIR, entry))
            if size > LOCATIONS_FILE_MAX_BYTES:
                problems.append(f"{entry} is {size} bytes > cap "
                                f"{LOCATIONS_FILE_MAX_BYTES} "
                                f"(run --split-overlays)")
    return problems


def split_overlays(only=None) -> int:
    for cc in SUPPORTED_COUNTRIES:
        if only and cc != only:
            continue
        overlay = load_overlay(cc, _OUT_DIR)
        if overlay is None:
            continue
        rendered = render_overlay_parts(cc, overlay)
        write_parts(_OUT_DIR, cc, "overlay", rendered)
        print(cc, "overlay parts:", ", ".join(sorted(rendered)))
    return 0


def main() -> int:
    check = "--check" in sys.argv
    only = None
    if "--country" in sys.argv:
        only = sys.argv[sys.argv.index("--country") + 1].upper()
        if only not in SUPPORTED_COUNTRIES:
            print(f"unsupported country {only!r} "
                  f"(supported: {', '.join(SUPPORTED_COUNTRIES)})")
            return 2
    if check and "--split-overlays" in sys.argv:
        print("--check and --split-overlays are mutually exclusive")
        return 2
    if "--split-overlays" in sys.argv:
        return split_overlays(only)
    by_country = build_nodes()
    rendered = render(by_country)
    os.makedirs(_OUT_DIR, exist_ok=True)
    drift = []
    for cc, parts in rendered.items():
        if only and cc != only:
            continue
        if check:
            for name, text in parts.items():
                path = os.path.join(_OUT_DIR, name)
                current = open(path, encoding="utf-8").read() \
                    if os.path.exists(path) else ""
                if current != text:
                    drift.append(name)
                if len(text.encode("utf-8")) > LOCATIONS_FILE_MAX_BYTES:
                    drift.append(f"{name} over file cap")
            for entry in sorted(os.listdir(_OUT_DIR)):
                if entry.startswith(f"{cc}_part") and entry.endswith(".json") \
                        and entry not in parts:
                    drift.append(f"{entry} stale part")
            drift.extend(_overlay_problems(cc))
        else:
            write_parts(_OUT_DIR, cc, "seed", parts)
        counts = {}
        for node in by_country[cc]:
            counts[node["level"]] = counts.get(node["level"], 0) + 1
        print(cc, len(by_country[cc]), counts,
              f"({len(parts)} file{'s' if len(parts) != 1 else ''})")
    if drift:
        print("DRIFT in:", ", ".join(drift))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
