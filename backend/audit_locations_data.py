#!/usr/bin/env python3
"""Dependency-free audit of locations_data seed files (7 countries).

Checks structural invariants only — never invents data:
unique ids, no orphans, country match, names present, coordinates
inside the country bounding box, no active duplicate sibling names.
Prints per-country denominators; exits 1 on any violation.
"""
import collections
import json
import os
import sys

DATA = os.path.join(os.path.dirname(os.path.abspath(__file__)), "locations_data")
BBOX = {  # generous country envelopes (lat_min, lat_max, lng_min, lng_max)
    "SA": (16.0, 32.2, 34.5, 55.7), "AE": (22.5, 26.5, 51.0, 56.5),
    "KW": (28.5, 30.1, 46.5, 48.5), "QA": (24.4, 26.3, 50.7, 51.7),
    "BH": (25.5, 26.4, 50.3, 50.9), "OM": (16.5, 26.5, 52.0, 60.0),
    "EG": (22.0, 31.7, 24.7, 36.9),
}


def load(cc):
    with open(os.path.join(DATA, f"{cc}.json"), encoding="utf-8") as fh:
        base = json.load(fh)
    nodes = list(base.get("nodes", []))
    for part in base.get("parts", [])[1:]:
        with open(os.path.join(DATA, part), encoding="utf-8") as fh:
            nodes += json.load(fh).get("nodes", [])
    return nodes


def main():
    failures = 0
    for cc, (la1, la2, lo1, lo2) in BBOX.items():
        nodes = load(cc)
        ids = [n["id"] for n in nodes]
        idset = set(ids)
        kinds = collections.Counter(n.get("kind") for n in nodes)
        problems = []
        if len(ids) != len(idset):
            problems.append(f"duplicate ids {len(ids) - len(idset)}")
        orphans = [n["id"] for n in nodes
                   if n.get("parent_id") and n["parent_id"] not in idset]
        if orphans:
            problems.append(f"orphans {orphans[:5]}")
        wrong = [n["id"] for n in nodes if n.get("country") != cc]
        if wrong:
            problems.append(f"wrong country {wrong[:5]}")
        noname = [n["id"] for n in nodes
                  if not n.get("name_ar") or not n.get("name_en")]
        if noname:
            problems.append(f"missing name {noname[:5]}")
        out = [n["id"] for n in nodes if n.get("lat") is not None
               and not (la1 <= n["lat"] <= la2 and lo1 <= n["lng"] <= lo2)]
        if out:
            problems.append(f"coords outside bbox {out[:5]}")
        sib = collections.Counter(
            (n.get("parent_id"), (n.get("name_ar") or "").strip())
            for n in nodes if n.get("active", True))
        dup_active = sum(c - 1 for c in sib.values() if c > 1)
        if dup_active:
            problems.append(f"active duplicate sibling names {dup_active}")
        if cc == "SA":
            # Owner decision 2026-12-31 (docs/SA-FIVE-REGIONS-DECISION-AR.md):
            # five macro regions only, never the 13 official regions.
            five = {"sa-central", "sa-western", "sa-eastern",
                    "sa-southern", "sa-northern"}
            by_id = {n["id"]: n for n in nodes}
            adm1 = {n["id"] for n in nodes
                    if n.get("level") == "adm1" and n.get("active", True)}
            if adm1 != five:
                problems.append(f"SA adm1 != five macro regions {sorted(adm1)}")
            stray = [n["id"] for n in nodes if n.get("active", True) and (
                (n.get("level") == "adm2" and n.get("parent_id") not in five)
                or (n.get("level") == "adm3"
                    and by_id.get(n.get("parent_id"), {}).get("level") != "adm2"))]
            if stray:
                problems.append(f"SA city/district outside five {stray[:5]}")
        nocoord = sum(1 for n in nodes
                      if n.get("lat") is None or n.get("lng") is None)
        print(f"{cc}: {len(nodes)} nodes {dict(kinds)} "
              f"no-coords {nocoord}/{len(nodes)} "
              f"{'OK' if not problems else 'FAIL ' + '; '.join(problems)}")
        failures += bool(problems)
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
