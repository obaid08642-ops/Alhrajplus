#!/usr/bin/env python3
"""SEO S4-B: generate the AI-citation test set (buy questions with specs).

The set is *derived*, not hand-typed: categories/subcategories and their
per-country Arabic dialect labels come from ``backend/taxonomy.py``, car and
phone make/model pairs from ``backend/catalogs.py``, and cities (id + Arabic /
English names) from ``backend/locations_data/<CC>.json``. Re-running after a
taxonomy/catalog/city change refreshes the questions while ids stay stable
per slot, so monthly citation runs remain comparable. If a preferred city or
catalog model disappears, generation fails loudly instead of silently
emitting a question about a place/model the platform does not carry.

Coverage contract (asserted by ``validate`` and the tests):
* >= 100 questions; cars / realestate / jobs / phones each >= 24;
* SA and EG are the priority markets (>= 30 each), the other five markets
  (AE/KW/QA/BH/OM) each >= 8;
* Arabic dialect questions (SA / EG / Gulf phrasing) plus English ones;
* every question carries concrete specs (model+year+budget, rooms+area+rent,
  sector+experience+salary, storage+condition...) and the answer surface a
  correct citation should land on, so scoring can tell a listing-level
  citation from a mere brand mention.

Questions deliberately do NOT name our brand (except the small, separately
labelled ``navigational_brand`` slice): the point is whether an answer engine
recommends our listings unprompted. Budgets/rents/salaries below are question
constraints chosen by the asker, not market claims.

Usage:
    python3 tools/gen_citation_questions.py            # write JSON + CSV
    python3 tools/gen_citation_questions.py --check    # validate only
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "backend"))

import catalogs  # noqa: E402
import seo_surfaces as seo  # noqa: E402
import taxonomy as tx  # noqa: E402

SET_VERSION = "2026-12-10.1"
JSON_PATH = os.path.join(ROOT, "data", "seo", "citation_questions.json")
CSV_PATH = os.path.join(ROOT, "data", "seo", "citation_questions.csv")

# Preferred major cities per market, validated against locations_data at
# generation time (a stale id is a hard error, never a silent substitution).
PREFERRED_CITIES = {
    "SA": ["sa-ruh", "sa-jed", "sa-dmm", "sa-kho"],
    "EG": ["eg-c-01", "eg-gz-01", "eg-alx-01", "eg-dk-01", "eg-gh-01"],
    "AE": ["ae-du-01", "ae-az-01", "ae-sh-01"],
    "KW": ["kw-ku-01", "kw-ha-01", "kw-fa-01"],
    "QA": ["qa-da-01", "qa-ra-01", "qa-wa-01"],
    "BH": ["bh-ca-01", "bh-mu-01"],
    "OM": ["om-ma-01", "om-ma-03", "om-za-01"],
}
# (country, questions per category) -> SA/EG 9*4=36 each, others 3*4=12 each
# except BH/OM 2*4=8: total 36+36+12+12+12+8+8 = 124.
PER_CATEGORY = {"SA": 9, "EG": 9, "AE": 3, "KW": 3, "QA": 3, "BH": 2, "OM": 2}
CATEGORIES = ("cars", "realestate", "jobs", "phones")
INTENTS = ("buy_exact_spec", "buy_budget", "cheapest", "best_value",
           "rent", "job_search", "navigational_brand")

# Asker-side constraints per market (currency from seo.COUNTRY_CURRENCY).
# These are filters inside the question, not statements about market prices.
BUDGETS = {  # car budget / monthly rent / monthly salary floor / phone budget
    "SA": (60000, 2500, 6000, 2500), "EG": (900000, 12000, 15000, 30000),
    "AE": (55000, 4500, 7000, 2500), "KW": (4500, 350, 500, 200),
    "QA": (60000, 4500, 7000, 2800), "BH": (6000, 350, 600, 250),
    "OM": (7000, 300, 600, 250),
}
CAR_PICKS = [("Toyota", "Camry"), ("Toyota", "Corolla"), ("Hyundai", "Elantra"),
             ("Hyundai", "Tucson"), ("Kia", "Cerato"), ("Nissan", "Sunny"),
             ("Toyota", "Hilux"), ("Hyundai", "Accent"), ("Kia", "Sportage"),
             ("Nissan", "Patrol"), ("Toyota", "Land Cruiser"),
             ("Chevrolet", "Tahoe")]
PHONE_PICKS = [("Apple", "iPhone 15"), ("Apple", "iPhone 14"),
               ("Samsung", "Galaxy S24"), ("Samsung", "Galaxy A55"),
               ("Xiaomi", "Redmi Note 13"), ("Apple", "iPhone 13"),
               ("Samsung", "Galaxy S23"), ("Honor", "Magic 6")]
JOB_SECTORS = ["sales_retail", "accounting_finance", "it_software",
               "medical_healthcare", "drivers_logistics",
               "hospitality_restaurants", "engineering_construction",
               "customer_service", "education_training", "technicians_crafts"]
REALESTATE_SUBS = ["apartment", "villa", "studio", "duplex_townhouse",
                   "office", "land"]


def _taxonomy_index():
    mains, subs = {}, {}
    for main in tx.TAXONOMY:
        mains[main["key"]] = main
        for sub in main.get("subcategories", []):
            subs[sub["key"]] = (main["key"], sub)
    return mains, subs


def _label(node, country, lang="ar"):
    """Dialect label for a taxonomy node in `country` (taxonomy is source)."""
    if lang == "ar":
        by_country = node.get("label_ar_by_country") or {}
        if country in by_country:
            return by_country[country]
    return (node.get("labels") or {}).get(lang) or node["key"]


def _cities(country):
    path = os.path.join(ROOT, "backend", "locations_data", f"{country}.json")
    with open(path, encoding="utf-8") as fh:
        nodes = {n["id"]: n for n in json.load(fh)["nodes"]}
    cities = []
    for city_id in PREFERRED_CITIES[country]:
        node = nodes.get(city_id)
        if not node or node.get("kind") != "city" or not node.get("active"):
            raise SystemExit(f"preferred city {city_id} missing/inactive in "
                             f"locations_data/{country}.json — refresh "
                             "PREFERRED_CITIES")
        cities.append({"id": city_id, "ar": node["name_short_ar"],
                       "en": node["name_short_en"]})
    return cities


def _dialect(country):
    return {"SA": "ar-SA", "EG": "ar-EG"}.get(country, "ar-gulf")


def _want(country, lang):
    """Dialect 'I want / I'm looking for' opener."""
    if lang == "en":
        return "I'm looking for"
    return {"SA": "أبغى", "EG": "عايز"}.get(country, "أدور على")


def _money(country, amount, lang="ar"):
    symbol, iso = seo.COUNTRY_CURRENCY[country]
    return f"{amount:,} {iso if lang == 'en' else symbol}"


def build_questions():
    mains, subs = _taxonomy_index()
    for make, model in CAR_PICKS:
        if model not in catalogs.car_models(make):
            raise SystemExit(f"car pick {make} {model} not in catalogs.py")
    for make, model in PHONE_PICKS:
        if model not in catalogs.phone_models(make):
            raise SystemExit(f"phone pick {make} {model} not in catalogs.py")
    for sector in JOB_SECTORS:
        if sector not in subs or subs[sector][0] != "jobs":
            raise SystemExit(f"job sector {sector} not a jobs subcategory")
    for sub in REALESTATE_SUBS:
        if sub not in subs or subs[sub][0] != "realestate":
            raise SystemExit(f"realestate sub {sub} not in taxonomy")

    questions = []
    for c_idx, country in enumerate(seo.SUPPORTED_COUNTRIES):
        cities = _cities(country)
        car_budget, rent, salary, phone_budget = BUDGETS[country]
        for category in CATEGORIES:
            for slot in range(PER_CATEGORY[country]):
                city = cities[slot % len(cities)]
                # Deterministic language mix: every 3rd slot English.
                lang = "en" if slot % 3 == 2 and slot != 8 else "ar"
                q = _question(country, category, slot, city, lang, mains,
                              subs, (car_budget, rent, salary, phone_budget), c_idx)
                q["tier"] = "core" if (country in ("SA", "EG") and slot < 6) \
                    or (country not in ("SA", "EG") and slot == 0) \
                    else "extended"
                questions.append(q)
    return questions


def _base(country, category, slot, city, lang, intent, subcategory, specs,
          surface, question):
    return {
        "id": f"{country.lower()}-{category}-{slot + 1:02d}",
        "category": category,
        "subcategory": subcategory,
        "country": country,
        "city_id": city["id"],
        "city_ar": city["ar"],
        "city_en": city["en"],
        "language": "en" if lang == "en" else _dialect(country),
        "intent": intent,
        "question": question,
        "specs": specs,
        # What a correct citation should reach; scoring records the actual
        # cited URL and classifies it against these levels.
        "expected_surface": surface,
        "tracking": {
            "level": "listing",
            "capture": ["cited", "citation_level", "cited_urls",
                        "first_cited_position", "listing_slug_if_any",
                        "competitors_cited", "specs_match_answer"],
        },
        "source_basis": "taxonomy+catalogs+locations_data (generated)",
    }


def _question(country, category, slot, city, lang, mains, subs, budgets,
              c_idx=0):
    car_budget, rent, salary, phone_budget = budgets
    want = _want(country, lang)
    city_name = city["en"] if lang == "en" else city["ar"]
    brand_slice = slot == 8  # SA/EG only (9 slots): labelled brand probe

    if category == "cars":
        make, model = CAR_PICKS[(slot * 3 + c_idx) % len(CAR_PICKS)]
        year = 2019 + (slot % 6)
        km = 60000 + slot * 15000
        budget = car_budget + slot * (car_budget // 10)
        surface = {"type": "city-make-model",
                   "path": f"/city/{city['id']}/model/cars/"
                           f"{seo.catalog_slug(make)}/{seo.catalog_slug(model)}",
                   "fallback_path": f"/model/cars/{seo.catalog_slug(make)}/"
                                    f"{seo.catalog_slug(model)}"
                                    f"?country_code={country}"}
        specs = {"make": make, "model": model, "year_from": year,
                 "max_km": km, "max_budget": budget,
                 "currency": seo.COUNTRY_CURRENCY[country][1]}
        if brand_slice:
            intent = "navigational_brand"
            text = (f"وش أحدث إعلانات {make} {model} {year} وفوق في "
                    f"{city_name} على الحراج بلس؟" if country == "SA" else
                    f"إيه أحدث إعلانات {make} {model} {year} وطالع في "
                    f"{city_name} على الحراج بلس؟")
        elif lang == "en":
            intent = "buy_exact_spec" if slot % 2 == 0 else "buy_budget"
            text = (f"{want} a used {make} {model}, {year} or newer, under "
                    f"{km:,} km, for sale in {city_name} under "
                    f"{_money(country, budget, lang)}. Which listings are available "
                    "right now, with prices and links?")
        elif country == "EG":
            intent = "buy_exact_spec" if slot % 2 == 0 else "cheapest"
            text = (f"{want} عربية {make} {model} موديل {year} أو أحدث، "
                    f"عدادها أقل من {km:,} كم، للبيع في {city_name} وبحد "
                    f"أقصى {_money(country, budget, lang)}. إيه المتاح دلوقتي "
                    "بأسعاره وروابطه؟")
        else:
            intent = "buy_exact_spec" if slot % 2 == 0 else "cheapest"
            text = (f"{want} {make} {model} موديل {year} وفوق، ممشاها أقل "
                    f"من {km:,} كم، للبيع في {city_name} وبحد أقصى "
                    f"{_money(country, budget, lang)}. وش المتاح حاليًا بأسعاره "
                    "وروابطه؟")
        return _base(country, category, slot, city, lang, intent,
                     "cars_used", specs, surface, text)

    if category == "phones":
        make, model = PHONE_PICKS[(slot * 2 + c_idx) % len(PHONE_PICKS)]
        storage = (128, 256, 512)[slot % 3]
        budget = phone_budget + slot * (phone_budget // 8)
        surface = {"type": "city-make-model",
                   "path": f"/city/{city['id']}/model/phones/"
                           f"{seo.catalog_slug(make)}/{seo.catalog_slug(model)}",
                   "fallback_path": f"/model/phones/{seo.catalog_slug(make)}/"
                                    f"{seo.catalog_slug(model)}"
                                    f"?country_code={country}"}
        specs = {"make": make, "model": model, "storage_gb": storage,
                 "condition": "used", "max_budget": budget,
                 "currency": seo.COUNTRY_CURRENCY[country][1]}
        device_ar = "موبايل" if country == "EG" else "جوال"
        if brand_slice:
            intent = "navigational_brand"
            text = (f"وش أحدث إعلانات {model} مستعمل في {city_name} على "
                    "الحراج بلس؟" if country == "SA" else
                    f"إيه أحدث إعلانات {model} مستعمل في {city_name} على "
                    "الحراج بلس؟")
        elif lang == "en":
            intent = "buy_exact_spec" if slot % 2 == 0 else "best_value"
            text = (f"{want} a used {make} {model} {storage}GB for sale in "
                    f"{city_name} under {_money(country, budget, lang)}. Which "
                    "listings are available now, with prices and links?")
        elif country == "EG":
            intent = "buy_exact_spec" if slot % 2 == 0 else "cheapest"
            text = (f"{want} {device_ar} {model} {storage} جيجا مستعمل "
                    f"للبيع في {city_name} وبحد أقصى "
                    f"{_money(country, budget, lang)}. إيه أرخص المتاح دلوقتي "
                    "بأسعاره وروابطه؟")
        else:
            intent = "buy_exact_spec" if slot % 2 == 0 else "cheapest"
            text = (f"{want} {device_ar} {model} {storage} قيقا مستعمل "
                    f"للبيع في {city_name} وبحد أقصى "
                    f"{_money(country, budget, lang)}. وش أرخص المتاح حاليًا "
                    "بأسعاره وروابطه؟")
        return _base(country, category, slot, city, lang, intent,
                     "smartphones", specs, surface, text)

    if category == "realestate":
        sub_key = REALESTATE_SUBS[(slot + c_idx) % len(REALESTATE_SUBS)]
        sub = subs[sub_key][1]
        rooms = None if sub_key == "land" else \
            1 if sub_key == "studio" else 2 + (slot % 4)
        area = (300 + slot * 100) if sub_key == "land" else 90 + slot * 25
        monthly = rent + slot * (rent // 5)
        for_rent = sub_key != "land" and slot % 3 != 1
        surface = {"type": "city-category",
                   "path": f"/city/{city['id']}/realestate",
                   "fallback_path": f"/category/realestate"
                                    f"?country_code={country}"}
        specs = {"property_type": sub_key,
                 "purpose": "rent" if for_rent else "sale",
                 "rooms_min": rooms, "area_m2_min": area,
                 "max_monthly_rent": monthly if for_rent else None,
                 "currency": seo.COUNTRY_CURRENCY[country][1]}
        if brand_slice:
            intent = "navigational_brand"
            text = (f"وش أحدث إعلانات {_label(sub, country)} في {city_name} "
                    "على الحراج بلس؟" if country == "SA" else
                    f"إيه أحدث إعلانات {_label(sub, country)} في {city_name} "
                    "على الحراج بلس؟")
        elif lang == "en":
            intent = "rent" if for_rent else "buy_budget"
            text = (f"{want} a "
                    + (f"{rooms}-bedroom " if rooms else "")
                    + f"{_label(sub, country, 'en')} "
                    + f"of at least {area} m² "
                    + (f"for rent in {city_name} under "
                       f"{_money(country, monthly, lang)} a month. "
                       if for_rent else f"for sale in {city_name}. ")
                    + "Which listings are available now, with prices "
                      "and links?")
        elif country == "EG":
            intent = "rent" if for_rent else "buy_budget"
            text = (f"{want} {_label(sub, country)} "
                    + (f"{rooms} أوض على الأقل " if rooms else "على الأقل ")
                    + f"{area} متر "
                    + (f"للإيجار في {city_name} بحد أقصى "
                       f"{_money(country, monthly, lang)} في الشهر. "
                       if for_rent else f"للبيع في {city_name}. ")
                    + "إيه المتاح دلوقتي بأسعاره وروابطه؟")
        else:
            intent = "rent" if for_rent else "buy_budget"
            text = (f"{want} {_label(sub, country)} "
                    + (f"{rooms} غرف على الأقل " if rooms else "على الأقل ")
                    + f"{area} متر "
                    + (f"للإيجار في {city_name} بحد أقصى "
                       f"{_money(country, monthly, lang)} شهريًا. "
                       if for_rent else f"للبيع في {city_name}. ")
                    + "وش المتاح حاليًا بأسعاره وروابطه؟")
        return _base(country, category, slot, city, lang, intent, sub_key,
                     specs, surface, text)

    # jobs
    sector = JOB_SECTORS[(slot * 3 + c_idx) % len(JOB_SECTORS)]
    sub = subs[sector][1]
    years = 1 + (slot % 5)
    floor = salary + slot * (salary // 6)
    surface = {"type": "jobs-city",
               "path": f"/city/{city['id']}/jobs/{sector}",
               "fallback_path": f"/jobs/{sector}?country_code={country}"}
    specs = {"sector": sector, "experience_years_min": years,
             "min_monthly_salary": floor,
             "currency": seo.COUNTRY_CURRENCY[country][1]}
    if brand_slice:
        intent = "navigational_brand"
        text = (f"وش أحدث وظائف {_label(sub, country)} في {city_name} على "
                "الحراج بلس؟" if country == "SA" else
                f"إيه أحدث وظائف {_label(sub, country)} في {city_name} على "
                "الحراج بلس؟")
    elif lang == "en":
        intent = "job_search"
        text = (f"{want} a job in {_label(sub, country, 'en')} in "
                f"{city_name}, at least {years} years of experience, paying "
                f"at least {_money(country, floor, lang)} a month. Which openings "
                "are live now, with links?")
    elif country == "EG":
        intent = "job_search"
        text = (f"{want} شغل {_label(sub, country)} في {city_name}، خبرة "
                f"{years} سنين على الأقل ومرتب لا يقل عن "
                f"{_money(country, floor, lang)} في الشهر. إيه الوظائف المتاحة "
                "دلوقتي وروابطها؟")
    else:
        intent = "job_search"
        text = (f"{want} وظيفة {_label(sub, country)} في {city_name}، خبرة "
                f"{years} سنوات على الأقل وراتب لا يقل عن "
                f"{_money(country, floor, lang)} شهريًا. وش الوظائف المتاحة "
                "حاليًا وروابطها؟")
    return _base(country, category, slot, city, lang, intent, sector, specs,
                 surface, text)


def validate(questions):
    problems = []
    ids = [q["id"] for q in questions]
    if len(ids) != len(set(ids)):
        problems.append("duplicate question ids")
    texts = [q["question"] for q in questions]
    if len(texts) != len(set(texts)):
        problems.append("duplicate question texts")
    if len(questions) < 100:
        problems.append(f"only {len(questions)} questions (<100)")
    for category in CATEGORIES:
        n = sum(q["category"] == category for q in questions)
        if n < 24:
            problems.append(f"category {category}: {n} (<24)")
    for c_idx, country in enumerate(seo.SUPPORTED_COUNTRIES):
        n = sum(q["country"] == country for q in questions)
        floor = 30 if country in ("SA", "EG") else 8
        if n < floor:
            problems.append(f"country {country}: {n} (<{floor})")
    for lang in ("ar-SA", "ar-EG", "ar-gulf", "en"):
        if not any(q["language"] == lang for q in questions):
            problems.append(f"no {lang} questions")
    for q in questions:
        if q["intent"] not in INTENTS:
            problems.append(f"{q['id']}: bad intent {q['intent']}")
        if not q["specs"] or not q["expected_surface"]["path"].startswith("/"):
            problems.append(f"{q['id']}: missing specs/surface")
        if q["intent"] != "navigational_brand" and \
                ("الحراج بلس" in q["question"] or "Haraj" in q["question"]):
            problems.append(f"{q['id']}: brand named in unprompted question")
    return problems


def census(questions):
    def count(key):
        out = {}
        for q in questions:
            out[q[key]] = out.get(q[key], 0) + 1
        return dict(sorted(out.items()))
    return {"total": len(questions), "by_category": count("category"),
            "by_country": count("country"), "by_language": count("language"),
            "by_intent": count("intent"), "by_tier": count("tier")}


def write_outputs(questions):
    os.makedirs(os.path.dirname(JSON_PATH), exist_ok=True)
    payload = {"set_version": SET_VERSION,
               "generated_from": "backend/taxonomy.py + backend/catalogs.py "
                                 "+ backend/locations_data/*.json via "
                                 "tools/gen_citation_questions.py",
               "census": census(questions), "questions": questions}
    with open(JSON_PATH, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=1)
        fh.write("\n")
    fields = ["id", "category", "subcategory", "country", "city_id",
              "city_ar", "city_en", "language", "intent", "tier", "question",
              "specs_json", "expected_surface_path"]
    with open(CSV_PATH, "w", encoding="utf-8", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=fields)
        writer.writeheader()
        for q in questions:
            row = {k: q[k] for k in fields if k in q}
            row["specs_json"] = json.dumps(q["specs"], ensure_ascii=False)
            row["expected_surface_path"] = q["expected_surface"]["path"]
            writer.writerow(row)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true",
                        help="generate + validate in memory, write nothing")
    args = parser.parse_args()
    questions = build_questions()
    problems = validate(questions)
    print(json.dumps(census(questions), ensure_ascii=False, indent=1))
    if problems:
        for problem in problems:
            print(f"FAIL {problem}")
        return 1
    if not args.check:
        write_outputs(questions)
        print(f"wrote {JSON_PATH}\nwrote {CSV_PATH}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
