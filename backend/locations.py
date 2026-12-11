"""
locations.py — Production-grade Geonames-backed location service.

• Parses Geonames `XX.txt` country dumps into a unified `locations` MongoDB
  collection with multi-language names extracted from the `alternatenames`
  column.
• Builds a clean parent→child hierarchy:
    - Gulf (3 levels): country → city → district
    - Egypt  (4 levels): country → governorate → city/markaz → district/village
• Cascading API: `/api/locations/children?parent_id=...`
• IP-based country detection with multi-provider fallback chain.

Schema (collection `locations`):
{
  "_id": "<geoname_id>",          # we explicitly set _id = geonameid (int)
  "country": "EG",
  "level": "country|adm1|adm2|adm3|city|district",
  "parent_id": <int|None>,        # geonameid of parent or None
  "names": {                      # localised display strings
      "ar": "...", "en": "...", "fr": "...",
      "ur": "...", "hi": "...", "bn": "...", "pa": "..."
  },
  "name": "<canonical-English-name>",
  "lat": float, "lng": float,
  "feature_class": "A|P", "feature_code": "ADM1|ADM2|ADM3|PPL|PPLA|...",
  "population": int,
  "admin1": "...", "admin2": "...", "admin3": "...", "admin4": "...",
}
"""
from __future__ import annotations
import os
import re
import asyncio
from typing import Optional, List, Dict, Tuple
import httpx
from fastapi import APIRouter, HTTPException, Query, Request, Response, UploadFile, File, Header, Depends
from pydantic import BaseModel, Field

# Languages we localise to.
SUPPORTED_LANGS = ["ar", "en", "fr", "ur", "hi", "bn", "pa"]

# Country-specific hierarchy rules.
# • For each country we declare which Geonames feature_codes belong to each
#   of our logical "levels". This lets the front end render a clean
#   cascading dropdown regardless of how Geonames classifies a row.
# • Egypt has 4 levels (governorate / city / district).
# • Gulf has 3 levels (city / district).
COUNTRY_LEVELS: Dict[str, List[Tuple[str, List[str]]]] = {
    # (level_key, accepted_feature_codes)
    # ------- EGYPT (4 logical levels) -------
    # Egypt's admin hierarchy in Geonames is FLAT — many PPLX (neighborhood)
    # rows link straight to the governorate without an intermediate city.
    # We therefore *also* apply a population-based promotion rule in
    # `parse_geonames_file()` so that:
    #   • large PPL (> 50 000)  → promoted to adm2 (city) — e.g. 6th of October
    #   • large PPLX (> 100 000) → promoted to adm2 (city) — e.g. Madinat Nasr
    #   • medium PPL (5 000 - 50 000) → promoted to adm3 (district)
    #   • PPLX of any size → adm3 (neighborhood) — e.g. Mohandessin, Doqqi
    "EG": [
        ("adm1", ["ADM1"]),                          # Governorate (محافظة)
        ("adm2", ["ADM2", "PPLA", "PPLA2"]),         # Markaz / major city (مركز / مدينة)
        ("adm3", ["ADM3", "PPLA3", "PPLA4", "PPLX"]),# District / neighborhood (قسم / حي)
        ("city", ["PPL", "PPLF", "PPLQ", "PPLL"]),   # Village / locality (قرية)
    ],
    # ------- Gulf countries (3 logical levels) -------
    "SA": [
        ("adm1", ["ADM1"]),
        ("adm2", ["ADM2", "PPLA", "PPLA2"]),
        ("city", ["PPL", "PPLA3", "PPLA4", "PPLX"]),
    ],
    "AE": [("adm1", ["ADM1"]), ("adm2", ["ADM2", "PPLA", "PPLA2"]), ("city", ["PPL", "PPLA3", "PPLA4", "PPLX"])],
    "KW": [("adm1", ["ADM1"]), ("adm2", ["ADM2", "PPLA", "PPLA2"]), ("city", ["PPL", "PPLA3", "PPLA4", "PPLX"])],
    "QA": [("adm1", ["ADM1"]), ("adm2", ["ADM2", "PPLA", "PPLA2"]), ("city", ["PPL", "PPLA3", "PPLA4", "PPLX"])],
    "BH": [("adm1", ["ADM1"]), ("adm2", ["ADM2", "PPLA", "PPLA2"]), ("city", ["PPL", "PPLA3", "PPLA4", "PPLX"])],
    "OM": [("adm1", ["ADM1"]), ("adm2", ["ADM2", "PPLA", "PPLA2"]), ("city", ["PPL", "PPLA3", "PPLA4", "PPLX"])],
}

# ============================================================
# Script / language detection regexes.
# Strategy: Geonames' `alternatenames` column is comma-separated and
# untagged. We pick the BEST candidate per language using script ranges +
# language-specific letters that DO NOT appear in the other 6 languages.
# ============================================================
# Generic Arabic-script block (covers Arabic + Persian + Urdu glyphs).
_ARABIC_BLOCK = re.compile(r"[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]")
# Persian-only letters (پ چ ژ گ + Persian yeh ی U+06CC).
_PERSIAN_ONLY = re.compile(r"[\u067E\u0686\u0698\u06AF\u06CC]")
# Urdu-specific letters (ہ U+06C1, ے U+06D2, ٹ U+0679, ڈ U+0688, ڑ U+0691, ں U+06BA, ھ U+06BE).
_URDU_ONLY = re.compile(r"[\u06C1\u06D2\u0679\u0688\u0691\u06BA\u06BE]")
# Berber / Maghrebi / Tachelhit / Pashto letters that NEVER appear in standard
# Arabic. Keeps "لمحافظة د لڭيزة" (Berber) out of the `ar` field.
_BERBER_ONLY = re.compile(r"[\u06AD\u0763\u06A8\u06D5\u0768\u06BE]")  # ڭ ݣ ڨ ە ݨ ھ
# Devanagari (Hindi).
_DEVANAGARI = re.compile(r"[\u0900-\u097F]")
# Bengali.
_BENGALI = re.compile(r"[\u0980-\u09FF]")
# Gurmukhi (Punjabi).
_GURMUKHI = re.compile(r"[\u0A00-\u0A7F]")
# Persian "ostan" (province) — appears in Iranian / Pashto / Dari alternates we DO NOT want as Arabic.
_NOT_ARABIC_TOKENS = re.compile(r"استان|اوستان|صوبہ|صوبه")
# Latin range (rough) — for picking English / French.
_LATIN_RE = re.compile(r"^[\x00-\x7F\u00C0-\u017F\s\-\.,'’()]+$")
# French article / admin-word hints — REQUIRED for a candidate to be tagged French.
# (Bare diacritics like ï/ä also appear in transliterations of Arabic/Greek, so
# we demand an actual French word/article to avoid false positives.)
_FR_HINT_RE = re.compile(r"\b(Le|La|Les|Du|De|Des|Gouvernorat|Mohafazah)\b|Caire|Égypte", re.IGNORECASE)
# Common transliteration "noise" we want to deprioritise for English.
_DIACRITIC_RE = re.compile(r"[āīūēōḩẓşṣḑḏţṭḍāīūĀĪŪ]")


def _is_arabic(s: str) -> bool:
    """True iff the string is *Arabic-script* AND not Persian/Urdu/Berber-specific."""
    if not s or not _ARABIC_BLOCK.search(s):
        return False
    if _PERSIAN_ONLY.search(s):
        return False
    if _URDU_ONLY.search(s):
        return False
    if _BERBER_ONLY.search(s):
        return False
    if _NOT_ARABIC_TOKENS.search(s):
        return False
    return True


def _is_urdu(s: str) -> bool:
    return bool(s and _URDU_ONLY.search(s))


def _is_persian(s: str) -> bool:
    return bool(s and _PERSIAN_ONLY.search(s) and not _URDU_ONLY.search(s))


def _is_latin(s: str) -> bool:
    return bool(_LATIN_RE.match(s or "")) if s else False


def parse_alternatenames(blob: str, base_name: str, base_ascii: str) -> Dict[str, str]:
    """Parse Geonames `alternatenames` blob → per-language dict using
    script + language-letter heuristics. Always returns ALL 7 languages
    with English fallback for missing ones."""
    parts: List[str] = []
    if blob:
        parts = [p.strip() for p in blob.split(",") if p.strip()]

    out: Dict[str, str] = {}

    # --------- Arabic (ar) ----------
    arabic_cands = [p for p in parts if _is_arabic(p)]
    if _is_arabic(base_name):
        arabic_cands.insert(0, base_name)
    # Prefer entries STARTING with an official admin prefix (محافظة / مدينة /
    # مركز / قرية / قسم / حي).  This excludes Berber/dialect forms like
    # "لمحافظة د لڭيزة" which only CONTAIN محافظة as a sub-string.
    starts_with_admin = [c for c in arabic_cands if c.startswith(("محافظة ", "مدينة ", "مركز ", "قرية ", "قسم ", "حي "))]
    if starts_with_admin:
        # Among those, prefer the shortest (avoids unnecessary suffixes).
        out["ar"] = min(starts_with_admin, key=len)
    else:
        # Fallback: any candidate that CONTAINS the admin word.
        contains_admin = [c for c in arabic_cands if any(k in c for k in ("محافظة", "مدينة", "مركز", "قرية", "قسم", "حي "))]
        if contains_admin:
            out["ar"] = min(contains_admin, key=len)
        elif arabic_cands:
            out["ar"] = min(arabic_cands, key=len)

    # --------- Urdu (ur) ----------
    urdu_cands = [p for p in parts if _is_urdu(p)]
    if urdu_cands:
        out["ur"] = urdu_cands[0]

    # --------- Hindi (hi) ----------
    hi_cands = [p for p in parts if _DEVANAGARI.search(p)]
    if hi_cands:
        out["hi"] = hi_cands[0]

    # --------- Bengali (bn) ----------
    bn_cands = [p for p in parts if _BENGALI.search(p)]
    if bn_cands:
        out["bn"] = bn_cands[0]

    # --------- Punjabi (pa) ----------
    pa_cands = [p for p in parts if _GURMUKHI.search(p)]
    if pa_cands:
        out["pa"] = pa_cands[0]

    # --------- English (en) ----------
    # Prefer the asciiname (cleanest), then a Latin alt with NO diacritics, then base_name.
    en_pick = None
    if base_ascii and _is_latin(base_ascii) and not _DIACRITIC_RE.search(base_ascii):
        en_pick = base_ascii
    if not en_pick:
        for p in parts:
            if _is_latin(p) and not _DIACRITIC_RE.search(p) and 2 <= len(p) <= 60 and not _FR_HINT_RE.search(p):
                en_pick = p
                break
    if not en_pick:
        en_pick = base_ascii or base_name or ""
    out["en"] = en_pick

    # --------- French (fr) ----------
    # Pick the Latin candidate with French article / diacritics that ISN'T the English pick.
    fr_cands = [p for p in parts if _is_latin(p) and _FR_HINT_RE.search(p) and p != en_pick]
    if fr_cands:
        # Prefer entries explicitly starting with "Gouvernorat" / "Le " / "La ".
        prioritised = [c for c in fr_cands if c.lower().startswith(("le ", "la ", "les ", "gouvernorat"))]
        out["fr"] = (prioritised or fr_cands)[0]

    # --------- English fallback for any missing language ----------
    for lang in SUPPORTED_LANGS:
        if not out.get(lang):
            out[lang] = out["en"]
    return out


def _classify_level(country: str, feature_code: str, pop: int = 0) -> Optional[str]:
    """Map a Geonames feature_code → our logical level key for the given
    country. Returns None for rows we don't want to import.

    **Population-based promotion (Egypt-aware):**
    GeoNames classifies major commercial cities (6th of October, New Cairo)
    as plain `PPL` and neighbourhoods (Mohandessin, Doqqi) as `PPLX`. Without
    population promotion, every PPL ends up in the "village" bucket and the
    City/District levels become noise. We therefore promote by population:

        PPL  > 50 000 → adm2 (major city)
        PPLX > 100 000 → adm2 (major district capital, e.g. Madinat Nasr)
        PPL  >  5 000 → adm3 (urban district / large neighborhood)
        PPLX  > 1 000 → adm3 (regular neighborhood)
        everything else stays at the level dictated by its feature code.
    """
    rules = COUNTRY_LEVELS.get(country) or COUNTRY_LEVELS["SA"]
    base = None
    for level_key, codes in rules:
        if feature_code in codes:
            base = level_key
            break
    if base is None:
        return None
    # Population-based promotion — Egypt-only for now (Gulf rules already
    # treat city/district correctly via PPLA/PPLA2/PPLA3 codes).
    if country == "EG":
        if feature_code == "PPL" and pop >= 50_000:
            return "adm2"
        if feature_code == "PPLX" and pop >= 100_000:
            return "adm2"
        if feature_code == "PPL" and pop >= 5_000:
            return "adm3"
    return base


def parse_geonames_file(text: str, country_code: str) -> List[Dict]:
    """Parse a Geonames `XX.txt` blob into our schema records."""
    records: List[Dict] = []
    for line in text.splitlines():
        cols = line.split("\t")
        if len(cols) < 19:
            continue
        try:
            geonameid = int(cols[0])
        except ValueError:
            continue
        name = cols[1]
        asciiname = cols[2]
        alt = cols[3]
        try:
            lat = float(cols[4])
        except ValueError:
            lat = 0.0
        try:
            lng = float(cols[5])
        except ValueError:
            lng = 0.0
        fclass = cols[6]
        fcode = cols[7]
        cc = cols[8]
        admin1 = cols[10]
        admin2 = cols[11]
        admin3 = cols[12]
        admin4 = cols[13]
        try:
            pop = int(cols[14]) if cols[14] else 0
        except ValueError:
            pop = 0
        if cc != country_code:
            continue
        if fclass not in ("A", "P"):
            continue
        level = _classify_level(cc, fcode, pop)
        if not level:
            continue
        names = parse_alternatenames(alt, name, asciiname)
        # If `name` itself is Arabic-script and we didn't get a better Arabic
        # candidate, use it as authoritative.
        if _is_arabic(name) and not _is_arabic(names.get("ar", "")):
            names["ar"] = name
        records.append({
            "_id": geonameid,
            "country": cc,
            "level": level,
            "parent_id": None,  # resolved in a 2nd pass.
            "names": names,
            "name": asciiname or name,
            "lat": lat, "lng": lng,
            "feature_class": fclass, "feature_code": fcode,
            "population": pop,
            "admin1": admin1, "admin2": admin2, "admin3": admin3, "admin4": admin4,
        })
    return records


def _haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Great-circle distance between two lat/lng pairs (km). Used as a
    fallback parent-linker when Geonames' admin codes are blank."""
    from math import radians, sin, cos, asin, sqrt
    if 0.0 in (lat1, lat2) and 0.0 in (lng1, lng2):
        return 1e9
    p1, p2 = radians(lat1), radians(lat2)
    dp = radians(lat2 - lat1)
    dl = radians(lng2 - lng1)
    a = sin(dp / 2) ** 2 + cos(p1) * cos(p2) * sin(dl / 2) ** 2
    return 6371.0 * 2 * asin(sqrt(a))


def link_parents(records: List[Dict]) -> List[Dict]:
    """2nd-pass: connect each record to its immediate logical parent.

    Strategy:
      1. **Admin-code anchors** — exact match via Geonames `admin1/2/3` codes.
      2. **Geographic fallback** — when admin codes are blank (extremely common
         for `PPLX` neighbourhoods and small `PPL`s in Egypt) we link the row
         to the nearest record at the level above within the same governorate.

    Distance caps avoid wild cross-governorate links:
      • adm3  → nearest adm2  in same gov, within 80 km   else governorate.
      • city  → nearest adm3  in same gov, within 15 km;
                else nearest adm2 within 60 km;
                else the governorate root.
    """
    # ---------- Build admin-code lookup tables ----------
    by_a1: Dict[Tuple[str, str], int] = {}                     # (country, a1) -> adm1 id
    by_a1_a2: Dict[Tuple[str, str, str], int] = {}             # (country, a1, a2) -> adm2 id
    by_a1_a2_a3: Dict[Tuple[str, str, str, str], int] = {}     # adm3 id
    for r in records:
        cc = r["country"]
        a1, a2, a3 = r["admin1"], r["admin2"], r["admin3"]
        if r["level"] == "adm1":
            by_a1[(cc, a1)] = r["_id"]
        elif r["level"] == "adm2" and a2:
            by_a1_a2[(cc, a1, a2)] = r["_id"]
        elif r["level"] == "adm3" and a2 and a3:
            by_a1_a2_a3[(cc, a1, a2, a3)] = r["_id"]

    # ---------- Build per-governorate geographic indexes ----------
    # Each list: [(id, lat, lng), …] sorted lazily; we'll scan linearly per
    # row — for Egypt this is 11.6k × ~5 cities ≈ 60k haversines, sub-second.
    adm2_by_gov: Dict[Tuple[str, str], List[Tuple[int, float, float]]] = {}
    adm3_by_gov: Dict[Tuple[str, str], List[Tuple[int, float, float]]] = {}
    for r in records:
        if not (r["lat"] or r["lng"]):
            continue  # skip rows with no coordinates
        key = (r["country"], r["admin1"])
        if r["level"] == "adm2":
            adm2_by_gov.setdefault(key, []).append((r["_id"], r["lat"], r["lng"]))
        elif r["level"] == "adm3":
            adm3_by_gov.setdefault(key, []).append((r["_id"], r["lat"], r["lng"]))

    def _nearest(target_lat: float, target_lng: float, candidates: List[Tuple[int, float, float]], max_km: float) -> Optional[int]:
        if not candidates or not (target_lat or target_lng):
            return None
        best = min(candidates, key=lambda c: _haversine_km(target_lat, target_lng, c[1], c[2]))
        d = _haversine_km(target_lat, target_lng, best[1], best[2])
        return best[0] if d <= max_km else None

    # ---------- Pass: assign parent_id with smart fallback ----------
    for r in records:
        cc, a1, a2, a3 = r["country"], r["admin1"], r["admin2"], r["admin3"]
        lvl = r["level"]
        parent_id = None
        gov_id = by_a1.get((cc, a1))  # always the safe-net fallback

        if lvl == "adm1":
            parent_id = None
        elif lvl == "adm2":
            # markaz / city under governorate.
            parent_id = gov_id
        elif lvl == "adm3":
            # 1) exact admin-code match
            if a2 and (cc, a1, a2) in by_a1_a2:
                parent_id = by_a1_a2[(cc, a1, a2)]
            else:
                # 2) geographic nearest adm2 in same governorate (≤ 80 km)
                parent_id = _nearest(r["lat"], r["lng"], adm2_by_gov.get((cc, a1), []), 80.0) or gov_id
        elif lvl == "city":
            # 1) exact match on admin3 chain
            if a2 and a3 and (cc, a1, a2, a3) in by_a1_a2_a3:
                parent_id = by_a1_a2_a3[(cc, a1, a2, a3)]
            elif a2 and (cc, a1, a2) in by_a1_a2:
                parent_id = by_a1_a2[(cc, a1, a2)]
            else:
                # 2) geographic: nearest adm3 within 15 km, then adm2 within 60 km, else governorate
                parent_id = _nearest(r["lat"], r["lng"], adm3_by_gov.get((cc, a1), []), 15.0)
                if parent_id is None:
                    parent_id = _nearest(r["lat"], r["lng"], adm2_by_gov.get((cc, a1), []), 60.0)
                if parent_id is None:
                    parent_id = gov_id

        # Never let a row be its own parent (defensive).
        if parent_id == r["_id"]:
            parent_id = gov_id
        r["parent_id"] = parent_id
    return records


# ============================================================
# API router
# ============================================================
# ----- In-memory TTL cache (lightning-fast cascading dropdowns) -----
# Keyed by (endpoint, lang, parent_id, country, level, q, limit, loc_id).
# Cleared automatically on `admin/import`.  No external Redis dependency.
import time as _time
_CACHE: Dict[Tuple, Tuple[float, object]] = {}
_CACHE_TTL = 300  # 5 minutes — locations are near-static.
_CACHE_MAX = 4096  # hard ceiling to keep memory bounded.

def _cache_get(key):
    item = _CACHE.get(key)
    if not item:
        return None
    ts, val = item
    if _time.time() - ts > _CACHE_TTL:
        _CACHE.pop(key, None)
        return None
    return val

def _cache_set(key, val):
    if len(_CACHE) >= _CACHE_MAX:
        # Drop the 25 % oldest entries (cheap LRU approximation).
        for k in sorted(_CACHE.keys(), key=lambda k: _CACHE[k][0])[: _CACHE_MAX // 4]:
            _CACHE.pop(k, None)
    _CACHE[key] = (_time.time(), val)

def _cache_clear():
    _CACHE.clear()



# ============================================================
# API router — Phase 2 slice 2A: canonical slug-ID nodes.
# Cascade children-by-parent with Arabic-normalized search-in-list,
# get/path by slug (legacy int ids still resolve), admin CRUD with
# audit log. Data lives in locations_core / locations_data/*.json.
# ============================================================
from locations_core import (
    SUPPORTED_COUNTRIES as _CORE_COUNTRIES,
    alias_keys_for as _alias_keys_for,
    convert_legacy_records as _convert_legacy_records,
    import_nodes as _import_nodes,
    import_seed as _import_seed,
    invalidate_index_cache as _invalidate_index_cache,
    load_index as _load_index,
    make_node_id as _make_node_id,
    short_name_ar as _short_name_ar,
)
from search_engine import normalize_arabic as _normalize_arabic


class LocationNodeIn(BaseModel):
    # Round 9 bounds: unbounded names/aliases/coords were storable.
    country: str = Field(min_length=2, max_length=2)
    level: str = Field(pattern="^(adm1|adm2|adm3|city)$")
    parent_id: Optional[str] = Field(default=None, max_length=120)
    name_ar: str = Field(min_length=1, max_length=120)
    name_en: Optional[str] = Field(default=None, max_length=120)
    aliases: List[str] = Field(default_factory=list, max_length=20)
    lat: Optional[float] = Field(default=None, ge=-90, le=90)
    lng: Optional[float] = Field(default=None, ge=-180, le=180)
    population: Optional[int] = Field(default=None, ge=0, le=100_000_000)
    sort: Optional[int] = Field(default=None, ge=0, le=10**9)


class LocationNodePatch(BaseModel):
    name_ar: Optional[str] = Field(default=None, min_length=1, max_length=120)
    name_en: Optional[str] = Field(default=None, max_length=120)
    aliases: Optional[List[str]] = Field(default=None, max_length=20)
    parent_id: Optional[str] = Field(default=None, max_length=120)
    lat: Optional[float] = Field(default=None, ge=-90, le=90)
    lng: Optional[float] = Field(default=None, ge=-180, le=180)
    population: Optional[int] = Field(default=None, ge=0, le=100_000_000)
    sort: Optional[int] = Field(default=None, ge=0, le=10**9)
    active: Optional[bool] = None


def _public_node(node: Dict, lang: str) -> Dict:
    names = node.get("names") or {}
    text = (names.get(lang) or (node.get("name_ar") if lang == "ar" else None)
            or node.get("name_en") or node.get("name_ar") or "")
    return {
        "id": node["_id"],
        "country": node["country"],
        "level": node["level"],
        "kind": node.get("kind"),
        "parent_id": node.get("parent_id"),
        "name": text,
        "name_ar": node.get("name_ar"),
        "name_en": node.get("name_en"),
        "name_short_ar": node.get("name_short_ar"),
        "aliases": node.get("aliases") or [],
        "lat": node.get("lat"), "lng": node.get("lng"),
        "population": node.get("population") or 0,
        "active": node.get("active", True),
        "needs_parent": bool(node.get("needs_parent")),
        "path_ids": node.get("path_ids") or [],
    }


def build_router(db, get_current_user_optional=None, require_admin=None,
                 admin_log=None) -> APIRouter:
    router = APIRouter(prefix="/api/locations", tags=["locations"])

    def _cacheable(response: Response, index=None) -> None:
        # Location structure changes only via seed import / admin edit.
        # max-age=60 with NO stale-while-revalidate: SWR stretched the
        # promised one-minute freshness to eleven minutes after an
        # admin rename/deactivation. Seed-fallback payloads (DB empty
        # or unreadable) are no-store so a transient outage cannot pin
        # seed data at the edge after recovery.
        if index is not None and getattr(index, "seed_fallback", False):
            response.headers["Cache-Control"] = "no-store"
        else:
            response.headers["Cache-Control"] = "public, max-age=60"

    async def _index_for(country: Optional[str]):
        cc = str(country or "").upper()
        if cc not in _CORE_COUNTRIES:
            cc = "SA"
        return cc, await _load_index(db, cc)

    def _admin_dep():
        if require_admin is None:
            async def _unavailable():
                raise HTTPException(503, "admin locations API not wired")
            return Depends(_unavailable)
        return Depends(require_admin)

    async def _audit(user, action, target_id, meta=None):
        if admin_log is not None:
            await admin_log((user or {}).get("id"), action, target_id, meta or {})

    @router.get("/countries")
    async def list_countries(response: Response, lang: str = "en"):
        _cacheable(response)
        return [{"code": cc, "name": cc} for cc in _CORE_COUNTRIES]

    @router.get("/children")
    async def list_children(
        response: Response,
        parent_id: Optional[str] = Query(None),
        country: Optional[str] = Query(None),
        level: Optional[str] = Query(None),
        q: Optional[str] = Query(None),
        lang: str = Query("en"),
        limit: int = Query(500, le=2000),
        include_inactive: bool = Query(False),
    ):
        """Cascade helper. `parent_id` is a slug id (legacy int ids still
        resolve). `q` searches names+aliases Arabic-normalized, so «ملقا»
        finds «حي الملقا» and «القاهرة» finds «مدينة القاهرة»."""
        if lang not in SUPPORTED_LANGS:
            lang = "en"
        # include_inactive is an admin view: this public endpoint has no
        # admin identity (admins use /admin/nodes), so inactive nodes
        # are stripped for every caller here rather than leaked to
        # anonymous clients who pass the flag.
        include_inactive = False
        _cacheable(response)
        cache_key = ("children2", parent_id, country, level, q or "", lang,
                     limit, include_inactive)
        cached = _cache_get(cache_key)
        if cached is not None:
            return cached
        cc, index = await _index_for(country)
        _cacheable(response, index)
        levels = [lv.strip() for lv in (level or "").split(",") if lv.strip()]
        if parent_id:
            parent = index.get(parent_id)
            if parent is None:
                # Parent may belong to another country than the default.
                for other in _CORE_COUNTRIES:
                    if other == cc:
                        continue
                    other_index = await _load_index(db, other)
                    parent = other_index.get(parent_id)
                    if parent is not None:
                        cc, index = other, other_index
                        break
            if parent is None:
                result = []
                _cache_set(cache_key, result)
                return result
            rows = list(index.children.get(parent["_id"], []))
        else:
            rows = [n for n in index.nodes if n["country"] == cc]
            if not levels:
                rows = [n for n in rows if n.get("parent_id") is None]
        if levels:
            rows = [n for n in rows if n["level"] in levels]
        if not include_inactive:
            rows = [n for n in rows if n.get("active", True)]
        if q:
            q_keys = set(_alias_keys_for(q))
            q_norm = _normalize_arabic(q)
            def _hit(node):
                keys = node.get("alias_keys") or []
                return any(k == q_norm or k.startswith(q_norm) or q_norm in k
                           for k in keys) or bool(q_keys & set(keys))
            rows = [n for n in rows if _hit(n)]
        rows.sort(key=lambda n: (n.get("sort") or 0, n.get("name_ar") or ""))
        result = [_public_node(n, lang) for n in rows[:limit]]
        if not getattr(index, "seed_fallback", False):
            _cache_set(cache_key, result)
        return result

    @router.get("/get/{loc_id}")
    async def get_location(loc_id: str, response: Response, lang: str = "en",
                           country: Optional[str] = Query(None)):
        lang = lang if lang in SUPPORTED_LANGS else "en"
        _cacheable(response)
        cc, index = await _index_for(country)
        node = index.get(loc_id)
        if node is None:
            for other in _CORE_COUNTRIES:
                if other == cc:
                    continue
                other_index = await _load_index(db, other)
                node = other_index.get(loc_id)
                if node is not None:
                    index = other_index
                    break
        if node is None:
            raise HTTPException(404, "location not found")
        _cacheable(response, index)
        return _public_node(node, lang)

    @router.get("/path/{loc_id}")
    async def get_path(loc_id: str, response: Response, lang: str = "en",
                       country: Optional[str] = Query(None)):
        lang = lang if lang in SUPPORTED_LANGS else "en"
        _cacheable(response)
        cc, index = await _index_for(country)
        node = index.get(loc_id)
        if node is None:
            for other in _CORE_COUNTRIES:
                if other == cc:
                    continue
                other_index = await _load_index(db, other)
                node = other_index.get(loc_id)
                if node is not None:
                    index = other_index
                    break
        if node is None:
            raise HTTPException(404, "location not found")
        _cacheable(response, index)
        return [_public_node(n, lang) for n in index.ancestors(node)]

    @router.get("/locate")
    async def locate(lat: float = Query(...), lng: float = Query(...),
                     country: Optional[str] = Query(None),
                     lang: str = Query("en")):
        """Reverse-geocode GPS to the nearest node WITH coordinates.
        Master seed rows have no coordinates yet (2B); when none exist in
        the country this returns 404 instead of a bogus 0,0 match."""
        lang = lang if lang in SUPPORTED_LANGS else "en"
        cc, index = await _index_for(country)
        candidates = [n for n in index.nodes
                      if n.get("lat") is not None and n.get("lng") is not None
                      and n.get("active", True)]
        if not candidates:
            raise HTTPException(404, "no geocoded locations for country")
        nearest = min(candidates,
                      key=lambda n: _haversine_km(lat, lng, n["lat"], n["lng"]))
        selection = {n["level"]: _public_node(n, lang)
                     for n in index.ancestors(nearest)}
        return {"country": cc, "selection": selection,
                "matched_id": nearest["_id"]}

    @router.get("/detect-country")
    async def detect_country(request: Request,
                             x_forwarded_for: Optional[str] = Header(None)):
        """Best-effort IP→country lookup (ip-api.com → ipapi.co → ipinfo.io)."""
        # Round 9 trusted-hop IP (mirrors server._client_ip): only
        # the entry appended by our own proxy is believable.
        try:
            _hops = max(0, min(int(os.environ.get(
                "TRUSTED_PROXY_HOPS", "1")), 10))
        except (TypeError, ValueError):
            _hops = 1
        _parts = [x.strip() for x in (x_forwarded_for or "").split(",")
                  if x.strip()]
        ip = (_parts[-_hops] if _hops and len(_parts) >= _hops else "") or (
            request.client.host if request.client else "")
        # Re-review: validate like server._client_ip — an unvalidated
        # segment flowed into the provider URL path, and the prefix
        # private-check missed 172.16/12, CGNAT, link-local, v6 ULA.
        try:
            import ipaddress as _ipa
            if not _ipa.ip_address(ip).is_global:
                ip = ""
        except ValueError:
            ip = ""
        providers = [
            ("ip-api.com", f"http://ip-api.com/json/{ip}?fields=countryCode" if ip else "http://ip-api.com/json/?fields=countryCode", "countryCode"),
            ("ipapi.co", f"https://ipapi.co/{ip}/json/" if ip else "https://ipapi.co/json/", "country"),
            ("ipinfo.io", f"https://ipinfo.io/{ip}/json" if ip else "https://ipinfo.io/json", "country"),
        ]
        async with httpx.AsyncClient(timeout=2.5) as client:
            for name, url, field in providers:
                try:
                    r = await client.get(url, headers={"Accept": "application/json"})
                    if r.status_code == 200:
                        data = r.json() if r.headers.get(
                            "content-type", "").startswith("application/json") else {}
                        code = (data.get(field) or "").upper()
                        if code and len(code) == 2:
                            return {"country": code, "source": name, "ip": ip or None}
                except Exception:
                    continue
        return {"country": None, "source": None, "ip": ip or None}

    # ============================================================
    # ADMIN CRUD — create / rename / move / deactivate, audited.
    # Edits set admin_edited=True so seed re-import never overwrites them.
    # ============================================================
    @router.get("/admin/overview")
    async def admin_overview(user=_admin_dep()):
        """Per-country node counts by level + needs_parent queue size,
        for the admin locations panel header (Phase 2 slice 2C)."""
        out = {}
        for cc in _CORE_COUNTRIES:
            index = await _load_index(db, cc)
            levels: Dict[str, int] = {}
            inactive = needs_parent = 0
            for node in index.nodes:
                if node["country"] != cc:
                    continue
                levels[node["level"]] = levels.get(node["level"], 0) + 1
                if not node.get("active", True):
                    inactive += 1
                if node.get("needs_parent"):
                    needs_parent += 1
            out[cc] = {"total": sum(levels.values()), "levels": levels,
                       "inactive": inactive, "needs_parent": needs_parent}
        return out

    @router.get("/admin/nodes")
    async def admin_list_nodes(
        country: str = Query("SA"),
        q: Optional[str] = Query(None),
        level: Optional[str] = Query(None),
        parent_id: Optional[str] = Query(None),
        needs_parent: bool = Query(False),
        include_inactive: bool = Query(True),
        limit: int = Query(200, le=2000),
        user=_admin_dep(),
    ):
        """Admin tree browse + global search within one country. Unlike
        /children (picker cascade), q searches every level at once and
        inactive / needs_parent nodes stay visible for repair."""
        cc, index = await _index_for(country)
        rows = [n for n in index.nodes if n["country"] == cc]
        if parent_id:
            # Round 9: children of a foreign parent must not leak
            # into this country's admin tree.
            rows = [n for n in index.children.get(parent_id, [])
                    if n["country"] == cc]
        elif not q and not level and not needs_parent:
            rows = [n for n in rows if n.get("parent_id") is None]
        if level:
            levels = [lv.strip() for lv in level.split(",") if lv.strip()]
            rows = [n for n in rows if n["level"] in levels]
        if needs_parent:
            rows = [n for n in rows if n.get("needs_parent")]
        if not include_inactive:
            rows = [n for n in rows if n.get("active", True)]
        if q:
            q_keys = set(_alias_keys_for(q))
            q_norm = _normalize_arabic(q)

            def _hit(node):
                keys = node.get("alias_keys") or []
                return any(k == q_norm or k.startswith(q_norm) or q_norm in k
                           for k in keys) or bool(q_keys & set(keys))
            rows = [n for n in rows if _hit(n)]
        order = {"adm1": 1, "adm2": 2, "adm3": 3, "city": 4}
        rows.sort(key=lambda n: (order.get(n["level"], 9),
                                 n.get("sort") or 0, n.get("name_ar") or ""))
        items = []
        for node in rows[:limit]:
            item = _public_node(node, "ar")
            path = index.ancestors(node)
            item["path_names_ar"] = [p.get("name_short_ar") or p.get("name_ar")
                                     for p in path]
            item["path_names_en"] = [p.get("name_en") or p.get("name_ar")
                                     for p in path]
            item["children_count"] = len(index.children.get(node["_id"], []))
            items.append(item)
        return {"country": cc, "total": len(rows), "items": items}

    @router.post("/admin/nodes")
    async def admin_create_node(body: LocationNodeIn, user=_admin_dep()):
        cc = body.country.upper()
        if cc not in _CORE_COUNTRIES:
            raise HTTPException(422, "unsupported country")
        if body.level not in ("adm1", "adm2", "adm3", "city"):
            raise HTTPException(422, "invalid level")
        index = await _load_index(db, cc)
        parent = None
        if body.parent_id:
            parent = index.get(body.parent_id)
            if parent is None or parent["country"] != cc:
                raise HTTPException(422, "parent not found in country")
        slug = _make_node_id(cc, body.parent_id, body.name_en or "", body.name_ar)
        base, n = slug, 2
        while index.get(slug) is not None:
            slug = f"{base}-{n}"
            n += 1
        from locations_core import COUNTRY_SCHEMES as _SCHEMES
        node = {
            "_id": slug, "id": slug, "legacy_id": None, "country": cc,
            "level": body.level, "kind": _SCHEMES[cc].get(body.level, body.level),
            "parent_id": body.parent_id, "name_ar": body.name_ar.strip(),
            "name_en": (body.name_en or body.name_ar).strip(),
            "name_short_ar": _short_name_ar(body.name_ar, body.level),
            "name_short_en": (body.name_en or body.name_ar).strip(),
            "names": {"ar": body.name_ar.strip(),
                      "en": (body.name_en or body.name_ar).strip()},
            "aliases": list(body.aliases or []),
            "alias_keys": _alias_keys_for(body.name_ar, body.name_en,
                                          *(body.aliases or [])),
            "lat": body.lat, "lng": body.lng, "population": body.population,
            "sort": body.sort if body.sort is not None else 10 ** 9,
            "active": True, "source": "admin", "admin_edited": True,
            "path_ids": ([a["_id"] for a in index.ancestors(parent)] + [slug])
            if parent else [slug],
        }
        node["depth"] = len(node["path_ids"])
        await db.locations.replace_one({"_id": slug}, node, upsert=True)
        _cache_clear()
        _invalidate_index_cache()
        await _audit(user, "location_create", slug,
                     {"country": cc, "level": body.level})
        return _public_node(node, "ar")

    @router.patch("/admin/nodes/{loc_id}")
    async def admin_patch_node(loc_id: str, body: LocationNodePatch,
                               user=_admin_dep()):
        doc = await db.locations.find_one({"_id": loc_id})
        if not doc:
            raise HTTPException(404, "location not found")
        updates = body.model_dump(exclude_unset=True)
        descendant_paths = []
        if "parent_id" in updates:
            index = await _load_index(db, doc["country"])
            if updates["parent_id"]:
                parent = index.get(updates["parent_id"])
                if parent is None or parent["country"] != doc["country"]:
                    raise HTTPException(422, "parent not found in country")
                if loc_id in [a["_id"] for a in index.ancestors(parent)]:
                    raise HTTPException(422, "cannot move node under its descendant")
                updates["path_ids"] = [a["_id"] for a in index.ancestors(parent)] + [loc_id]
            else:
                updates["path_ids"] = [loc_id]  # move to root
            updates["depth"] = len(updates["path_ids"])
            # Recompute descendant paths so descendant search stays exact.
            old_path = doc.get("path_ids") or [loc_id]
            for desc in index.descendants(loc_id, include_self=False):
                desc_path = desc.get("path_ids") or []
                tail = desc_path[len(old_path):] \
                    if desc_path[:len(old_path)] == old_path else [desc["_id"]]
                new_path = updates["path_ids"] + tail
                descendant_paths.append((desc["_id"], new_path))
        if updates.get("name_ar"):
            updates["name_short_ar"] = _short_name_ar(updates["name_ar"], doc["level"])
            doc_names = dict(doc.get("names") or {})
            doc_names["ar"] = updates["name_ar"]
            updates["names"] = doc_names
        if updates.get("name_en"):
            doc_names = dict(updates.get("names") or doc.get("names") or {})
            doc_names["en"] = updates["name_en"]
            updates["names"] = doc_names
        updates["admin_edited"] = True
        merged = {**doc, **updates}
        merged["alias_keys"] = _alias_keys_for(
            merged.get("name_ar"), merged.get("name_en"),
            *(merged.get("aliases") or []))
        await db.locations.update_one({"_id": loc_id}, {"$set": {
            **updates, "alias_keys": merged["alias_keys"]}})
        for desc_id, desc_path in descendant_paths:
            await db.locations.update_one({"_id": desc_id}, {"$set": {
                "path_ids": desc_path, "depth": len(desc_path)}})
        _cache_clear()
        _invalidate_index_cache()
        await _audit(user, "location_update", loc_id,
                     {"fields": sorted(updates.keys())})
        return _public_node(merged, "ar")

    @router.delete("/admin/nodes/{loc_id}")
    async def admin_deactivate_node(loc_id: str, user=_admin_dep()):
        """Deactivate (never hard-delete: listings may reference the id)."""
        result = await db.locations.update_one(
            {"_id": loc_id}, {"$set": {"active": False, "admin_edited": True}})
        if not result.matched_count:
            raise HTTPException(404, "location not found")
        _cache_clear()
        _invalidate_index_cache()
        await _audit(user, "location_deactivate", loc_id, {})
        return {"ok": True, "id": loc_id, "active": False}

    @router.post("/admin/import-seed")
    async def admin_import_seed(country: Optional[str] = Query(None, max_length=8),
                                user=_admin_dep()):
        # Round 9: 7-country allowlist before any path is built.
        cc = str(country or "").strip().upper() or None
        if cc is not None and cc not in _CORE_COUNTRIES:
            raise HTTPException(422, "unsupported country")
        counts = await _import_seed(db, cc)
        _cache_clear()
        await _audit(user, "location_import_seed", cc or "all", counts)
        return {"ok": True, **counts}

    @router.post("/admin/import")
    async def admin_import(country: str = Query(..., min_length=2, max_length=2),
                           file: UploadFile = File(...), user=_admin_dep()):
        """Upload a GeoNames XX.txt; rows convert to canonical nodes and
        upsert by slug id (admin edits preserved, nothing wiped)."""
        cc = country.upper()
        # Round 9: only the 7 supported markets are importable, and
        # the upload is read with a hard bound (was unbounded).
        if cc not in _CORE_COUNTRIES:
            raise HTTPException(422, "unsupported country")
        _MAX_IMPORT_BYTES = 32 * 1024 * 1024
        try:
            blob = await file.read(_MAX_IMPORT_BYTES + 1)
            if len(blob) > _MAX_IMPORT_BYTES:
                raise HTTPException(413, "import file too large (max 32MB)")
            raw = blob.decode("utf-8", errors="replace")
        except HTTPException:
            raise
        except Exception as e:
            raise HTTPException(400, f"could not read file: {e}")
        records = parse_geonames_file(raw, cc)
        if not records:
            raise HTTPException(400, "no records matched — wrong country file?")
        link_parents(records)
        nodes = _convert_legacy_records(records)
        counts = await _import_nodes(db, nodes)
        _cache_clear()
        await _audit(user, "location_import_geonames", cc, counts)
        return {"country": cc, "imported": len(nodes), **counts}

    @router.get("/cache/stats")
    async def cache_stats(user=_admin_dep()):
        # Ops data (Phase 7 closure): admin only, like /admin/* routes.
        return {"entries": len(_CACHE), "max": _CACHE_MAX,
                "ttl_seconds": _CACHE_TTL}

    return router
