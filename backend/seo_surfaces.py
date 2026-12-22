"""Phase 4 slice 4S: SEO surface builders (pure, unit-testable).

Category hubs are country-isolated: a hub URL always resolves to exactly
one market (explicit ?country_code= > CDN geo header > hp_country cookie >
platform default SA), so bot HTML never mixes countries/currencies.
City landing pages (/city/{node_id} and /city/{node_id}/{category}) and
the S3 intent landings (make-model, city-make-model, jobs sector,
jobs sector x city) are indexable only above the per-type landing gate
(LANDING_MIN_LISTINGS + distinct sellers + a distinct local fact
capsule); below it they render with noindex,follow and stay out of the
sitemap — no doorway/thin pages. Listing structured data is typed per category
(JobPosting / Vehicle / RealEstateListing / Product) with honest
price_mode handling: free => Offer price 0, on_request => no Offer at
all (never a fake price), fixed/negotiable => real price.
"""
from __future__ import annotations

import json
import math
import os
import re
import statistics
from collections import Counter
from datetime import datetime, timedelta, timezone
from html import escape as html_escape
from typing import Optional
from urllib.parse import quote

import catalogs as _catalogs
import seo_guides as _guides
import taxonomy as _tx

SUPPORTED_COUNTRIES = ("SA", "AE", "KW", "QA", "BH", "OM", "EG")
DEFAULT_HUB_COUNTRY = "SA"

# ---- S3 landing quality gate (plan §5.9) --------------------------------
# The old >=3 gate minted thin commercial pages: three listings offer no
# real choice, no honest price median, and text indistinguishable from
# every sibling page (index bloat stealing crawl from fresh listings).
# Thresholds scale with intent breadth: broad head pages (country hub,
# whole city) must show a real market (>=10); mid pages (city x
# category, country make-model, country job sector) >=8; narrow
# exact-spec pages (city x model, sector x city) >=5, because the query
# itself is specific and five live options answer it. Every type also
# needs distinct sellers/employers (a one-seller page is a storefront
# doorway, not a market page; jobs allow 2 because one employer posting
# several roles in a sector/city is legitimate) and a fact capsule with
# distinct local facts (see fact_capsule). Operators may retune per type
# via SEO_LANDING_MIN_<TYPE> / SEO_LANDING_MIN_SELLERS_<TYPE> env vars
# (TYPE uppercased, '-' -> '_'); invalid/<1 values fall back to default.
LANDING_MIN_LISTINGS = {
    "country-category": 10,
    "city": 10,
    "city-category": 8,
    "make-model": 8,
    "city-make-model": 5,
    "jobs-segment": 8,
    "jobs-city": 5,
    # S4 local buy-answer pages («أرخص/أفضل X في مدينة»): same breadth
    # as city-category, plus (cheapest) a real priced sample — see
    # landing_gate. An answer page thinner than its parent landing
    # would be a doorway clone of it.
    "answer-cheapest": 8,
    "answer-best": 8,
}
LANDING_MIN_SELLERS = {
    "country-category": 3,
    "city": 3,
    "city-category": 3,
    "make-model": 3,
    "city-make-model": 2,
    "jobs-segment": 2,
    "jobs-city": 2,
    "answer-cheapest": 3,
    "answer-best": 3,
}
# S4 answer kinds. Jobs have salaries, not buy prices, and services
# rates mix pricing periods (hourly/per-visit) — neither can answer
# «أرخص X» honestly, so both are excluded rather than approximated.
ANSWER_KINDS = ("cheapest", "best")
ANSWER_EXCLUDED_CATEGORIES = ("jobs", "services")
# Back-compat names for the two pre-S3 surfaces.
CITY_INDEX_MIN_LISTINGS = LANDING_MIN_LISTINGS["city-category"]
HUB_INDEX_MIN_LISTINGS = LANDING_MIN_LISTINGS["country-category"]
# A price/salary median or range needs at least this many priced
# listings; below it the capsule reports counts only (a 2-listing
# "median" is a fabricated market signal).
CAPSULE_MIN_PRICED = 5




def _fields_of(listing) -> dict:
    """custom_fields as a dict, whatever shape was stored."""
    fields = listing.get("custom_fields") if isinstance(listing, dict) else None
    return fields if isinstance(fields, dict) else {}

def _md_escape(value) -> str:
    """Smoke15-C: escape seller/admin free text for agent markdown —
    a title/label containing ](url), | or a newline injected links
    and broke tables in the markdown twins (HTML was escaped)."""
    text = " ".join(str(value or "").split())
    for ch in "\\`*_{}[]()#+-.!|<>":
        text = text.replace(ch, "\\" + ch)
    return text

def _env_threshold(prefix: str, page_type: str, defaults: dict,
                   environ=None) -> int:
    default = defaults[page_type]
    env = os.environ if environ is None else environ
    raw = env.get(f"{prefix}_{page_type.upper().replace('-', '_')}")
    try:
        value = int(str(raw).strip())
    except (TypeError, ValueError):
        return default
    return value if value >= 1 else default


def landing_threshold(page_type: str, environ=None) -> int:
    """Minimum public listings for `page_type` to be indexable."""
    return _env_threshold("SEO_LANDING_MIN", page_type,
                          LANDING_MIN_LISTINGS, environ)


def landing_min_sellers(page_type: str, environ=None) -> int:
    """Minimum distinct sellers/employers for `page_type`."""
    return _env_threshold("SEO_LANDING_MIN_SELLERS", page_type,
                          LANDING_MIN_SELLERS, environ)


def landing_gate(page_type: str, count: int,
                 distinct_sellers: Optional[int] = None,
                 capsule: Optional[dict] = None,
                 environ=None) -> dict:
    """Indexability verdict for one landing page.

    Returns {state: empty|thin|indexable, indexable, threshold,
    min_sellers, reasons}. `distinct_sellers=None` means unknown and
    FAILS CLOSED for a non-empty page: an aggregation failure must
    never mint an indexable one-seller doorway (production paths pass
    the exact distinct count; count-only callers get noindex until
    they can prove seller diversity). A supplied capsule without
    distinct local facts blocks indexing (templated doorway text).
    """
    threshold = landing_threshold(page_type, environ)
    min_sellers = landing_min_sellers(page_type, environ)
    reasons = []
    if count <= 0:
        reasons.append("empty")
    elif count < threshold:
        reasons.append(f"count {count} < {threshold}")
    if count > 0 and distinct_sellers is None:
        reasons.append("distinct sellers unknown")
    elif (distinct_sellers is not None and count > 0
            and distinct_sellers < min_sellers):
        reasons.append(
            f"distinct sellers {distinct_sellers} < {min_sellers}")
    if capsule is not None and count > 0 \
            and not capsule.get("distinct_local_text"):
        reasons.append("no distinct local fact capsule")
    if page_type == "answer-cheapest" and capsule is not None \
            and count > 0 and not capsule.get("stats"):
        # «أرخص» without >= CAPSULE_MIN_PRICED priced listings in the
        # market currency is a claim with no market behind it.
        reasons.append(
            f"priced sample < {CAPSULE_MIN_PRICED} for cheapest answer")
    state = ("empty" if count <= 0
             else "indexable" if not reasons else "thin")
    return {"state": state, "indexable": state == "indexable",
            "threshold": threshold, "min_sellers": min_sellers,
            "reasons": reasons}

COUNTRY_NAMES_AR = {
    "SA": "السعودية", "AE": "الإمارات", "KW": "الكويت", "QA": "قطر",
    "BH": "البحرين", "OM": "عُمان", "EG": "مصر",
}
COUNTRY_NAMES_EN = {
    "SA": "Saudi Arabia", "AE": "United Arab Emirates", "KW": "Kuwait",
    "QA": "Qatar", "BH": "Bahrain", "OM": "Oman", "EG": "Egypt",
}
# Market currency (symbol, ISO code) — mirrors seed_data.COUNTRIES /
# country_policy.normalize_currency; a capsule never mixes currencies
# because every landing is single-country.
COUNTRY_CURRENCY = {
    "SA": ("ر.س", "SAR"), "AE": ("د.إ", "AED"), "KW": ("د.ك", "KWD"),
    "QA": ("ر.ق", "QAR"), "BH": ("د.ب", "BHD"), "OM": ("ر.ع", "OMR"),
    "EG": ("ج.م", "EGP"),
}
# Interface/content languages (Arabic is the source language).
SUPPORTED_LANGUAGES = (
    ("ar", "Arabic"), ("en", "English"), ("ur", "Urdu"),
    ("hi", "Hindi"), ("bn", "Bengali"), ("fr", "French"),
)

# Crawler policy, aligned with the declared Content-Signal
# (ai-train=no, search=yes, ai-input=yes): search/retrieval/user-fetch
# agents may crawl public pages; model-training crawlers may not.
# Meta-ExternalAgent is Meta's training crawler (robots.txt cannot split
# its purposes, so ai-train=no governs and it is disallowed), while
# Meta-ExternalFetcher — the user-triggered retrieval fetcher — stays
# allowed. Likewise Google-Extended / Applebot-Extended are the training
# opt-out tokens; Googlebot / Applebot search crawling stays allowed.
RETRIEVAL_BOTS = (
    "Googlebot", "Bingbot", "Applebot", "DuckDuckBot", "DuckAssistBot",
    "OAI-SearchBot", "ChatGPT-User", "Claude-SearchBot", "Claude-User",
    "PerplexityBot", "Perplexity-User", "Amazonbot", "YouBot",
    "MistralAI-User", "Meta-ExternalFetcher",
)
TRAINING_BOTS = (
    "GPTBot", "ClaudeBot", "anthropic-ai", "Google-Extended",
    "Applebot-Extended", "CCBot", "Bytespider", "cohere-ai",
    "Meta-ExternalAgent",
)
# Account/app surfaces that must never be crawled (verified against the
# frontend route table). /search is the query space: results pages are
# not canonical content. Public hubs (/category, /city, /listing,
# /seller, /company, /auctions, /deals, /reels, /flights) stay allowed.
PRIVATE_ROUTES = (
    "/admin", "/api/", "/auth/", "/chat", "/profile", "/settings",
    "/wallet", "/notifications", "/post", "/my-listings",
    "/my-applications", "/my-cars", "/favorites", "/watchlist",
    "/price-alerts", "/offers", "/following", "/saved-searches",
    "/buy-requests", "/verify-seller", "/login", "/register",
    "/forgot-password", "/reset-password", "/verify-email", "/search",
    "/support", "/car-report", "/map",
)

_GEO_HEADERS = ("cf-ipcountry", "x-vercel-ip-country", "x-country-code",
                "x-appengine-country")


def hub_country(query_country=None, headers=None, cookie_country=None) -> str:
    """Resolve exactly one market for a category hub request."""
    for candidate in (query_country,
                      *[ (headers or {}).get(h) for h in _GEO_HEADERS ],
                      cookie_country):
        code = str(candidate or "").upper().strip()
        if code in SUPPORTED_COUNTRIES:
            return code
    return DEFAULT_HUB_COUNTRY


def price_mode_of(listing: dict) -> str:
    fields = _fields_of(listing)
    mode = str(fields.get("price_mode") or "").strip().lower()
    if mode in ("fixed", "negotiable", "on_request", "free"):
        return mode
    price = listing.get("price")
    try:
        number = float(price) if price is not None and str(price).strip() else None
    except (TypeError, ValueError, OverflowError):
        # float(10**400) raises OverflowError, not ValueError: a huge
        # stored int is not a price, never a 500 on a bot page.
        number = None
    if number is not None and math.isfinite(number) and number > 0:
        return "negotiable" if fields.get("negotiable") else "fixed"
    return "on_request"


_PERIOD_AR = {"monthly": "شهرياً", "annual": "سنوياً", "yearly": "سنوياً",
              "daily": "يومياً", "hourly": "بالساعة", "per_visit": "للزيارة",
              "per_task": "للمهمة", "per_m2": "للمتر المربع",
              "subscription": "اشتراك"}


def _num(value):
    # bool is an int subclass (True == 1) and inf/nan are not prices:
    # neither may feed a median, salary or share-card figure.
    if isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        # Huge int (10**400) overflows float() instead of failing
        # isfinite; treat it like inf/nan: not a usable figure.
        return None
    return number if math.isfinite(number) and number > 0 else None


def price_text_ar(listing: dict) -> str:
    fields = _fields_of(listing)
    category = listing.get("category")
    # Jobs/services: salary/rate text, never a sale price (Phase 4).
    if category == "jobs":
        low = (_num(fields.get("salary_min"))
               or _num(fields.get("expected_salary_min"))
               or _num(fields.get("expected_salary")))
        high = _num(fields.get("salary_max")) or _num(
            fields.get("expected_salary_max"))
        if not low and not high:
            return "يُحدد بعد المقابلة"
        currency = str(fields.get("salary_currency")
                       or listing.get("currency") or "ر.س")
        amount = low or high
        text = f"{amount:,.0f}"
        if low and high and high != low:
            text += f" – {high:,.0f}"
        period = _PERIOD_AR.get(str(fields.get("salary_period") or ""))
        return f"{text} {currency}" + (f" {period}" if period else "")
    if category == "services":
        rate = _num(listing.get("price")) or _num(fields.get("rate"))
        if not rate:
            return "حسب الطلب"
        currency = str(listing.get("currency") or "ر.س")
        period = _PERIOD_AR.get(str(fields.get("pricing_type") or ""))
        return f"يبدأ من {rate:,.0f} {currency}" + (
            f" {period}" if period else "")
    if is_auction_listing(listing):
        # A bid is not a sale price and an auction is never "free",
        # whatever price_mode a legacy row carries.
        bid = _num(listing.get("price"))
        if not bid:
            return "مزاد"
        currency = str(listing.get("currency") or "ر.س")
        return f"مزاد: {bid:,.0f} {currency}"
    mode = price_mode_of(listing)
    if mode == "free":
        return "مجاني"
    if mode == "on_request":
        return "السعر عند التواصل"
    price = listing.get("price")
    currency = str(listing.get("currency") or "ر.س")
    try:
        number = float(price)
    except (TypeError, ValueError, OverflowError):
        return "السعر عند التواصل"
    if not math.isfinite(number):
        return "السعر عند التواصل"
    text = f"{number:,.0f} {currency}" if number == int(number) else f"{number:,.2f} {currency}"
    return text + (" — قابل للتفاوض" if mode == "negotiable" else "")


def offer_schema(listing: dict, canonical: str,
                 availability: str = "https://schema.org/InStock"
                 ) -> Optional[dict]:
    """Honest Offer: free=0, on_request=None, else the real price.

    Auctions publish no Offer: the stored price is a starting/current
    bid, not a price a buyer can transact at (frontend parity)."""
    if is_auction_listing(listing):
        return None
    mode = price_mode_of(listing)
    if mode == "on_request":
        return None
    if mode == "free":
        price = 0
    else:
        try:
            price = float(listing.get("price"))
        except (TypeError, ValueError, OverflowError):
            return None
        if not math.isfinite(price) or price <= 0:
            # inf would otherwise emit invalid JSON ("price": Infinity)
            # into structured data.
            return None
    offer = {
        "@type": "Offer",
        "url": canonical,
        "priceCurrency": str(listing.get("currency_code") or "SAR"),
        "price": price,
        "availability": availability,
    }
    if listing.get("city"):
        offer["areaServed"] = {"@type": "Place", "name": str(listing["city"])}
    return offer


_EMPLOYMENT_TYPES = {
    "full_time": "FULL_TIME", "part_time": "PART_TIME",
    "contract": "CONTRACTOR", "temporary": "TEMPORARY",
    "internship": "INTERN", "freelance": "CONTRACTOR",
    "seasonal": "TEMPORARY", "volunteer": "VOLUNTEER",
    # legacy Arabic values stored before stable keys
    "دوام كامل": "FULL_TIME", "دوام جزئي": "PART_TIME", "عقد": "CONTRACTOR",
    "مؤقت": "TEMPORARY", "تدريب": "INTERN", "عمل حر / فريلانس": "CONTRACTOR",
    "موسمي": "TEMPORARY", "تطوع": "VOLUNTEER",
}
_SALARY_UNITS = {
    "monthly": "MONTH", "annual": "YEAR", "weekly": "WEEK",
    "daily": "DAY", "hourly": "HOUR",
    "شهري": "MONTH", "سنوي": "YEAR", "أسبوعي": "WEEK",
    "يومي": "DAY", "بالساعة": "HOUR",
}


def _num(value):
    # bool is an int subclass (True == 1) and inf/nan are not prices:
    # neither may feed a median, salary or share-card figure.
    if isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        # Huge int (10**400) overflows float() instead of failing
        # isfinite; treat it like inf/nan: not a usable figure.
        return None
    return number if math.isfinite(number) and number > 0 else None


def job_posting_schema(listing: dict, canonical: str, title: str,
                       description: str, language: str = "ar") -> dict:
    fields = _fields_of(listing)
    schema: dict = {
        "@context": "https://schema.org",
        "@type": "JobPosting",
        "@id": f"{canonical}#job",
        "title": str(fields.get("job_title") or title).strip(),
        "description": description,
        "url": canonical,
        "inLanguage": language,
        "hiringOrganization": {
            "@type": "Organization",
            "name": str(fields.get("company_name") or "الحراج بلس"),
        },
    }
    if listing.get("created_at"):
        schema["datePosted"] = str(listing["created_at"])[:10]
    valid_through = fields.get("application_deadline") or listing.get("expires_at")
    if valid_through:
        schema["validThrough"] = str(valid_through)[:10]
    employment = _EMPLOYMENT_TYPES.get(str(fields.get("employment_type") or "").strip())
    if employment:
        schema["employmentType"] = employment
    city = str(listing.get("city") or "").strip()
    country = str(listing.get("country_code") or "").upper()
    if str(fields.get("workplace_type") or "") == "remote":
        schema["jobLocationType"] = "TELECOMMUTE"
        if country in SUPPORTED_COUNTRIES:
            schema["applicantLocationRequirements"] = {
                "@type": "Country", "name": country}
    if city or country:
        address = {"@type": "PostalAddress"}
        if city:
            address["addressLocality"] = city
        if country in SUPPORTED_COUNTRIES:
            address["addressCountry"] = country
        schema["jobLocation"] = {"@type": "Place", "address": address}
    salary_min, salary_max = _num(fields.get("salary_min")), _num(fields.get("salary_max"))
    if salary_min or salary_max:
        value: dict = {"@type": "QuantitativeValue",
                       "unitText": _SALARY_UNITS.get(
                           str(fields.get("salary_period") or "monthly"), "MONTH")}
        if salary_min and salary_max and salary_min != salary_max:
            value["minValue"], value["maxValue"] = salary_min, salary_max
        else:
            value["value"] = salary_max or salary_min
        schema["baseSalary"] = {
            "@type": "MonetaryAmount",
            "currency": str(fields.get("salary_currency")
                            or listing.get("currency_code") or "SAR"),
            "value": value,
        }
    if fields.get("vacancies"):
        vacancies = _num(fields.get("vacancies"))
        if vacancies:
            schema["totalJobOpenings"] = int(vacancies)
    return schema


def vehicle_schema(listing: dict, canonical: str, title: str,
                   description: str, language: str = "ar") -> dict:
    fields = _fields_of(listing)
    schema: dict = {
        "@context": "https://schema.org",
        "@type": "Vehicle",
        "@id": f"{canonical}#vehicle",
        "name": title,
        "description": description,
        "url": canonical,
        "inLanguage": language,
    }
    brand = str(fields.get("brand") or fields.get("make") or "").strip()
    if brand and brand.lower() not in ("other", "unknown"):
        schema["brand"] = {"@type": "Brand", "name": brand}
    model = str(fields.get("model") or "").strip()
    if model and model.lower() not in ("other", "unknown"):
        schema["model"] = model
    year = _num(fields.get("year"))
    if year and 1900 <= year <= 2100:
        schema["vehicleModelDate"] = str(int(year))
        schema["modelDate"] = str(int(year))
    km = _num(fields.get("kilometers"))
    if km:
        schema["mileageFromOdometer"] = {
            "@type": "QuantitativeValue", "value": km, "unitCode": "KMT"}
    fuel = str(fields.get("fuel") or "").strip()
    if fuel:
        schema["fuelType"] = fuel
    transmission = str(fields.get("transmission") or "").strip()
    if transmission:
        schema["vehicleTransmission"] = transmission
    # vehicleIdentificationNumber never emitted: stored cf.vin is
    # masked (false structured data) and legacy full values must
    # not leak to bots (batch4 re-review).
    offer = offer_schema(listing, canonical)
    if offer:
        schema["offers"] = offer
    return schema


def real_estate_schema(listing: dict, canonical: str, title: str,
                       description: str, language: str = "ar") -> dict:
    fields = _fields_of(listing)
    schema: dict = {
        "@context": "https://schema.org",
        "@type": "RealEstateListing",
        "@id": f"{canonical}#realestate",
        "name": title,
        "description": description,
        "url": canonical,
        "inLanguage": language,
    }
    if listing.get("created_at"):
        schema["datePosted"] = str(listing["created_at"])[:10]
    about: dict = {"@type": "Accommodation"}
    rooms = _num(fields.get("rooms"))
    if rooms:
        about["numberOfRooms"] = int(rooms)
    bathrooms = _num(fields.get("bathrooms"))
    if bathrooms:
        about["numberOfBathroomsTotal"] = int(bathrooms)
    area = _num(fields.get("area_m2"))
    if area:
        about["floorSize"] = {"@type": "QuantitativeValue",
                              "value": area, "unitCode": "MTK"}
    city = str(listing.get("city") or "").strip()
    country = str(listing.get("country_code") or "").upper()
    if city or country:
        address = {"@type": "PostalAddress"}
        if city:
            address["addressLocality"] = city
        if listing.get("district"):
            address["addressRegion"] = str(listing["district"])
        if country in SUPPORTED_COUNTRIES:
            address["addressCountry"] = country
        about["address"] = address
    if listing.get("lat") is not None and listing.get("lng") is not None:
        about["geo"] = {"@type": "GeoCoordinates",
                        "latitude": listing["lat"], "longitude": listing["lng"]}
    schema["about"] = about
    offer = offer_schema(listing, canonical)
    if offer:
        # rent listings: price is the rent amount as published; schema.org
        # Offer price stays the stated figure (no invented period math).
        schema["offers"] = offer
    return schema


def listing_image_alt(listing: dict, context: str = "") -> str:
    """Descriptive alt text: title + place (+ landing context)."""
    title = str(listing.get("title") or "إعلان").strip()
    city = str(listing.get("city") or "").strip()
    parts = [title]
    if context and context not in title:
        parts.append(context)
    if city and city not in title:
        parts.append(city)
    return " — ".join(parts)


def _listing_items_html(listings: list, listing_url_of,
                        image_context: str = "",
                        lang: str = "ar") -> tuple[str, list]:
    shown, item_list = [], []
    for position, listing in enumerate(listings, start=1):
        url = listing_url_of(listing)
        if not url:
            continue
        title = str(listing.get("title") or "إعلان").strip()
        city = str(listing.get("city") or "").strip()
        image = next((str(raw).strip() for raw in listing.get("images") or []
                      if str(raw or "").strip().startswith(
                          ("https://", "http://"))), "")
        image_html = (
            f'<img src="{html_escape(image, quote=True)}" '
            f'alt="{html_escape(listing_image_alt(listing, image_context), quote=True)}" '
            f'loading="lazy" decoding="async" /> ' if image else "")
        shown.append(
            f'<li>{image_html}<a href="{html_escape(url, quote=True)}">'
            f'{html_escape(title, quote=True)}</a>'
            f' — {html_escape(price_text(listing, lang), quote=True)}'
            + (f' — {html_escape(city, quote=True)}' if city else "")
            + "</li>")
        item = {"@type": "ListItem", "position": position,
                "url": url, "name": title}
        if image:
            item["image"] = image
        item_list.append(item)
    return "".join(shown), item_list


# ---- Bot/agent HTML chrome i18n (POST90 audit 2أ-10) -----------------
# Listing bot HTML already renders six languages when a validated
# localisation exists; /compare is fully translated in seo_s5. The
# landing/city/gone builders below translate their chrome (brand,
# banners, templates) for ur/hi/bn/fr/en when ?lang= asks for it.
# Landing headings/capsules/prices are likewise generated per
# language (see capsule_text/model_heading/sector_heading below),
# so an indexable landing whose caller supplies a localised heading
# earns per-language canonical + hreflang; user-written listing
# titles and proper place names stay as published.
BOT_LANGUAGES = ("ar", "en", "ur", "hi", "bn", "fr")
_BOT_I18N = {
    "ar": {"brand": "الحراج بلس", "latest": "أحدث الإعلانات",
           "similar": "إعلانات مشابهة", "browse_instead": "تصفح بدلًا من ذلك",
           "listing": "إعلان",
           "ended_sold": "هذا الإعلان تم بيعه — لم يعد متاحًا للتواصل.",
           "ended": "هذا الإعلان منتهٍ — لم يعد متاحًا للتواصل.",
           "ended_removed": "انتهت فترة عرض هذا الإعلان وتمت إزالته من نتائج البحث.",
           "desc": "تصفح أحدث {heading} على الحراج بلس. عدد الإعلانات المتاحة حاليًا: {count}.",
           "count_line": "عدد الإعلانات العامة المتاحة: {count}",
           "city_listings": "إعلانات {city}", "cat_listings": "إعلانات {category}",
           "cat_in_city": "إعلانات {category} في {city}",
           "categories_in": "فئات في {city}", "other_cities": "مدن أخرى",
           "browse_also": "تصفح أيضًا",
           "all_cat_country": "كل إعلانات {category} في {country}",
           "all_city": "كل إعلانات {city}"},
    "en": {"brand": "Alhraj Plus", "latest": "Latest listings",
           "similar": "Similar listings", "browse_instead": "Browse instead",
           "listing": "Listing",
           "ended_sold": "This listing has been sold — it is no longer available to contact.",
           "ended": "This listing has ended — it is no longer available to contact.",
           "ended_removed": "This listing's display period ended and it was removed from search results.",
           "desc": "Browse the latest {heading} on Alhraj Plus. Listings currently available: {count}.",
           "count_line": "Public listings available: {count}",
           "city_listings": "Listings in {city}", "cat_listings": "{category} listings",
           "cat_in_city": "{category} listings in {city}",
           "categories_in": "Categories in {city}",
           "other_cities": "Other cities", "browse_also": "Browse also",
           "all_cat_country": "All {category} listings in {country}",
           "all_city": "All listings in {city}"},
    "ur": {"brand": "الحراج پلس", "latest": "تازہ ترین اشتہارات",
           "similar": "ملتے جلتے اشتہارات", "browse_instead": "اس کے بجائے دیکھیں",
           "listing": "اشتہار",
           "ended_sold": "یہ اشتہار فروخت ہو چکا ہے — اب رابطے کے لیے دستیاب نہیں۔",
           "ended": "یہ اشتہار ختم ہو چکا ہے — اب رابطے کے لیے دستیاب نہیں۔",
           "ended_removed": "اس اشتہار کی نمائش کی مدت ختم ہو گئی اور اسے تلاش کے نتائج سے ہٹا دیا گیا۔",
           "desc": "الحراج پلس پر تازہ ترین {heading} دیکھیں۔ اس وقت دستیاب اشتہارات: {count}۔",
           "count_line": "دستیاب عوامی اشتہارات: {count}",
           "city_listings": "{city} میں اشتہارات", "cat_listings": "{category} کے اشتہارات",
           "cat_in_city": "{city} میں {category} کے اشتہارات",
           "categories_in": "{city} میں زمرے", "other_cities": "دوسرے شہر",
           "browse_also": "یہ بھی دیکھیں",
           "all_cat_country": "{country} میں {category} کے تمام اشتہارات",
           "all_city": "{city} کے تمام اشتہارات"},
    "hi": {"brand": "Alhraj Plus", "latest": "नवीनतम विज्ञापन",
           "similar": "मिलते-जुलते विज्ञापन", "browse_instead": "इसके बजाय देखें",
           "listing": "विज्ञापन",
           "ended_sold": "यह विज्ञापन बिक चुका है — अब संपर्क के लिए उपलब्ध नहीं है।",
           "ended": "यह विज्ञापन समाप्त हो चुका है — अब संपर्क के लिए उपलब्ध नहीं है।",
           "ended_removed": "इस विज्ञापन की प्रदर्शन अवधि समाप्त हो गई और इसे खोज परिणामों से हटा दिया गया।",
           "desc": "Alhraj Plus पर नवीनतम {heading} देखें। वर्तमान में उपलब्ध विज्ञापन: {count}।",
           "count_line": "उपलब्ध सार्वजनिक विज्ञापन: {count}",
           "city_listings": "{city} में विज्ञापन", "cat_listings": "{category} विज्ञापन",
           "cat_in_city": "{city} में {category} विज्ञापन",
           "categories_in": "{city} में श्रेणियाँ",
           "other_cities": "अन्य शहर", "browse_also": "यह भी देखें",
           "all_cat_country": "{country} में सभी {category} विज्ञापन",
           "all_city": "{city} के सभी विज्ञापन"},
    "bn": {"brand": "Alhraj Plus", "latest": "সর্বশেষ বিজ্ঞাপন",
           "similar": "একই ধরনের বিজ্ঞাপন", "browse_instead": "এর বদলে দেখুন",
           "listing": "বিজ্ঞাপন",
           "ended_sold": "এই বিজ্ঞাপনটি বিক্রি হয়ে গেছে — এখন আর যোগাযোগের জন্য উপলব্ধ নয়।",
           "ended": "এই বিজ্ঞাপনটি শেষ হয়ে গেছে — এখন আর যোগাযোগের জন্য উপলব্ধ নয়।",
           "ended_removed": "এই বিজ্ঞাপনের প্রদর্শনের মেয়াদ শেষ হয়েছে এবং অনুসন্ধানের ফলাফল থেকে সরিয়ে দেওয়া হয়েছে।",
           "desc": "Alhraj Plus-এ সর্বশেষ {heading} দেখুন। বর্তমানে উপলব্ধ বিজ্ঞাপন: {count}।",
           "count_line": "উপলব্ধ প্রকাশ্য বিজ্ঞাপন: {count}",
           "city_listings": "{city}-এ বিজ্ঞাপন", "cat_listings": "{category} বিজ্ঞাপন",
           "cat_in_city": "{city}-এ {category} বিজ্ঞাপন",
           "categories_in": "{city}-এ বিভাগ", "other_cities": "অন্যান্য শহর",
           "browse_also": "আরও দেখুন",
           "all_cat_country": "{country}-এ সব {category} বিজ্ঞাপন",
           "all_city": "{city}-এর সব বিজ্ঞাপন"},
    "fr": {"brand": "Alhraj Plus", "latest": "Dernières annonces",
           "similar": "Annonces similaires",
           "browse_instead": "Parcourir à la place", "listing": "Annonce",
           "ended_sold": "Cette annonce a été vendue — elle n'est plus disponible pour contact.",
           "ended": "Cette annonce est terminée — elle n'est plus disponible pour contact.",
           "ended_removed": "La période d'affichage de cette annonce est terminée et elle a été retirée des résultats de recherche.",
           "desc": "Parcourez les dernières annonces {heading} sur Alhraj Plus. Annonces actuellement disponibles : {count}.",
           "count_line": "Annonces publiques disponibles : {count}",
           "city_listings": "Annonces à {city}", "cat_listings": "Annonces {category}",
           "cat_in_city": "Annonces {category} à {city}",
           "categories_in": "Catégories à {city}",
           "other_cities": "Autres villes", "browse_also": "Parcourir aussi",
           "all_cat_country": "Toutes les annonces {category} en {country}",
           "all_city": "Toutes les annonces à {city}"},
}


def bot_lang(lang) -> str:
    code = str(lang or "ar").strip().lower()[:2]
    return code if code in BOT_LANGUAGES else "ar"


def bot_strings(lang) -> dict:
    return _BOT_I18N[bot_lang(lang)]


def bot_dir(lang) -> str:
    return "rtl" if bot_lang(lang) in ("ar", "ur") else "ltr"


def city_seo_html(site: str, node: dict, count: int, listings: list,
                  listing_url_of, category: Optional[dict] = None,
                  category_links: Optional[list] = None,
                  sibling_links: Optional[list] = None,
                  capsule: Optional[dict] = None,
                  distinct_sellers: Optional[int] = None,
                  link_blocks: Optional[list] = None,
                  lang: str = "ar") -> str:
    """City (or city+category) landing document for crawlers/agents.

    S3: gated by landing_gate (city >=10, city-category >=8, distinct
    sellers, fact capsule) via the shared landing builder, which also
    emits image alt text, ItemList and reciprocal-self hreflang
    (ar + x-default: a city page has no other-country equivalent).
    """
    site = str(site or "").rstrip("/")
    lang = bot_lang(lang)
    t = bot_strings(lang)
    city_name = str(node.get("name_ar") or node.get("id") or "").strip()
    city_display = (city_name if lang == "ar" else
                    str(node.get("name_en") or city_name).strip())
    country = str(node.get("country_code") or node.get("country") or "").upper()
    country_name = COUNTRY_NAMES_AR.get(country, "")
    node_id = str(node.get("id") or "")
    city_path = f"/city/{quote(node_id, safe='-._~')}"
    if category:
        category_name = str(category.get("name_ar") or category.get("key") or "")
        category_display = (category_name if lang == "ar" else
                            str(_tx.category_label(
                                category.get("key"), lang, country)
                                if category.get("key") else
                                category.get("name_en")
                                or category_name).strip())
        heading = t["cat_in_city"].format(
            category=category_display, city=city_display)
        canonical_path = (f"{city_path}/"
                          f"{quote(str(category.get('key') or ''), safe='-._~')}")
        page_type = "city-category"
    else:
        category_name = ""
        category_display = ""
        heading = t["city_listings"].format(city=city_display)
        canonical_path = city_path
        page_type = "city"
    blocks = list(link_blocks or [])
    if category_links:
        blocks.append((t["categories_in"].format(city=city_display),
                       category_links))
    if sibling_links:
        blocks.append((t["other_cities"], sibling_links))
    if category:
        hub_url = (f"{site}/category/"
                   f"{quote(str(category.get('key') or ''), safe='-._~')}"
                   f"?country_code={country}")
        blocks.append((t["browse_also"], [
            (t["all_cat_country"].format(
                category=category_display,
                country=country_name if lang == "ar"
                else country_name_i18n(country, lang)),
             hub_url),
            (t["all_city"].format(city=city_display), site + city_path),
        ]))
    breadcrumb = [(t["brand"], f"{site}/"),
                  (t["city_listings"].format(city=city_display),
                   site + city_path)]
    if category:
        breadcrumb.append((heading, site + canonical_path))
    about = {"@type": "City", "name": city_name,
             **({"containedInPlace": {"@type": "Country", "name": country}}
                if country in SUPPORTED_COUNTRIES else {})}
    return landing_seo_html(
        site, page_type=page_type, heading=heading,
        canonical_path=canonical_path, country=country, count=count,
        listings=listings, listing_url_of=listing_url_of,
        capsule=capsule, distinct_sellers=distinct_sellers,
        link_blocks=blocks, breadcrumb=breadcrumb, about=about,
        lang=lang, localized=True, capsule_place=city_display)


def city_agent_markdown(site: str, node: dict, count: int, listings: list,
                        listing_url_of, category: Optional[dict] = None,
                        capsule: Optional[dict] = None,
                        link_blocks: Optional[list] = None,
                        lang: str = "ar") -> str:
    lang = bot_lang(lang)
    t = bot_strings(lang)
    city_name = str(node.get("name_ar") or node.get("id") or "").strip()
    city_display = (city_name if lang == "ar" else
                    str(node.get("name_en") or city_name).strip())
    node_id = str(node.get("id") or "")
    if category:
        category_display = (
            str(category.get("name_ar") or category.get("key"))
            if lang == "ar" else str(_tx.category_label(
                category.get("key"), lang,
                node.get("country_code")) or category.get("key")))
        heading = t["cat_in_city"].format(
            category=category_display, city=city_display)
        canonical_path = f"/city/{node_id}/{category.get('key')}"
    else:
        heading = t["city_listings"].format(city=city_display)
        canonical_path = f"/city/{node_id}"
    return landing_agent_markdown(
        site, heading=heading, canonical_path=canonical_path,
        count=count, listings=listings, listing_url_of=listing_url_of,
        capsule=capsule, link_blocks=link_blocks, lang=lang,
        capsule_place=city_display)


# ---- site identity schema (Organization + WebSite) ---------------------
# Brand is the current الحراج بلس; domain/name are not final, so every URL
# derives from the configured site origin and no sameAs/social profiles
# are claimed (none are verified).
def site_schema(site: str) -> list:
    site = str(site or "").rstrip("/")
    organization = {
        "@context": "https://schema.org",
        "@type": "Organization",
        "@id": f"{site}/#organization",
        "name": "الحراج بلس",
        "alternateName": "Haraj Plus",
        "url": f"{site}/",
        "logo": f"{site}/logo-haraj-512.png",
        "areaServed": [
            {"@type": "Country", "name": COUNTRY_NAMES_EN[cc],
             "identifier": cc}
            for cc in SUPPORTED_COUNTRIES
        ],
        "contactPoint": {
            "@type": "ContactPoint",
            "contactType": "customer support",
            "url": f"{site}/contact",
            "availableLanguage": [code for code, _ in SUPPORTED_LANGUAGES],
        },
    }
    website = {
        "@context": "https://schema.org",
        "@type": "WebSite",
        "@id": f"{site}/#website",
        "name": "الحراج بلس",
        "alternateName": "Haraj Plus",
        "url": f"{site}/",
        "inLanguage": [code for code, _ in SUPPORTED_LANGUAGES],
        "publisher": {"@id": f"{site}/#organization"},
        # No SearchAction: Google retired the sitelinks search box
        # (Nov 2024) and /search is robots-disallowed query space, so
        # advertising it as a crawlable action target was contradictory.
    }
    return [organization, website]


def publisher_ref(site: str) -> dict:
    return {"@id": f"{str(site or '').rstrip('/')}/#organization"}


def website_ref(site: str) -> dict:
    return {"@id": f"{str(site or '').rstrip('/')}/#website"}


# ---- listing lifecycle (indexing state) --------------------------------
ENDED_STATUSES = ("expired", "sold", "ended")
ENDED_GRACE_DAYS = 30


def _parse_dt(value) -> Optional[datetime]:
    if isinstance(value, datetime):
        parsed = value
    elif isinstance(value, str) and value.strip():
        try:
            parsed = datetime.fromisoformat(
                value.strip().replace("Z", "+00:00"))
        except ValueError:
            return None
    else:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed


def is_auction_listing(listing: dict) -> bool:
    fields = _fields_of(listing)
    return (str(listing.get("listing_format") or "").strip().lower()
            == "auction"
            or str(listing.get("category") or "").strip().lower()
            == "auctions"
            or fields.get("is_auction") in (True, "yes", "true", 1))


def auction_ended_at(listing: dict) -> Optional[datetime]:
    """Auction closing moment from current + legacy fields, if any."""
    if not is_auction_listing(listing):
        return None
    fields = _fields_of(listing)
    meta = listing.get("auction_meta") if isinstance(listing.get("auction_meta"), dict) else {}
    for raw in (listing.get("auction_end_at"), listing.get("end_time"),
                listing.get("closes_at"), fields.get("end_time"),
                meta.get("end_time"), fields.get("auction_end_at"),
                fields.get("end_date")):
        parsed = _parse_dt(raw)
        if parsed:
            # Legacy date-only end_date means end of that day (parity
            # with server._auction_end_datetime), not midnight.
            if isinstance(raw, str) and len(raw.strip()) == 10:
                parsed = parsed.replace(hour=23, minute=59, second=59)
            return parsed
    return None


def listing_ended_at(listing: dict,
                     now: Optional[datetime] = None) -> Optional[datetime]:
    """When the listing stopped being live, from the most specific stamp.

    mark-sold writes sold_at (not ended_at/updated_at), auction/expiry
    paths write ended_at, expiry also has expires_at; updated_at is the
    last-resort proxy for legacy rows.
    """
    moment = now or datetime.now(timezone.utc)
    candidates = [_parse_dt(listing.get(key)) for key in
                  ("ended_at", "sold_at")]
    candidates.append(auction_ended_at(listing))
    candidates += [_parse_dt(listing.get(key)) for key in
                   ("expires_at", "updated_at")]
    for parsed in candidates:
        # A future stamp cannot be when the listing ended (legacy sold
        # rows carry a still-future expires_at): skipping it lets the
        # updated_at proxy date the ending instead of granting grace
        # until expiry + ENDED_GRACE_DAYS.
        if parsed and parsed <= moment:
            return parsed
    return None


def listing_lifecycle_state(listing: dict,
                            now: Optional[datetime] = None) -> str:
    """Indexing state: active | ended_grace | ended_gone | non_public.

    active        -> 200, indexable.
    ended_grace   -> expired/sold/ended within ENDED_GRACE_DAYS of ending:
                     200 noindex,follow with an honest ended banner and
                     similar-listing links (no soft-404, no ghost ad).
    ended_gone    -> past grace: 410 for bots/agents, SPA shell for
                     humans.
    non_public    -> paused/pending/rejected/deleted/unknown: never
                     public (404). Moderation/demo/test exclusion is
                     enforced by the caller's public filter, not here.
    An active row whose expires_at already passed counts as ended even
    before the lifecycle sweep flips its status.
    """
    status = str(listing.get("status") or "").strip().lower()
    moment = now or datetime.now(timezone.utc)
    if status == "active":
        ends = [stamp for stamp in (_parse_dt(listing.get("expires_at")),
                                    auction_ended_at(listing)) if stamp]
        past = [stamp for stamp in ends if stamp <= moment]
        if not past:
            return "active"
        ended = min(past)
    elif status in ENDED_STATUSES:
        ended = listing_ended_at(listing, moment)
        if ended is None:
            # No stamp to prove age: keep the honest grace page rather
            # than 410-ing a possibly fresh ending.
            return "ended_grace"
    else:
        return "non_public"
    if moment - ended <= timedelta(days=ENDED_GRACE_DAYS):
        return "ended_grace"
    return "ended_gone"


def ended_banner_ar(listing: dict) -> str:
    return ended_banner(listing, "ar")


def ended_banner(listing: dict, lang: str = "ar") -> str:
    t = bot_strings(lang)
    status = str(listing.get("status") or "").strip().lower()
    return t["ended_sold"] if status == "sold" else t["ended"]


def apply_ended_schema(schema: dict, listing: dict, canonical: str,
                       now: Optional[datetime] = None) -> dict:
    """Make structured data honest for an ended listing, in place.

    Offers become SoldOut (sold) / OutOfStock (expired/ended); a listing
    with no priced Offer still gets an availability-only Offer (never an
    invented price). JobPosting validThrough is clamped to the real end
    date when known, and dropped rather than faked when it is not.
    """
    status = str(listing.get("status") or "").strip().lower()
    availability = ("https://schema.org/SoldOut" if status == "sold"
                    else "https://schema.org/OutOfStock")
    if schema.get("@type") == "JobPosting":
        ended = listing_ended_at(listing, now)
        if ended:
            # Full timestamp: the real end moment, already in the past
            # (a bare date could still read as "valid today").
            schema["validThrough"] = ended.isoformat()
        else:
            schema.pop("validThrough", None)
        deadline = str(_fields_of(listing).get(
            "application_deadline") or "").strip()
        if deadline and isinstance(schema.get("additionalProperty"), list):
            schema["additionalProperty"] = [
                prop for prop in schema["additionalProperty"]
                if str(prop.get("value") or "").strip() != deadline]
        return schema
    offer = schema.get("offers")
    if isinstance(offer, dict):
        offer["availability"] = availability
    else:
        schema["offers"] = {"@type": "Offer", "url": canonical,
                            "availability": availability}
    return schema


def similar_listings_html(listings: list, listing_url_of,
                          lang: str = "ar") -> str:
    if not listings:
        return ""
    shown, _ = _listing_items_html(listings, listing_url_of)
    if not shown:
        return ""
    heading = bot_strings(lang)["similar"]
    return f"<h2>{html_escape(heading, quote=True)}</h2><ul>{shown}</ul>"


def similar_listings_markdown(listings: list, listing_url_of) -> list:
    lines = []
    for listing in listings or []:
        url = listing_url_of(listing)
        if url:
            lines.append(
                f"- [{str(listing.get('title') or 'إعلان').strip()}]"
                f"({url}) — {price_text_ar(listing)}")
    if not lines:
        return []
    return ["", "## إعلانات مشابهة", "", *lines]


def listing_gone_html(site: str, listing: dict, similar: list,
                      listing_url_of, category_label: str = "",
                      category_url: str = "", city_label: str = "",
                      city_url: str = "", lang: str = "ar") -> str:
    """Structured 410 document: what ended, and where to go instead."""
    site = str(site or "").rstrip("/")
    lang = bot_lang(lang)
    t = bot_strings(lang)
    title = str(listing.get("title") or t["listing"]).strip()[:200]
    banner = ended_banner(listing, lang)
    links = []
    if category_url:
        links.append(
            f'<li><a href="{html_escape(category_url, quote=True)}">'
            f'{html_escape(t["cat_listings"].format(category=category_label or t["listing"]), quote=True)}'
            f'</a></li>')
    if city_url:
        links.append(
            f'<li><a href="{html_escape(city_url, quote=True)}">'
            f'{html_escape(t["city_listings"].format(city=city_label or t["listing"]), quote=True)}'
            f'</a></li>')
    links_block = (f"<h2>{html_escape(t['browse_instead'], quote=True)}</h2>"
                   f"<ul>{''.join(links)}</ul>" if links else "")
    return f'''<!doctype html>
<html lang="{lang}" dir="{bot_dir(lang)}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, follow" />
<title>{html_escape(title, quote=True)} | {html_escape(t["brand"], quote=True)}</title>
</head>
<body>
<main>
<nav aria-label="Breadcrumb"><a href="{html_escape(site + '/', quote=True)}">{html_escape(t["brand"], quote=True)}</a> › <span>{html_escape(title, quote=True)}</span></nav>
<h1>{html_escape(title, quote=True)}</h1>
<p><strong>{html_escape(banner, quote=True)}</strong></p>
<p>{html_escape(t["ended_removed"], quote=True)}</p>
{links_block}
{similar_listings_html(similar or [], listing_url_of, lang=lang)}
</main>
</body>
</html>'''


# ---- robots.txt ---------------------------------------------------------
def _robots_group(agent: str, rules: list) -> str:
    return "\n".join([f"User-agent: {agent}", *rules])


def default_robots_txt(site: str) -> str:
    site = str(site or "").rstrip("/")
    private = [f"Disallow: {path}" for path in PRIVATE_ROUTES]
    parts = [
        "# Content Signals express the publisher's preferences for "
        "public content.",
        "# Search and retrieval/grounding are allowed; model training "
        "is not.",
        _robots_group("*", [
            "Content-Signal: ai-train=no, search=yes, ai-input=yes",
            "Allow: /", *private]),
        "",
        "# AI search, retrieval and user-fetch agents: public pages are "
        "crawlable,",
        "# private/account routes stay disallowed in every group "
        "(a specific",
        "# group replaces the wildcard group for that agent).",
    ]
    for bot in RETRIEVAL_BOTS:
        parts.append(_robots_group(bot, ["Allow: /", *private]))
    parts += [
        "",
        "# Model-training crawlers: disallowed, matching "
        "ai-train=no above.",
        "# Meta-ExternalAgent is Meta's training crawler; the "
        "user-triggered",
        "# Meta-ExternalFetcher above stays allowed for retrieval.",
    ]
    for bot in TRAINING_BOTS:
        parts.append(_robots_group(bot, ["Disallow: /"]))
    parts += ["", f"Sitemap: {site}/sitemap.xml",
              f"Agentmap: {site}/.well-known/ai-catalog.json", ""]
    return "\n".join(parts)


def _robots_groups(text: str) -> list:
    """Parse (agents, rules) groups; rules are (directive, value)."""
    groups, agents, rules = [], [], []

    def flush():
        if agents:
            groups.append((list(agents), list(rules)))

    for raw in str(text or "").splitlines():
        line = raw.split("#", 1)[0].strip()
        if not line or ":" not in line:
            continue
        directive, _, value = line.partition(":")
        directive, value = directive.strip().lower(), value.strip()
        if directive == "user-agent":
            if rules:
                flush()
                agents, rules = [], []
            agents.append(value)
        elif directive in ("allow", "disallow", "crawl-delay",
                           "content-signal"):
            rules.append((directive, value))
    flush()
    return groups


def _allow_overlaps_private(pattern: str) -> bool:
    """True when an Allow pattern could match a private route.

    Robots matching is longest-pattern-wins (Allow wins ties), so an
    admin-supplied ``Allow: /admin`` or ``Allow: /profile/public``
    would silently re-open a private surface despite the merged
    Disallow lines. Any Allow that is a prefix of, extends, or
    wildcard-matches a private route is stripped on normalization;
    ``Allow: /`` (the public root) is the only broad allow kept.
    """
    pat = str(pattern or "").strip()
    if not pat or pat == "/":
        return False
    if not pat.startswith("/"):
        return True
    core = pat.rstrip("$")
    for private in PRIVATE_ROUTES:
        if core.startswith(private) or private.startswith(
                core.rstrip("*")):
            return True
        if "*" in core:
            regex = "^" + re.escape(core).replace(r"\*", ".*") + "$"
            if re.match(regex, private) or re.match(
                    regex, private + "/x"):
                return True
    return False


def validate_custom_robots(custom: str, site: str) -> Optional[str]:
    """Enforce the private + AI policy on an admin-supplied robots.txt.

    Returns the normalized document, or None when it must be rejected in
    favour of the generated default. A custom file must explicitly
    disallow /admin and name at least one retrieval bot, and must not
    allow any training crawler. The document is re-emitted with the
    private-route disallows merged into every group (a bot-specific
    group replaces the wildcard group for that agent, so a wildcard-only
    disallow would still let a named retrieval bot into /admin), every
    training bot disallowed, Allow rules that could re-open a private
    route stripped (longest-match/tie rules would otherwise defeat the
    Disallows), the Content-Signal forced to the declared policy, and
    our own Sitemap/Agentmap lines appended (a custom file can neither
    redirect the sitemap elsewhere nor suppress the Agentmap) — a
    custom file can never widen access beyond the declared policy.
    """
    if not custom or not str(custom).strip():
        return None
    site = str(site or "").rstrip("/")
    groups = _robots_groups(custom)
    agents_seen = {agent.lower() for agents, _ in groups for agent in agents}
    admin_blocked = any(
        directive == "disallow" and value.rstrip("/") == "/admin"
        for _, rules in groups for directive, value in rules)
    if not admin_blocked:
        return None
    retrieval = {bot.lower() for bot in RETRIEVAL_BOTS}
    training = {bot.lower() for bot in TRAINING_BOTS}
    if not agents_seen & retrieval:
        return None
    for agents, rules in groups:
        lowered = {agent.lower() for agent in agents}
        # A group naming ONLY training crawlers may not allow anything.
        # Mixed groups are split below instead of rejected, so a stray
        # "User-agent: * / GPTBot" group cannot block the whole site.
        if lowered and lowered <= training:
            if any(d == "allow" for d, _ in rules):
                return None
    # Split mixed groups: training agents get their own Disallow group,
    # the remaining agents keep the (sanitized) rules.
    split_groups = []
    for agents, rules in groups:
        keep = [a for a in agents if a.lower() not in training]
        drop = [a for a in agents if a.lower() in training]
        if keep:
            split_groups.append((keep, rules))
        if drop:
            split_groups.append((drop, [("disallow", "/")]))
    # Merge duplicate-agent groups, preserving first-seen order.
    merged, order = {}, []
    for agents, rules in split_groups:
        key = tuple(agent.lower() for agent in agents)
        if key not in merged:
            merged[key] = (list(agents), [])
            order.append(key)
        for rule in rules:
            if rule not in merged[key][1]:
                merged[key][1].append(rule)
    if ("*",) not in merged:
        merged[("*",)] = (["*"], [("allow", "/")])
        order.insert(0, ("*",))
    parts = []
    for key in order:
        agents, rules = merged[key]
        if set(key) & training:
            rules = [("disallow", "/")]
        else:
            rules = [(d, v) for d, v in rules
                     if d != "content-signal"
                     and not (d == "allow"
                              and _allow_overlaps_private(v))]
            disallowed = {value for d, value in rules if d == "disallow"}
            rules = rules + [("disallow", path) for path in PRIVATE_ROUTES
                             if path not in disallowed]
            if "*" in key:
                rules.insert(0, ("content-signal",
                                 "ai-train=no, search=yes, ai-input=yes"))
        lines = [f"User-agent: {agent}" for agent in agents]
        lines += [f"{d.replace('-', ' ').title().replace(' ', '-')}: {v}"
                  if d in ("crawl-delay", "content-signal")
                  else f"{d.title()}: {v}" for d, v in rules]
        parts.append("\n".join(lines))
    for bot in TRAINING_BOTS:
        if bot.lower() not in agents_seen:
            parts.append(_robots_group(bot, ["Disallow: /"]))
    text = "\n\n".join(parts) + "\n"
    text += f"\nSitemap: {site}/sitemap.xml\n"
    text += f"Agentmap: {site}/.well-known/ai-catalog.json\n"
    return text


# ---- S4 AI crawler policy audit + access-log evidence -------------------
# Retrieval/search/user-fetch crawlers must reach public pages or the
# site is absent from AI answers; training crawlers are disallowed
# under the current ai-train=no stance. The training decision is the
# owner's (plan S0/S4): flipping it means changing TRAINING_BOTS, the
# Content-Signal and validate_custom_robots together — an admin
# robots.txt edit alone cannot widen access (by design, S1).
def _robots_allows(groups: list, bot: str, path: str) -> Optional[bool]:
    """Longest-match Allow/Disallow verdict for bot+path.

    A bot-specific group replaces the wildcard group. Returns None
    when no group matches the bot at all.
    """
    bot = bot.lower()
    specific = [rules for agents, rules in groups
                if bot in {a.lower() for a in agents}]
    wildcard = [rules for agents, rules in groups
                if "*" in agents]
    chosen = specific or wildcard
    if not chosen:
        return None
    best_len, verdict = -1, True
    for rules in chosen:
        for directive, pattern in rules:
            if directive not in ("allow", "disallow") or not pattern:
                continue
            core = pattern.rstrip("$")
            regex = "^" + re.escape(core).replace(r"\*", ".*")
            if pattern.endswith("$"):
                regex += "$"
            if re.match(regex, path):
                # Longest pattern wins; Allow wins ties.
                if len(pattern) > best_len or (
                        len(pattern) == best_len
                        and directive == "allow"):
                    best_len, verdict = len(pattern), \
                        directive == "allow"
    return verdict


def audit_robots_policy(text: str) -> dict:
    """Verify a robots.txt against the retrieval/training policy.

    For every known bot: may it fetch a public page (/) and a
    private route (/admin)? Retrieval bots must be allowed public
    and blocked private; training bots must be blocked public.
    Returns {ok, retrieval: {bot: {...}}, training: {...},
    problems: [...]}. Pure — run against the generated default, an
    admin-supplied file, or a fetched live copy.
    """
    groups = _robots_groups(text)
    report = {"ok": True, "retrieval": {}, "training": {},
              "problems": []}
    # Content-Signal must state the declared policy; a file that
    # disallows training bots but signals ai-train=yes is a policy
    # contradiction an audit must not pass (S4 closure defect: only
    # /admin was probed, so Allow: /chat + ai-train=yes passed).
    signals = [value.lower() for _agents, rules in groups
               for directive, value in rules
               if directive == "content-signal"]
    if not any("ai-train=no" in value for value in signals):
        report["problems"].append(
            "Content-Signal ai-train=no missing")
    if any("ai-train=yes" in value for value in signals):
        report["problems"].append(
            "Content-Signal ai-train=yes contradicts ai-train=no policy")
    if not re.search(r"(?im)^sitemap:\s*\S+/sitemap\.xml\s*$",
                     str(text or "")):
        report["problems"].append("Sitemap: line missing")
    # The wildcard group governs every unnamed bot; audit it too, or
    # an Allow: /chat there passes while named bots stay clean.
    for bot in ("*",) + RETRIEVAL_BOTS:
        public = _robots_allows(groups, bot, "/listing/example")
        # Probe every private route, not just /admin.
        open_private = [
            route for route in PRIVATE_ROUTES
            if _robots_allows(
                groups, bot,
                route + "x" if route.endswith("/") else route)
            is not False]
        private = not open_private
        report["retrieval"][bot] = {
            "public_allowed": public, "private_allowed": not private,
            "open_private_routes": open_private}
        if public is not True:
            report["problems"].append(
                f"retrieval bot {bot} cannot fetch public pages")
        if open_private:
            report["problems"].append(
                f"retrieval bot {bot} can fetch private routes "
                f"{open_private}")
    for bot in TRAINING_BOTS:
        public = _robots_allows(groups, bot, "/listing/example")
        report["training"][bot] = {"public_allowed": public}
        if public is not False:
            report["problems"].append(
                f"training bot {bot} can fetch public pages "
                f"(ai-train=no violated)")
    report["ok"] = not report["problems"]
    return report


# User-agent tokens -> (canonical bot, class). Retrieval tokens are
# checked before training ones where names overlap (Claude-SearchBot
# vs ClaudeBot, Meta-ExternalFetcher vs Meta-ExternalAgent).
_UA_TOKENS = (
    [(bot, "retrieval") for bot in RETRIEVAL_BOTS]
    + [(bot, "training") for bot in TRAINING_BOTS]
    + [("YandexBot", "search"), ("Baiduspider", "search"),
       ("facebookexternalhit", "social"), ("Twitterbot", "social"),
       ("WhatsApp", "social"), ("TelegramBot", "social")]
)


def classify_user_agent(user_agent: str):
    """(bot, class) for a UA string, or (None, None).

    Longest token wins: Applebot-Extended (training) contains
    Applebot (retrieval) as a substring, and Claude-SearchBot /
    Meta-ExternalFetcher must not collapse into their training
    siblings. First-match order classified Applebot-Extended as
    retrieval (S4 closure defect)."""
    ua = str(user_agent or "").lower()
    best = (None, None)
    for bot, kind in _UA_TOKENS:
        if bot.lower() in ua and len(bot) > len(best[0] or ""):
            best = (bot, kind)
    return best


_LOG_COMBINED = re.compile(
    r'"(?P<method>[A-Z]+) (?P<path>\S+)[^"]*" '
    r'(?P<status>\d{3}) \S+ "[^"]*" "(?P<ua>[^"]*)"')
_LOG_TS = re.compile(r"\[(\d{2}/[A-Za-z]{3}/\d{4}:[^\]]+)\]")


def parse_access_log_line(line: str) -> Optional[dict]:
    """One access-log line -> {path, status, user_agent, ts}.

    Accepts nginx/Apache combined format and JSON lines (Cloudflare /
    structured nginx) with common key spellings. Unparseable lines
    return None (counted by the summarizer, never guessed).
    """
    text = str(line or "").strip()
    if not text:
        return None
    if text.startswith("{"):
        try:
            row = json.loads(text)
        except ValueError:
            return None
        if not isinstance(row, dict):
            return None
        ua = next((row[k] for k in (
            "user_agent", "userAgent", "ua", "http_user_agent",
            "ClientRequestUserAgent") if row.get(k)), "")
        path = next((row[k] for k in (
            "path", "uri", "url", "request_uri",
            "ClientRequestURI") if row.get(k)), "")
        status = next((row[k] for k in (
            "status", "status_code", "EdgeResponseStatus")
            if row.get(k) is not None), None)
        ts = next((row[k] for k in (
            "timestamp", "time", "ts", "@timestamp", "EdgeStartTimestamp")
            if row.get(k)), "")
        if not ua and not path:
            return None
        try:
            status = int(status) if status is not None else None
        except (TypeError, ValueError):
            status = None
        return {"path": str(path), "status": status,
                "user_agent": str(ua), "ts": str(ts)}
    match = _LOG_COMBINED.search(text)
    if not match:
        return None
    ts_match = _LOG_TS.search(text)
    return {"path": match.group("path"),
            "status": int(match.group("status")),
            "user_agent": match.group("ua"),
            "ts": ts_match.group(1) if ts_match else ""}


def _log_ts_key(ts: str):
    """Sortable key for ISO or combined-log timestamps.

    Lexicographic compare orders combined-format stamps wrongly
    (``02/Jan`` < ``10/Dec``); unparseable stamps sort by string
    after parseable ones rather than crashing the summary."""
    text = str(ts or "").strip()
    parsed = _parse_dt(text)
    if parsed is not None:
        return (0, parsed.timestamp(), "")
    for fmt in ("%d/%b/%Y:%H:%M:%S %z", "%d/%b/%Y:%H:%M:%S"):
        try:
            return (0, datetime.strptime(text, fmt).timestamp(), "")
        except ValueError:
            continue
    return (1, 0.0, text)


def summarize_crawler_logs(lines) -> dict:
    """Retrieval-crawler reach evidence from access-log lines.

    Live logs are owner-side (hosting/CDN), so this is the checker
    the owner runs on an export: per-bot hits, status breakdown,
    robots.txt fetches, first/last seen, and — the S4 acceptance
    signal — which retrieval bots never reached the origin at all
    (WAF/robots misconfiguration shows up as zero, not as an error).
    Training-bot hits on non-robots paths are flagged: robots.txt
    is advisory, so their presence is evidence to review, and a 200
    means content was served despite ai-train=no.
    """
    bots = {}
    total = parsed = 0
    for line in lines or []:
        total += 1
        row = parse_access_log_line(line)
        if row is None:
            continue
        parsed += 1
        bot, kind = classify_user_agent(row["user_agent"])
        if not bot:
            continue
        entry = bots.setdefault(bot, {
            "class": kind, "hits": 0, "statuses": {},
            "robots_hits": 0, "paths": set(),
            "first_seen": "", "last_seen": "",
            "_first_key": None, "_last_key": None,
            "_served_200": 0})
        entry["hits"] += 1
        status = row["status"]
        if status is not None:
            entry["statuses"][status] = \
                entry["statuses"].get(status, 0) + 1
        path = row["path"].split("?")[0]
        if path == "/robots.txt":
            entry["robots_hits"] += 1
        elif status == 200:
            # A training bot fetching /robots.txt and getting 200 is
            # correct behaviour, not served content; only non-robots
            # 200s are ai-train=no evidence (S4 closure defect).
            entry["_served_200"] += 1
        entry["paths"].add(path)
        if row["ts"]:
            key = _log_ts_key(row["ts"])
            if entry["_first_key"] is None or key < entry["_first_key"]:
                entry["_first_key"], entry["first_seen"] = key, row["ts"]
            if entry["_last_key"] is None or key > entry["_last_key"]:
                entry["_last_key"], entry["last_seen"] = key, row["ts"]
    for entry in bots.values():
        entry["unique_paths"] = len(entry.pop("paths"))
        entry.pop("_first_key", None)
        entry.pop("_last_key", None)
    retrieval_seen = [bot for bot in RETRIEVAL_BOTS if bot in bots]
    retrieval_missing = [bot for bot in RETRIEVAL_BOTS
                         if bot not in bots]
    training_served = {
        bot: entry.pop("_served_200", 0)
        for bot, entry in bots.items() if entry["class"] == "training"}
    for entry in bots.values():
        entry.pop("_served_200", None)
    return {
        "total_lines": total, "parsed_lines": parsed,
        "bots": bots,
        "retrieval_seen": retrieval_seen,
        "retrieval_missing": retrieval_missing,
        "training_hits": {bot: entry["hits"] for bot, entry
                          in bots.items()
                          if entry["class"] == "training"},
        "training_served_200": {bot: n for bot, n
                                in training_served.items() if n},
    }


# ---- llms.txt / llms-full.txt -------------------------------------------
def _category_rows(categories: list) -> list:
    rows = []
    for category in categories or []:
        key = str(category.get("key") or "").strip().lower()
        if not key or key == "all":
            continue
        rows.append((key, str(category.get("name_ar") or key),
                     str(category.get("name_en") or key)))
    return rows


def _countries_line() -> str:
    return ", ".join(
        f"{COUNTRY_NAMES_EN[cc]} ({cc}, {COUNTRY_NAMES_AR[cc]})"
        for cc in SUPPORTED_COUNTRIES)


def _languages_line() -> str:
    return ", ".join(f"{name} ({code})"
                     for code, name in SUPPORTED_LANGUAGES)



def _indexable_hub_set(indexable_hubs):
    """Normalize gated hub references to {(category_key, country)}.

    Accepts sitemap paths ("/category/cars?country_code=SA") or
    (key, cc) pairs. None means "not gated" (legacy/static callers
    list every hub); an empty iterable means no hub currently clears
    the landing gate and none may be linked.
    """
    if indexable_hubs is None:
        return None
    hubs = set()
    for item in indexable_hubs or []:
        if isinstance(item, (list, tuple)) and len(item) == 2:
            hubs.add((str(item[0]).strip().lower(),
                      str(item[1]).strip().upper()))
            continue
        match = re.fullmatch(
            r"/category/([^/?#]+)\?country_code=([A-Za-z]{2})",
            str(item or "").strip())
        if match:
            hubs.add((match.group(1).lower(), match.group(2).upper()))
    return hubs


def llms_txt(site: str, categories: list,
             indexable_hubs=None) -> str:
    """llms.txt (llmstxt.org): H1 + blockquote + H2 sections whose
    entries are followable markdown links. Placeholder URL *patterns*
    are documented in code spans in one section; every category entry
    is a concrete link (default market SA — replace country_code with
    AE/KW/QA/BH/OM/EG for the other isolated markets). When
    `indexable_hubs` is supplied (production route), only hubs
    clearing the landing gate are linked."""
    site = str(site or "").rstrip("/")
    hubs = _indexable_hub_set(indexable_hubs)

    def hub_country(key):
        # Only gate-clearing (indexable) hubs are linked when the
        # caller supplies them: linking a thin/noindex hub from llms
        # spends agent trust on a doorway. Prefer the default market,
        # else the first gated market in registry order.
        if hubs is None:
            return DEFAULT_HUB_COUNTRY
        gated = [cc for cc in SUPPORTED_COUNTRIES if (key, cc) in hubs]
        if DEFAULT_HUB_COUNTRY in gated:
            return DEFAULT_HUB_COUNTRY
        return gated[0] if gated else None

    category_lines = "\n".join(
        f"- [{name_en} ({name_ar})]"
        f"({site}/category/{quote(key, safe='-._~')}"
        f"?country_code={hub_country(key)}): "
        f"category hub, market {hub_country(key)}; "
        f"replace country_code for other markets"
        for key, name_ar, name_en in _category_rows(categories)
        if hub_country(key)) or (
        "- No category hub currently clears the indexability gate; "
        "use the sitemap index below for indexable URLs.")
    guide_lines = "\n".join(
        f"- [{guide['title_ar']}]"
        f"({site}{_guides.guide_path(guide['slug'])}): "
        f"Arabic buying guide, updated {guide['updated']}"
        for guide in _guides.GUIDES)
    return f"""# Haraj Plus (الحراج بلس)

> Arabic-first classified marketplace: public user listings (cars, real
> estate, phones, jobs, services and more) across seven country-isolated
> markets. Each market has its own inventory and currency; listings never
> mix across countries.

## Markets and languages

- Countries: {_countries_line()}
- Languages: {_languages_line()} (Arabic is the source language;
  listing pages accept ?lang=ar|en|ur|hi|bn|fr when a validated
  localisation exists)

## Public URL patterns

Patterns (replace the braced parts; concrete links are below):

- Category hub (one country per hub): `{site}/category/{{category}}?country_code={{CC}}`
- City landing: `{site}/city/{{city_id}}` and `{site}/city/{{city_id}}/{{category}}`
- Make/model landing (cars/phones): `{site}/model/{{cars|phones}}/{{make}}/{{model}}?country_code={{CC}}`
  and per city: `{site}/city/{{city_id}}/model/{{cars|phones}}/{{make}}/{{model}}`
- Job sector landing: `{site}/jobs/{{sector}}?country_code={{CC}}`
  and per city: `{site}/city/{{city_id}}/jobs/{{sector}}`
- Local buy-answer page (dated live facts, gated like landings):
  `{site}/answer/{{cheapest|best}}/{{city_id}}/{{category}}`
- Market price report (median/mean of our own dated listings,
  published only above a priced-sample gate):
  `{site}/market/{{cars|phones}}/{{make}}/{{model}}?country_code={{CC}}`,
  per city `{site}/city/{{city_id}}/market/{{cars|phones}}/{{make}}/{{model}}`,
  and per city+category `{site}/market/city/{{city_id}}/{{category}}`
- Buying guides (Arabic, dated): `{site}/guides/{{slug}}`
- Listing: `{site}/listing/{{slug}}`
- Seller storefront: `{site}/seller/{{seller_id}}`
- Company profile: `{site}/company/{{employer_id}}`

## Browse

- [Home]({site}/): marketplace home
- [Auctions]({site}/auctions): live auctions
- [Deals]({site}/deals): current deals
- [Reels]({site}/reels): short listing videos
- [Flights]({site}/flights): flight offers
- [Platform comparison]({site}/compare): dated, sourced editorial
  comparison with other classifieds platforms (Arabic; ?lang=en)
- [Sitemap index]({site}/sitemap.xml): all indexable public URLs

## Categories ({len(_category_rows(categories))})

{category_lines}

## Buying guides

- [أدلة الشراء]({site}/guides): Arabic buying guides index
{guide_lines}

## Machine-readable access

- [Full agent guide]({site}/llms-full.txt): expanded guide with every
  indexable category x country hub
- [Agent search API]({site}/api/agent/search): GET, read-only, ends in
  listing links, no payment (q, country_code, category, city,
  min_price, max_price, sort, limit, cursor)
- [API catalog]({site}/.well-known/api-catalog): machine-readable API index
- [Read-only MCP server]({site}/api/mcp): POST JSON-RPC (GET does not
  work); tools search_public_listings, get_public_listing
- [API documentation]({site}/docs/api): public API docs
- [Agent skills]({site}/.well-known/agent-skills/index.json): skill index

## Content policy

Public content may be indexed for search and used as input to answer
user requests (Content-Signal: ai-train=no, search=yes, ai-input=yes).
It may not be used for AI model training. Account, chat, wallet and
administration areas are private and excluded. The platform does not
hold buyer/seller funds and offers no escrow: transactions are arranged
directly between buyer and seller.
[Contact]({site}/contact) · [Terms]({site}/terms) ·
[Privacy]({site}/privacy)
"""


def llms_full_txt(site: str, categories: list,
                  indexable_hubs=None) -> str:
    """llms-full.txt: same markdown-link contract as llms_txt, with a
    concrete hub link for every category x country pair — or, when
    `indexable_hubs` is supplied (production route), only for pairs
    clearing the landing gate (thin/noindex hubs are never linked)."""
    site = str(site or "").rstrip("/")
    gated = _indexable_hub_set(indexable_hubs)
    category_blocks = []
    for key, name_ar, name_en in _category_rows(categories):
        countries = [cc for cc in SUPPORTED_COUNTRIES
                     if gated is None or (key, cc) in gated]
        if not countries:
            continue
        hubs = " · ".join(
            f"[{cc}]({site}/category/{quote(key, safe='-._~')}"
            f"?country_code={cc})"
            for cc in countries)
        category_blocks.append(
            f"- {name_en} ({name_ar}, key `{key}`): {hubs}")
    if not category_blocks:
        category_blocks = [
            "- No category hub currently clears the indexability "
            "gate; use the sitemap index for indexable URLs."]
    guide_lines = "\n".join(
        f"- [{guide['title_ar']}]"
        f"({site}{_guides.guide_path(guide['slug'])}): "
        f"Arabic buying guide, updated {guide['updated']}"
        for guide in _guides.GUIDES)
    return f"""# Haraj Plus (الحراج بلس) — full agent guide

> Arabic-first classified marketplace with country-isolated public
> listings. This file expands the [llms.txt]({site}/llms.txt) guide for
> agents and answer engines. Public content may be used for search and
> retrieval (ai-input), never for model training (ai-train=no).

## Markets

- Countries: {_countries_line()}
- Default market when none is selected: Saudi Arabia (SA). Category
  hubs always resolve to exactly one country via ?country_code=.
- Languages: {_languages_line()}. Arabic is the source language;
  other languages are advertised only where a validated localisation
  of that exact listing exists (?lang= on the listing URL).

## URL patterns

Patterns (replace the braced parts; concrete links are below):

- Home: `{site}/`
- Category hub: `{site}/category/{{category}}?country_code={{CC}}`
- City landing: `{site}/city/{{city_id}}`
- City + category landing: `{site}/city/{{city_id}}/{{category}}`
- Make/model landing: `{site}/model/{{cars|phones}}/{{make}}/{{model}}?country_code={{CC}}`
- City + make/model landing: `{site}/city/{{city_id}}/model/{{cars|phones}}/{{make}}/{{model}}`
- Job sector landing: `{site}/jobs/{{sector}}?country_code={{CC}}`
- City + job sector landing: `{site}/city/{{city_id}}/jobs/{{sector}}`
- Local buy-answer page: `{site}/answer/{{cheapest|best}}/{{city_id}}/{{category}}`
  («cheapest X in city» / «best X in city» answered from live
  listings only: count, price range/median, top listings, update
  date; indexable only above the landing gate, cheapest also needs
  a priced sample; jobs/services excluded — salaries and mixed
  service rates are not buy prices. «Best» shows most-viewed live
  listings, labelled as such; no quality ranking is claimed.)
- Market price report: `{site}/market/{{cars|phones}}/{{make}}/{{model}}?country_code={{CC}}`,
  `{site}/city/{{city_id}}/market/{{cars|phones}}/{{make}}/{{model}}`,
  `{site}/market/city/{{city_id}}/{{category}}`
  (median/mean/quartiles of asking prices from our own public
  listings published in the last {REPORT_WINDOW_DAYS} days, dated and
  sourced on the page with sample size and methodology; indexable
  only with at least {REPORT_MIN_PRICED} priced listings from at
  least {REPORT_MIN_SELLERS} distinct sellers in the window —
  below that the page is noindex with an honest insufficient-data
  note and no median is claimed. Auctions, free, on-request and
  foreign-currency listings never enter the figures. Jobs,
  services and auctions have no report: salaries and mixed rates
  are not buy prices. Machine-readable form:
  `{site}/api/seo/market-report`.)
- Buying guides: `{site}/guides` and `{site}/guides/{{slug}}`
  (original Arabic guides — car inspection, ownership transfer,
  renting safely, used-phone safety, job-search safety — dated,
  published by the platform brand; procedures differ by country,
  so guides direct readers to the official channel for binding
  steps and state no country-specific fee or legal requirement.)
- Listing (canonical slug): `{site}/listing/{{slug}}`
- Seller storefront: `{site}/seller/{{seller_id}}`
- Company profile: `{site}/company/{{employer_id}}`

## Browse

- [Home]({site}/): marketplace home
- [Auctions]({site}/auctions): live auctions
- [Deals]({site}/deals): current deals
- [Reels]({site}/reels): short listing videos
- [Flights]({site}/flights): flight offers
- [Platform comparison]({site}/compare): dated, sourced editorial
  comparison with other classifieds platforms (Arabic; ?lang=en)
- [Sitemap index]({site}/sitemap.xml): all indexable public URLs
  (children: `{site}/sitemaps/static.xml`,
  `{site}/sitemaps/landings/{{page}}.xml`,
  `{site}/sitemaps/listings/{{page}}.xml`; beyond 1,000 listing
  children the root index lists nested
  `{site}/sitemaps/listings-index/{{shard}}.xml` indexes instead)

## Categories and country hubs ({len(_category_rows(categories))} categories)

{chr(10).join(category_blocks)}

## Buying guides

- [أدلة الشراء]({site}/guides): Arabic buying guides index
{guide_lines}

## Listing lifecycle and indexing policy

- Active, approved public listings are indexable and listed in the
  sitemap; discovery signals (sitemap + IndexNow) fire on publish,
  edit, expiry, sale and removal.
- Expired, sold or ended listings leave discovery immediately. For
  {ENDED_GRACE_DAYS} days after ending, the direct URL serves an honest
  noindex page with similar active listings; after that, crawlers and
  agents receive HTTP 410 with links to the category/city hubs and
  similar listings. Deleted or never-public listings return 404.
- Landing pages (category/city hubs, make-model, job sector and
  their city variants) enter the sitemap and index only above a
  per-type quality gate: country-category/city >= {LANDING_MIN_LISTINGS["country-category"]},
  city-category/make-model/jobs-segment >= {LANDING_MIN_LISTINGS["city-category"]},
  city-make-model/jobs-city >= {LANDING_MIN_LISTINGS["city-make-model"]} public listings, plus
  distinct sellers/employers and a live fact capsule (count, honest
  price/salary range and median from our own listings, update date).
  Below the gate pages are noindex,follow and out of the sitemap;
  empty landings are not indexable pages.
- Pending/rejected, demo and test listings are never public.

## Structured data

Listing pages carry typed schema.org data built only from published
facts: JobPosting (jobs), Vehicle (cars), RealEstateListing (real
estate) and Product (everything else), plus BreadcrumbList.
Organization and WebSite identify the site on hub
and listing pages. Prices are honest about price mode: free listings
publish price 0, on-request listings publish no price, and ended
listings report OutOfStock/SoldOut availability. No ratings, reviews
or stock counts are invented.

## Machine-readable access

- [llms.txt]({site}/llms.txt): short agent guide
- [API catalog]({site}/.well-known/api-catalog): machine-readable API index
- [Agentic resource discovery]({site}/.well-known/ai-catalog.json):
  agent resource catalog
- [Agent search API]({site}/api/agent/search): GET (q, country_code,
  category, city, min_price, max_price, sort, limit, cursor;
  read-only, country-scoped, rate-limited, results end in listing
  URLs — no payment, checkout, contact or reserve data)
- [Read-only MCP server]({site}/api/mcp): POST JSON-RPC (GET does not
  work); tools: search_public_listings, get_public_listing
- [API documentation]({site}/docs/api): public API docs
- [Agent skills]({site}/.well-known/agent-skills/index.json): skill index
- Markdown variants: send Accept: text/markdown on listing, category,
  city, model, job-sector, answer, market-report and guide URLs.

## Policy

- Content-Signal: ai-train=no, search=yes, ai-input=yes. Training
  crawlers are disallowed in [robots.txt]({site}/robots.txt); search,
  retrieval and user-fetch agents are allowed on public pages only.
- Private areas (accounts, chat, offers, wallet, administration,
  search query space) are disallowed and must not be accessed.
- The platform does not hold buyer/seller funds and offers no escrow
  or payment holding; buyers and sellers transact directly.
- [Contact]({site}/contact) · [Terms]({site}/terms) ·
  [Privacy]({site}/privacy) · [Refunds]({site}/refunds)
"""


# ---- sitemap hub rows ----------------------------------------------------
def _row_city_scopes(key: dict, country: str, city_name_ids) -> list:
    """City ids a sitemap aggregation row belongs to.

    Row shapes (server aggregations, mirroring the landing query's
    city clause exactly so sitemap/link gate == page gate):
    * ``city_candidate`` present: one unwound candidate (None = the
      country-scope row, an id = that city) — single scope.
    * ``city_only`` + ``city_name``: legacy name-only listings (no
      location path); ids come from the caller's verified name map,
      minus the row's own city_id (already counted via candidate).
    * legacy ``city_id`` only: that city (older callers/tests).
    """
    if "city_candidate" in key:
        candidate = str(key.get("city_candidate") or "").strip().lower()
        return [candidate] if candidate else []
    if key.get("city_only"):
        names = (city_name_ids or {}).get(country) or {}
        ids = names.get(str(key.get("city_name") or "").strip()) or []
        own = str(key.get("city_id") or "").strip().lower()
        return [i for i in ids if i != own]
    city_id = str(key.get("city_id") or "").strip().lower()
    return [city_id] if city_id else []


def hub_sitemap_rows(rows: list, known_categories, resolve=None,
                     city_name_ids=None) -> list:
    """Sitemap dicts for hubs/cities clearing the S3 landing gate.

    Aggregation rows are {_id: {category, country, city_id |
    city_candidate | city_only+city_name}, n, last, sellers,
    capsule_facts} where last is the max updated_at in the group,
    sellers is a capped distinct-seller slice and capsule_facts is
    the projected fact-capsule evidence (see _row_capsule).
    Category x country hubs gate as country-category (>=10), city
    pages as city (>=10), city+category as city-category (>=8), each
    also needing distinct sellers. City ids are NOT required to carry
    a country prefix (76 EG adm2 ids do not, e.g. suz-sue): the caller
    validates the node exists and belongs to `country` before
    publishing, which is the real isolation check. lastmod is the
    newest listing update inside the hub (ISO date) or None when
    unknown — never a fabricated "today". Image entries ride along
    when the aggregation carries a representative image.
    """
    known = {str(key).lower() for key in known_categories}
    hubs, cities, city_cats = {}, {}, {}
    for row in rows or []:
        key = row.get("_id") or {}
        category = str(key.get("category") or "").strip().lower()
        if resolve is not None:
            category = str(resolve(category) or "").strip().lower()
        country = str(key.get("country") or "").upper()
        if (category not in known or category == "all"
                or country not in SUPPORTED_COUNTRIES):
            continue
        count, last, sellers = row.get("n"), row.get("last"), row.get("sellers")
        image, image_title = row.get("image"), row.get("image_title")
        if not key.get("city_only") and not (
                "city_candidate" in key and key.get("city_candidate")):
            _merge_group(hubs, (category, country), count, sellers, last,
                         image, image_title,
                         capsule=_row_capsule(row))
        for city_id in _row_city_scopes(key, country, city_name_ids):
            _merge_group(cities, (city_id, country), count, sellers,
                         last, image, image_title,
                         capsule=_row_capsule(row))
            _merge_group(city_cats, (city_id, category, country),
                         count, sellers, last, image, image_title,
                         capsule=_row_capsule(row))
    out = []

    def images_of(entry):
        return ([(entry["image"], entry["image_title"] or "")]
                if entry["image"] else [])

    for (cat, cc), entry in sorted(hubs.items()):
        if _entry_gate("country-category", entry,
                       jobs=(cat == "jobs"), country=cc)["indexable"]:
            out.append({"path": f"/category/{quote(cat, safe='-._~')}"
                                f"?country_code={cc}",
                        "priority": 0.8, "lastmod": entry["last"],
                        "country": cc, "city_id": None,
                        "images": images_of(entry), "n": entry["n"]})
    for (city_id, cc), entry in sorted(cities.items()):
        if _entry_gate("city", entry)["indexable"]:
            out.append({"path": f"/city/{quote(city_id, safe='-._~')}",
                        "priority": 0.7, "lastmod": entry["last"],
                        "country": cc, "city_id": city_id,
                        "images": images_of(entry), "n": entry["n"]})
    for (city_id, cat, cc), entry in sorted(city_cats.items()):
        if _entry_gate("city-category", entry,
                       jobs=(cat == "jobs"), country=cc)["indexable"]:
            out.append({"path": f"/city/{quote(city_id, safe='-._~')}"
                                f"/{quote(cat, safe='-._~')}",
                        "priority": 0.6, "lastmod": entry["last"],
                        "country": cc, "city_id": city_id,
                        "images": images_of(entry), "n": entry["n"]})
    return out


# ---- S3 intent landings: models, job sectors, fact capsules -------------
# URL scheme (clean, country-isolated; country pinned by ?country_code=
# exactly like category hubs, or by the city node id):
#   make-model      /model/{cars|phones}/{make}/{model}?country_code={CC}
#   city-make-model /city/{city_id}/model/{cars|phones}/{make}/{model}
#   jobs-segment    /jobs/{sector}?country_code={CC}
#   jobs-city       /city/{city_id}/jobs/{sector}
#   city-category   /city/{city_id}/{category}        (pre-existing)
MODEL_CATEGORIES = ("cars", "phones")


def catalog_slug(name: str) -> str:
    """URL slug for a catalog make/model name.

    '+' becomes '-plus' (Galaxy S24 vs S24+ are different models and
    must not collide); every other non-alphanumeric run collapses to
    one '-'. Verified collision-free across both catalogs (603 car +
    209 phone models) by test.
    """
    slug = re.sub(r"[^a-z0-9]+", "-",
                  str(name or "").lower().replace("+", " plus "))
    return slug.strip("-")


def _catalog_brands(category: str) -> list:
    return (_catalogs.car_brands() if category == "cars"
            else _catalogs.phone_brands())


def _catalog_models(category: str, make: str) -> list:
    return (_catalogs.car_models(make) if category == "cars"
            else _catalogs.phone_models(make))


_MODEL_INDEX = None


def model_index() -> dict:
    """{(category, make_slug, model_slug): (make, model)} for the whole
    catalog, excluding the catch-all Other/Other (no landing page for
    an unnamed model)."""
    global _MODEL_INDEX
    if _MODEL_INDEX is None:
        index = {}
        for category in MODEL_CATEGORIES:
            for make in _catalog_brands(category):
                if make == "Other":
                    continue
                for model in _catalog_models(category, make):
                    if model == "Other":
                        continue
                    index[(category, catalog_slug(make),
                           catalog_slug(model))] = (make, model)
        _MODEL_INDEX = index
    return _MODEL_INDEX


def resolve_model(category: str, make_slug: str,
                  model_slug: str) -> Optional[tuple]:
    """(make, model) catalog names for URL slugs, or None."""
    return model_index().get((str(category or "").lower(),
                              str(make_slug or "").lower(),
                              str(model_slug or "").lower()))


def canonical_model_value(category: str, make_value, model_value):
    """(make, model) for a stored listing brand/model pair, or None.

    Stored values may be catalog names, lowercase/slug forms, or legacy
    Arabic make names (تويوتا). Legacy Arabic *model* names (كامري) have
    no catalog mapping and are deliberately not guessed: such listings
    stay on the category/city hubs until migrated, they do not mint a
    model landing.
    """
    if category not in MODEL_CATEGORIES:
        return None
    make_raw = str(make_value or "").strip()
    model_raw = str(model_value or "").strip()
    if not make_raw or not model_raw:
        return None
    make = None
    for brand in _catalog_brands(category):
        if brand == "Other":
            continue
        if make_raw in (brand, brand.lower(), catalog_slug(brand)):
            make = brand
            break
    if make is None:
        alias = _tx.LEGACY_VALUE_ALIASES.get("brand", {}).get(make_raw)
        if alias in _catalog_brands(category) and alias != "Other":
            make = alias
    if make is None:
        return None
    for model in _catalog_models(category, make):
        if model == "Other":
            continue
        if model_raw in (model, model.lower(), catalog_slug(model)):
            return make, model
    return None


def job_sectors() -> list:
    """[(sector_key, {lang: label})] — jobs subcategories are sectors."""
    jobs = _tx.get_category("jobs") or {}
    return [(sub["key"], sub.get("labels") or {})
            for sub in jobs.get("subcategories", [])]


def resolve_sector(sector_key: str) -> Optional[str]:
    """Canonical sector key, resolving legacy industry values.

    An industry value mapping to exactly one sector resolves to it
    (caller 301s); an ambiguous one (manufacturing -> 3 sectors)
    resolves to None rather than guessing a sector.
    """
    key = str(sector_key or "").strip().lower()
    if key in dict(job_sectors()):
        return key
    # Legacy jobs subcategories (job_offer/job_seeker) migrate to
    # general_jobs; the sector query dual-reads them, so the sitemap
    # and route resolution must agree or the page is an orphan.
    migrated = _tx.resolve_subcategory("jobs", key)
    if migrated and migrated[1] in dict(job_sectors()):
        return migrated[1]
    sector = _tx.INDUSTRY_TO_JOB_SECTOR.get(key)
    if not sector:
        return None
    # Ambiguous when several sectors share this industry value.
    sharing = [s for s, industry in _tx.JOB_SECTOR_TO_INDUSTRY.items()
               if industry == key]
    return sector if len(sharing) == 1 else None


def sector_label_ar(sector_key: str, country: Optional[str] = None) -> str:
    """Dialect sector label from the taxonomy layer."""
    return _tx.subcategory_label("jobs", sector_key, "ar", country)


def sector_industry_values(sector_key: str) -> list:
    """Legacy industry values that unambiguously mean this sector."""
    industry = _tx.JOB_SECTOR_TO_INDUSTRY.get(sector_key)
    if not industry:
        return []
    sharing = [s for s, value in _tx.JOB_SECTOR_TO_INDUSTRY.items()
               if value == industry]
    return [industry] if len(sharing) == 1 else []


def model_path(category: str, make: str, model: str,
               country: Optional[str] = None,
               city_id: Optional[str] = None) -> str:
    base = (f"/model/{category}/{catalog_slug(make)}/"
            f"{catalog_slug(model)}")
    if city_id:
        return f"/city/{quote(str(city_id), safe='-._~')}{base}"
    return f"{base}?country_code={str(country or DEFAULT_HUB_COUNTRY).upper()}"


def sector_path(sector_key: str, country: Optional[str] = None,
                city_id: Optional[str] = None) -> str:
    if city_id:
        return (f"/city/{quote(str(city_id), safe='-._~')}"
                f"/jobs/{quote(sector_key, safe='-._~')}")
    return (f"/jobs/{quote(sector_key, safe='-._~')}"
            f"?country_code={str(country or DEFAULT_HUB_COUNTRY).upper()}")


# Dialect nouns for model headings, from the taxonomy country overrides
# (cars EG=عربيات; phones EG/AE=موبايلات, SA generic=جوالات,
# KW/QA/BH/OM=هواتف). Make/model names stay in catalog Latin form, as
# buyers search them that way alongside the Arabic noun.
_MODEL_NOUN_AR = {
    "cars": {"EG": "عربيات"},
    "phones": {"EG": "موبايلات", "AE": "موبايلات", "KW": "هواتف",
               "QA": "هواتف", "BH": "هواتف", "OM": "هواتف"},
}
_MODEL_NOUN_DEFAULT = {"cars": "سيارات", "phones": "جوالات"}


def model_heading_ar(category: str, make: str, model: str,
                     country: str, city_name: Optional[str] = None) -> str:
    noun = _MODEL_NOUN_AR.get(category, {}).get(
        country, _MODEL_NOUN_DEFAULT.get(category, "إعلانات"))
    place = city_name or COUNTRY_NAMES_AR.get(country, country)
    return f"{noun} {make} {model} للبيع في {place}"


def sector_heading_ar(sector_key: str, country: str,
                      city_name: Optional[str] = None) -> str:
    place = city_name or COUNTRY_NAMES_AR.get(country, country)
    return f"وظائف {sector_label_ar(sector_key, country)} في {place}"


# ---- S4 local buy-answer pages -----------------------------------------
# URL scheme: /answer/{cheapest|best}/{city_id}/{category}
# The city node pins the country (isolation); the heading uses the
# market dialect category label supplied by the caller (جوالات SA /
# موبايلات EG). Facts come only from the live capsule + top listings:
# no keyword-stuffed filler, no invented «best» quality ranking —
# «أفضل» is answered with the most-viewed live listings, labelled as
# such, because the platform holds no quality score to rank by.
def answer_path(kind: str, city_id: str, category: str) -> str:
    return (f"/answer/{quote(str(kind), safe='-._~')}"
            f"/{quote(str(city_id), safe='-._~')}"
            f"/{quote(str(category), safe='-._~')}")


def answer_heading_ar(kind: str, category_label_ar: str,
                      city_name: str) -> str:
    word = "أرخص" if kind == "cheapest" else "أفضل"
    return f"{word} {category_label_ar} في {city_name}"


def priced_value_in_market(listing: dict, country: str):
    """Real asking price in the market currency, or None.

    Same honesty rules as the capsule: auctions (bids), free and
    on-request listings, and foreign-currency prices never count as
    a comparable buy price.
    """
    currency, currency_code = COUNTRY_CURRENCY.get(
        str(country or "").upper(), ("", ""))
    if is_auction_listing(listing):
        return None
    if price_mode_of(listing) not in ("fixed", "negotiable"):
        return None
    # Numeric only: the exact gate count (Mongo $type:"number")
    # excludes string/bool prices, so the sample figures must too —
    # otherwise priced_n can exceed the exact priced_total and the
    # "of N priced" scope sentence becomes false.
    raw_price = listing.get("price")
    if isinstance(raw_price, bool) or not isinstance(
            raw_price, (int, float)):
        return None
    price = _num(raw_price)
    if not price or price <= 1:
        # price=1 is the symbolic «على السوم» placeholder, not a
        # priced comparable (mirrors _priced_match_clauses).
        return None
    fields = _fields_of(listing)
    if not _currency_matches(listing, fields, currency, currency_code):
        return None
    return price


def answer_intro_ar(kind: str, category_label_ar: str, city_name: str,
                    capsule: Optional[dict], top: list,
                    country: str) -> str:
    """Dated, citable answer sentence from live facts only."""
    capsule = capsule or {}
    count = int(capsule.get("count") or 0)
    updated = capsule.get("updated_at") or ""
    date_part = f" حتى {updated}" if updated else ""
    currency = COUNTRY_CURRENCY.get(
        str(country or "").upper(), ("", ""))[0]
    if kind == "cheapest":
        priced = [(priced_value_in_market(item, country), item)
                  for item in top or []]
        priced = [(price, item) for price, item in priced if price]
        if priced:
            price, item = min(priced, key=lambda pair: pair[0])
            title = str(item.get("title") or "إعلان").strip()
            scope = (f"بين أحدث {capsule.get('sample_n')} إعلانًا "
                     f"من أصل {count}" if capsule.get("truncated")
                     else f"من بين {count} إعلانًا حيًا في المدينة")
            return (
                f"أرخص {category_label_ar} معلن حاليًا في {city_name}"
                f"{date_part} هو «{title}» بسعر "
                f"{_fmt_amount(price)} {currency}، {scope}. "
                f"الترتيب أدناه من الأقل سعرًا، والأسعار كما "
                f"نشرها المعلنون.")
        return (
            f"لا توجد أسعار معلنة كافية لترتيب أرخص "
            f"{category_label_ar} في {city_name}{date_part}؛ "
            f"المتاح حاليًا {count} إعلانًا حيًا.")
    scope = (f"بين أحدث {capsule.get('sample_n')} إعلانًا من أصل "
             f"{count}" if capsule.get("truncated")
             else f"من بين {count} إعلانًا حيًا")
    return (
        f"لا تصنّف المنصة جودة الإعلانات، لذا تُعرض هنا "
        f"{category_label_ar} الأكثر مشاهدة حاليًا في {city_name}"
        f"{date_part} {scope}، مع الأسعار المعلنة كما نشرها "
        f"المعلنون للمقارنة قبل التواصل.")



# ---- Landing localisation (headings + fact capsule, hreflang) --------
# Generated landing content (heading, capsule, price phrases, chrome)
# is now produced per BOT_LANGUAGES from the same live facts, so an
# indexable landing may advertise ?lang= variants via hreflang.
# User-written listing titles and proper place names stay as published.
COUNTRY_NAMES_I18N = {
    "ar": COUNTRY_NAMES_AR, "en": COUNTRY_NAMES_EN,
    "ur": {"SA": "سعودی عرب", "AE": "متحدہ عرب امارات", "KW": "کویت",
           "QA": "قطر", "BH": "بحرین", "OM": "عمان", "EG": "مصر"},
    "hi": {"SA": "सऊदी अरब", "AE": "संयुक्त अरब अमीरात", "KW": "कुवैत",
           "QA": "क़तर", "BH": "बहरीन", "OM": "ओमान", "EG": "मिस्र"},
    "bn": {"SA": "সৌদি আরব", "AE": "সংযুক্ত আরব আমিরাত", "KW": "কুয়েত",
           "QA": "কাতার", "BH": "বাহরাইন", "OM": "ওমান", "EG": "মিশর"},
    "fr": {"SA": "Arabie saoudite", "AE": "Émirats arabes unis",
           "KW": "Koweït", "QA": "Qatar", "BH": "Bahreïn",
           "OM": "Oman", "EG": "Égypte"},
}


def country_name_i18n(country: str, lang: str = "ar") -> str:
    code = str(country or "").upper()
    return COUNTRY_NAMES_I18N.get(bot_lang(lang), {}).get(
        code, COUNTRY_NAMES_EN.get(code, code))


_FACET_HEADING_I18N = {
    "الأحياء الأكثر ظهورًا": {
        "en": "Most frequent districts", "ur": "سب سے زیادہ ظاہر ہونے والے علاقے",
        "hi": "सबसे अधिक दिखने वाले इलाके", "bn": "সবচেয়ে বেশি দেখা এলাকা",
        "fr": "Quartiers les plus fréquents"},
    "المدن الأكثر ظهورًا": {
        "en": "Most frequent cities", "ur": "سب سے زیادہ ظاہر ہونے والے شہر",
        "hi": "सबसे अधिक दिखने वाले शहर", "bn": "সবচেয়ে বেশি দেখা শহর",
        "fr": "Villes les plus fréquentes"},
    "الموديلات الأكثر ظهورًا": {
        "en": "Most frequent models", "ur": "سب سے زیادہ ظاہر ہونے والے ماڈل",
        "hi": "सबसे अधिक दिखने वाले मॉडल", "bn": "সবচেয়ে বেশি দেখা মডেল",
        "fr": "Modèles les plus fréquents"},
    "القطاعات الأكثر ظهورًا": {
        "en": "Most frequent sectors", "ur": "سب سے زیادہ ظاہر ہونے والے شعبے",
        "hi": "सबसे अधिक दिखने वाले क्षेत्र", "bn": "সবচেয়ে বেশি দেখা খাত",
        "fr": "Secteurs les plus fréquents"},
    "التصنيفات الفرعية الأكثر ظهورًا": {
        "en": "Most frequent subcategories",
        "ur": "سب سے زیادہ ظاہر ہونے والی ذیلی اقسام",
        "hi": "सबसे अधिक दिखने वाली उपश्रेणियाँ",
        "bn": "সবচেয়ে বেশি দেখা উপবিভাগ",
        "fr": "Sous-catégories les plus fréquentes"},
}

# Block headings the server passes in Arabic; translated at render so
# a localised document does not keep Arabic section titles. Labels
# that embed a place/make are handled by prefix patterns below.
_BLOCK_HEADING_I18N = {
    "مدن أخرى": {"en": "Other cities", "ur": "دوسرے شہر",
                 "hi": "अन्य शहर", "bn": "অন্যান্য শহর",
                 "fr": "Autres villes"},
    "تصفح أيضًا": {"en": "Browse also", "ur": "یہ بھی دیکھیں",
                   "hi": "यह भी देखें", "bn": "আরও দেখুন",
                   "fr": "Parcourir aussi"},
    "تقرير أسعار السوق": {"en": "Market price report",
                         "ur": "مارکیٹ قیمت رپورٹ",
                         "hi": "बाज़ार मूल्य रिपोर्ट",
                         "bn": "বাজারের দামের প্রতিবেদন",
                         "fr": "Rapport des prix du marché"},
    "أدلة شراء ذات صلة": {"en": "Related buying guides",
                          "ur": "متعلقہ خریداری گائیڈز",
                          "hi": "संबंधित खरीद गाइड",
                          "bn": "সম্পর্কিত কেনার গাইড",
                          "fr": "Guides d'achat associés"},
    "حسب المدينة": {"en": "By city", "ur": "شہر کے مطابق",
                    "hi": "शहर के अनुसार", "bn": "শহর অনুযায়ী",
                    "fr": "Par ville"},
    "قطاعات أخرى": {"en": "Other sectors", "ur": "دیگر شعبے",
                    "hi": "अन्य क्षेत्र", "bn": "অন্যান্য খাত",
                    "fr": "Autres secteurs"},
    "موديلات في هذه المدينة": {"en": "Models in this city",
                               "ur": "اس شہر میں ماڈل",
                               "hi": "इस शहर में मॉडल",
                               "bn": "এই শহরে মডেল",
                               "fr": "Modèles dans cette ville"},
    "قطاعات وظائف في هذه المدينة": {
        "en": "Job sectors in this city", "ur": "اس شہر میں ملازمت کے شعبے",
        "hi": "इस शहर में नौकरी क्षेत्र", "bn": "এই শহরে চাকরির খাত",
        "fr": "Secteurs d'emploi dans cette ville"},
    "إجابات شراء محلية": {"en": "Local buying answers",
                          "ur": "مقامی خریداری کے جوابات",
                          "hi": "स्थानीय खरीद उत्तर",
                          "bn": "স্থানীয় কেনার উত্তর",
                          "fr": "Réponses d'achat locales"},
    "الموديلات الأكثر طلبًا": {"en": "Most sought-after models",
                               "ur": "سب سے زیادہ مطلوب ماڈل",
                               "hi": "सबसे अधिक खोजे जाने वाले मॉडल",
                               "bn": "সবচেয়ে বেশি খোঁজা মডেল",
                               "fr": "Modèles les plus recherchés"},
    "قطاعات الوظائف": {"en": "Job sectors", "ur": "ملازمت کے شعبے",
                       "hi": "नौकरी क्षेत्र", "bn": "চাকরির খাত",
                       "fr": "Secteurs d'emploi"},
    "دول أخرى": {"en": "Other countries", "ur": "دیگر ممالک",
                 "hi": "अन्य देश", "bn": "অন্যান্য দেশ",
                 "fr": "Autres pays"},
    "الأقل سعرًا": {"en": "Lowest price", "ur": "سب سے کم قیمت",
                    "hi": "सबसे कम कीमत", "bn": "সর্বনিম্ন দাম",
                    "fr": "Prix le plus bas"},
    "الأكثر مشاهدة": {"en": "Most viewed", "ur": "سب سے زیادہ دیکھے گئے",
                      "hi": "सबसे अधिक देखे गए", "bn": "সবচেয়ে বেশি দেখা",
                      "fr": "Les plus consultées"},
}


def localize_block_heading(heading: str, lang: str) -> str:
    lang = bot_lang(lang)
    text = str(heading or "")
    if lang == "ar":
        return text
    hit = _BLOCK_HEADING_I18N.get(text, {}).get(lang)
    if hit:
        return hit
    # "موديلات {make} أخرى في {place}" / "موديلات {make} أخرى" /
    # "قطاعات أخرى في {place}" / "{make} {model} حسب المدينة" /
    # "فئات أخرى في {place}" / "{category} حسب المدينة": keep the
    # proper nouns, translate the frame.
    frames = [
        (r"^موديلات (.+) أخرى في (.+)$",
         {"en": "Other {a} models in {b}", "ur": "{b} میں {a} کے دیگر ماڈل",
          "hi": "{b} में {a} के अन्य मॉडल", "bn": "{b}-এ {a}-এর অন্যান্য মডেল",
          "fr": "Autres modèles {a} à {b}"}),
        (r"^موديلات (.+) أخرى$",
         {"en": "Other {a} models", "ur": "{a} کے دیگر ماڈل",
          "hi": "{a} के अन्य मॉडल", "bn": "{a}-এর অন্যান্য মডেল",
          "fr": "Autres modèles {a}"}),
        (r"^قطاعات أخرى في (.+)$",
         {"en": "Other sectors in {a}", "ur": "{a} میں دیگر شعبے",
          "hi": "{a} में अन्य क्षेत्र", "bn": "{a}-এ অন্যান্য খাত",
          "fr": "Autres secteurs à {a}"}),
        (r"^فئات أخرى في (.+)$",
         {"en": "Other categories in {a}", "ur": "{a} میں دیگر اقسام",
          "hi": "{a} में अन्य श्रेणियाँ", "bn": "{a}-এ অন্যান্য বিভাগ",
          "fr": "Autres catégories à {a}"}),
        (r"^(.+) حسب المدينة$",
         {"en": "{a} by city", "ur": "{a} شہر کے مطابق",
          "hi": "{a} शहर के अनुसार", "bn": "{a} শহর অনুযায়ী",
          "fr": "{a} par ville"}),
    ]
    for pattern, templates in frames:
        match = re.match(pattern, text)
        if match:
            groups = match.groups()
            return templates[lang].format(
                a=groups[0], b=groups[1] if len(groups) > 1 else "")
    return text


_CAPSULE_I18N = {
    "en": {
        "intro": "There are currently {count} listings in {place}",
        "intro_jobs": "There are currently {count} jobs in {place}",
        "updated": ", last updated on {date}",
        "scope_sample": "among the latest {n} listings",
        "scope_sample_jobs": "among the latest {n} jobs",
        "scope_all": "among the current listings",
        "stats_price": "Advertised prices {scope} ({n} listings with a stated price) range from {min} to {max} {currency}, with a median of {median} {currency}.",
        "stats_salary": "Advertised monthly salaries {scope} ({n} jobs stating a monthly salary) range from {min} to {max} {currency} per month, with a median of {median} {currency} per month.",
        "salary_disclosed": "Of these, {n} jobs state the salary explicitly.",
        "salary_after": "Salaries are set after the interview for these jobs.",
        "priced": "Of these, {n} listings have a stated price.",
        "rate": "Of these, {n} services have a stated starting price.",
        "foreign": "Prices are stated in currencies other than the market currency.",
        "on_request": "Prices are available on contacting the advertisers.",
        "free": "Of these, {n} listings are free.",
        "facet_scope": " (among the latest {n})",
    },
    "ur": {
        "intro": "اس وقت {place} میں {count} اشتہارات موجود ہیں",
        "intro_jobs": "اس وقت {place} میں {count} ملازمتیں موجود ہیں",
        "updated": "، آخری تازہ کاری {date} کو",
        "scope_sample": "تازہ ترین {n} اشتہارات میں",
        "scope_sample_jobs": "تازہ ترین {n} ملازمتوں میں",
        "scope_all": "موجودہ اشتہارات میں",
        "stats_price": "اشتہار شدہ قیمتیں {scope} ({n} اشتہارات جن کی قیمت درج ہے) {min} سے {max} {currency} تک ہیں، اور درمیانی قیمت {median} {currency} ہے۔",
        "stats_salary": "اشتہار شدہ ماہانہ تنخواہیں {scope} ({n} ملازمتیں جن میں ماہانہ تنخواہ درج ہے) {min} سے {max} {currency} ماہانہ تک ہیں، اور درمیانی تنخواہ {median} {currency} ماہانہ ہے۔",
        "salary_disclosed": "ان میں سے {n} ملازمتوں میں تنخواہ واضح طور پر درج ہے۔",
        "salary_after": "ان ملازمتوں کی تنخواہ انٹرویو کے بعد طے ہوتی ہے۔",
        "priced": "ان میں سے {n} اشتہارات کی قیمت درج ہے۔",
        "rate": "ان میں سے {n} خدمات کی ابتدائی قیمت درج ہے۔",
        "foreign": "قیمتیں مارکیٹ کی کرنسی کے علاوہ دیگر کرنسیوں میں درج ہیں۔",
        "on_request": "قیمتیں اشتہار دینے والوں سے رابطے پر دستیاب ہیں۔",
        "free": "ان میں سے {n} اشتہارات مفت ہیں۔",
        "facet_scope": " (تازہ ترین {n} میں)",
    },
    "hi": {
        "intro": "इस समय {place} में {count} विज्ञापन हैं",
        "intro_jobs": "इस समय {place} में {count} नौकरियाँ हैं",
        "updated": ", अंतिम अपडेट {date} को",
        "scope_sample": "नवीनतम {n} विज्ञापनों में",
        "scope_sample_jobs": "नवीनतम {n} नौकरियों में",
        "scope_all": "वर्तमान विज्ञापनों में",
        "stats_price": "विज्ञापित कीमतें {scope} ({n} विज्ञापन जिनकी कीमत दर्ज है) {min} से {max} {currency} तक हैं, और मध्यिका {median} {currency} है।",
        "stats_salary": "विज्ञापित मासिक वेतन {scope} ({n} नौकरियाँ जिनमें मासिक वेतन दर्ज है) {min} से {max} {currency} प्रति माह तक हैं, और मध्यिका {median} {currency} प्रति माह है।",
        "salary_disclosed": "इनमें से {n} नौकरियों में वेतन स्पष्ट रूप से दर्ज है।",
        "salary_after": "इन नौकरियों का वेतन साक्षात्कार के बाद तय होता है।",
        "priced": "इनमें से {n} विज्ञापनों की कीमत दर्ज है।",
        "rate": "इनमें से {n} सेवाओं की प्रारंभिक कीमत दर्ज है।",
        "foreign": "कीमतें बाज़ार की मुद्रा के अलावा अन्य मुद्राओं में दर्ज हैं।",
        "on_request": "कीमतें विज्ञापनदाताओं से संपर्क करने पर उपलब्ध हैं।",
        "free": "इनमें से {n} विज्ञापन मुफ़्त हैं।",
        "facet_scope": " (नवीनतम {n} में)",
    },
    "bn": {
        "intro": "বর্তমানে {place}-এ {count}টি বিজ্ঞাপন আছে",
        "intro_jobs": "বর্তমানে {place}-এ {count}টি চাকরি আছে",
        "updated": ", সর্বশেষ হালনাগাদ {date}",
        "scope_sample": "সর্বশেষ {n}টি বিজ্ঞাপনের মধ্যে",
        "scope_sample_jobs": "সর্বশেষ {n}টি চাকরির মধ্যে",
        "scope_all": "বর্তমান বিজ্ঞাপনগুলোর মধ্যে",
        "stats_price": "বিজ্ঞাপিত দাম {scope} ({n}টি বিজ্ঞাপনে দাম উল্লেখ আছে) {min} থেকে {max} {currency} পর্যন্ত, এবং মধ্যমা {median} {currency}।",
        "stats_salary": "বিজ্ঞাপিত মাসিক বেতন {scope} ({n}টি চাকরিতে মাসিক বেতন উল্লেখ আছে) {min} থেকে {max} {currency} প্রতি মাসে পর্যন্ত, এবং মধ্যমা {median} {currency} প্রতি মাসে।",
        "salary_disclosed": "এর মধ্যে {n}টি চাকরিতে বেতন স্পষ্টভাবে উল্লেখ আছে।",
        "salary_after": "এই চাকরিগুলোর বেতন সাক্ষাৎকারের পর নির্ধারিত হয়।",
        "priced": "এর মধ্যে {n}টি বিজ্ঞাপনে দাম উল্লেখ আছে।",
        "rate": "এর মধ্যে {n}টি সেবায় শুরুর দাম উল্লেখ আছে।",
        "foreign": "দাম বাজারের মুদ্রা ছাড়া অন্য মুদ্রায় উল্লেখ আছে।",
        "on_request": "বিজ্ঞাপনদাতাদের সঙ্গে যোগাযোগ করলে দাম জানা যাবে।",
        "free": "এর মধ্যে {n}টি বিজ্ঞাপন বিনামূল্যে।",
        "facet_scope": " (সর্বশেষ {n}টির মধ্যে)",
    },
    "fr": {
        "intro": "Il y a actuellement {count} annonces à {place}",
        "intro_jobs": "Il y a actuellement {count} emplois à {place}",
        "updated": ", dernière mise à jour le {date}",
        "scope_sample": "parmi les {n} dernières annonces",
        "scope_sample_jobs": "parmi les {n} derniers emplois",
        "scope_all": "parmi les annonces actuelles",
        "stats_price": "Les prix annoncés {scope} ({n} annonces avec un prix indiqué) vont de {min} à {max} {currency}, avec une médiane de {median} {currency}.",
        "stats_salary": "Les salaires mensuels annoncés {scope} ({n} emplois indiquant un salaire mensuel) vont de {min} à {max} {currency} par mois, avec une médiane de {median} {currency} par mois.",
        "salary_disclosed": "Parmi eux, {n} emplois indiquent explicitement le salaire.",
        "salary_after": "Les salaires de ces emplois sont fixés après l'entretien.",
        "priced": "Parmi elles, {n} annonces ont un prix indiqué.",
        "rate": "Parmi eux, {n} services ont un prix de départ indiqué.",
        "foreign": "Les prix sont indiqués dans des devises autres que celle du marché.",
        "on_request": "Les prix sont disponibles en contactant les annonceurs.",
        "free": "Parmi elles, {n} annonces sont gratuites.",
        "facet_scope": " (parmi les {n} dernières)",
    },
}


def capsule_text(capsule: Optional[dict], lang: str = "ar",
                 place_name: Optional[str] = None) -> Optional[str]:
    """Fact capsule in `lang`, from the same structured facts as
    text_ar (never a translation of a different claim). Legacy
    capsules without the structured fields return None for non-Arabic
    so callers fall back to the translated description template
    instead of leaking Arabic capsule text into another language."""
    capsule = capsule or {}
    lang = bot_lang(lang)
    if lang == "ar":
        return capsule.get("text_ar") or None
    if "place_name" not in capsule and place_name is None:
        return None
    t = _CAPSULE_I18N[lang]
    is_jobs = bool(capsule.get("is_jobs"))
    count = int(capsule.get("count") or 0)
    sample_n = int(capsule.get("sample_n") or 0)
    truncated = bool(capsule.get("truncated"))
    place = place_name or capsule.get("place_name") or ""
    # A country place name localises; a city name is a proper noun.
    for code, arabic in COUNTRY_NAMES_AR.items():
        if place == arabic:
            place = country_name_i18n(code, lang)
            break
    stats = capsule.get("stats")
    currency = str((stats or {}).get("currency_code")
                   or capsule.get("currency_code") or "")
    sentences = [(t["intro_jobs"] if is_jobs else t["intro"]).format(
        count=count, place=place)]
    if capsule.get("updated_at"):
        sentences[0] += t["updated"].format(date=capsule["updated_at"])
    sentences[0] += "."
    if stats:
        scope = ((t["scope_sample_jobs"] if is_jobs else t["scope_sample"])
                 .format(n=sample_n) if truncated else t["scope_all"])
        sentences.append(
            (t["stats_salary"] if is_jobs else t["stats_price"]).format(
                scope=scope, n=stats.get("n"),
                min=_fmt_amount(stats["min"]), max=_fmt_amount(stats["max"]),
                median=_fmt_amount(stats["median"]), currency=currency))
    elif is_jobs:
        disclosed = int(capsule.get("salary_disclosed") or 0)
        sentences.append(t["salary_disclosed"].format(n=disclosed)
                         if disclosed else t["salary_after"])
    elif int(capsule.get("priced_count") or 0):
        sentences.append(t["priced"].format(n=capsule["priced_count"]))
    elif int(capsule.get("rate_count") or 0):
        sentences.append(t["rate"].format(n=capsule["rate_count"]))
    elif int(capsule.get("foreign_count") or 0):
        sentences.append(t["foreign"])
    elif int(capsule.get("on_request_count") or 0):
        sentences.append(t["on_request"])
    if int(capsule.get("rate_count") or 0) and stats:
        sentences.append(t["rate"].format(n=capsule["rate_count"]))
    if int(capsule.get("free_count") or 0):
        sentences.append(t["free"].format(n=capsule["free_count"]))
    facets_i18n = capsule.get("facets_i18n") or []
    for index, (heading, entries) in enumerate(capsule.get("facets") or []):
        labels = None
        if index < len(facets_i18n) and isinstance(facets_i18n[index], dict):
            labels = (facets_i18n[index].get("labels") or {}).get(lang)
        listed_entries = []
        for pos, (label, n) in enumerate(entries[:5]):
            shown = (labels[pos] if labels and pos < len(labels)
                     and labels[pos] else label)
            listed_entries.append(f"{shown} ({n})")
        shown_heading = _FACET_HEADING_I18N.get(
            heading, {}).get(lang, heading)
        scope = t["facet_scope"].format(n=sample_n) if truncated else ""
        sentences.append(
            f"{shown_heading}{scope}: {', '.join(listed_entries)}.")
    return " ".join(sentences)


_MODEL_NOUN_I18N = {
    "cars": {"en": "Cars", "ur": "گاڑیاں", "hi": "कारें",
             "bn": "গাড়ি", "fr": "Voitures"},
    "phones": {"en": "Phones", "ur": "فون", "hi": "फ़ोन",
               "bn": "ফোন", "fr": "Téléphones"},
}
_FOR_SALE_I18N = {
    "en": "{noun} {make} {model} for sale in {place}",
    "ur": "{place} میں فروخت کے لیے {noun} {make} {model}",
    "hi": "{place} में बिक्री के लिए {noun} {make} {model}",
    "bn": "{place}-এ বিক্রির জন্য {noun} {make} {model}",
    "fr": "{noun} {make} {model} à vendre à {place}",
}
_JOBS_IN_I18N = {
    "en": "{sector} jobs in {place}",
    "ur": "{place} میں {sector} ملازمتیں",
    "hi": "{place} में {sector} नौकरियाँ",
    "bn": "{place}-এ {sector} চাকরি",
    "fr": "Emplois {sector} à {place}",
}
_ANSWER_WORD_I18N = {
    "cheapest": {"en": "Cheapest", "ur": "سب سے سستے", "hi": "सबसे सस्ते",
                 "bn": "সবচেয়ে সস্তা", "fr": "Les moins chers"},
    "best": {"en": "Best", "ur": "بہترین", "hi": "सर्वश्रेष्ठ",
             "bn": "সেরা", "fr": "Les meilleurs"},
}
_IN_PLACE_I18N = {
    "en": "{what} in {place}", "ur": "{place} میں {what}",
    "hi": "{place} में {what}", "bn": "{place}-এ {what}",
    "fr": "{what} à {place}",
}


def model_heading(category: str, make: str, model: str, country: str,
                  city_name: Optional[str] = None,
                  lang: str = "ar") -> str:
    lang = bot_lang(lang)
    if lang == "ar":
        return model_heading_ar(category, make, model, country,
                                city_name=city_name)
    noun = _MODEL_NOUN_I18N.get(category, {}).get(
        lang, bot_strings(lang)["latest"].split()[-1])
    place = city_name or country_name_i18n(country, lang)
    return _FOR_SALE_I18N[lang].format(
        noun=noun, make=make, model=model, place=place)


def sector_label(sector_key: str, country: Optional[str] = None,
                 lang: str = "ar") -> str:
    return _tx.subcategory_label("jobs", sector_key, bot_lang(lang),
                                 country)


def sector_heading(sector_key: str, country: str,
                   city_name: Optional[str] = None,
                   lang: str = "ar") -> str:
    lang = bot_lang(lang)
    if lang == "ar":
        return sector_heading_ar(sector_key, country, city_name=city_name)
    place = city_name or country_name_i18n(country, lang)
    return _JOBS_IN_I18N[lang].format(
        sector=sector_label(sector_key, country, lang), place=place)


def answer_heading(kind: str, category_label_localized: str,
                   city_name: str, lang: str = "ar") -> str:
    lang = bot_lang(lang)
    if lang == "ar":
        return answer_heading_ar(kind, category_label_localized, city_name)
    word = _ANSWER_WORD_I18N["cheapest" if kind == "cheapest" else "best"][lang]
    return _IN_PLACE_I18N[lang].format(
        what=f"{word} {category_label_localized}", place=city_name)


_ANSWER_INTRO_I18N = {
    "en": {
        "cheapest": "The cheapest {label} currently advertised in {place}{date} is “{title}” at {price} {currency}, {scope}. The ranking below is by lowest price, and prices are as published by the advertisers.",
        "cheapest_none": "There are not enough advertised prices to rank the cheapest {label} in {place}{date}; {count} live listings are currently available.",
        "best": "The platform does not rank listing quality, so the most viewed {label} currently in {place}{date} are shown here, {scope}, with advertised prices as published by the advertisers for comparison before contacting.",
        "date": " as of {date}",
        "scope_sample": "among the latest {sample} of {count} listings",
        "scope_all_cheapest": "among {count} live listings in the city",
        "scope_all_best": "among {count} live listings",
    },
    "ur": {
        "cheapest": "{place} میں اس وقت اشتہار شدہ سب سے سستے {label}{date} «{title}» ہیں جن کی قیمت {price} {currency} ہے، {scope}۔ نیچے درجہ بندی سب سے کم قیمت کے مطابق ہے، اور قیمتیں اشتہار دینے والوں کی شائع کردہ ہیں۔",
        "cheapest_none": "{place} میں سب سے سستے {label} کی درجہ بندی کے لیے کافی اشتہار شدہ قیمتیں نہیں ہیں{date}؛ اس وقت {count} لائیو اشتہارات دستیاب ہیں۔",
        "best": "پلیٹ فارم اشتہارات کے معیار کی درجہ بندی نہیں کرتا، اس لیے {place} میں اس وقت سب سے زیادہ دیکھے جانے والے {label} یہاں دکھائے گئے ہیں{date}، {scope}، رابطے سے پہلے موازنے کے لیے اشتہار دینے والوں کی شائع کردہ قیمتوں کے ساتھ۔",
        "date": " {date} تک",
        "scope_sample": "{count} اشتہارات میں سے تازہ ترین {sample} میں",
        "scope_all_cheapest": "شہر کے {count} لائیو اشتہارات میں",
        "scope_all_best": "{count} لائیو اشتہارات میں",
    },
    "hi": {
        "cheapest": "{place} में इस समय विज्ञापित सबसे सस्ते {label}{date} «{title}» हैं जिनकी कीमत {price} {currency} है, {scope}। नीचे क्रम सबसे कम कीमत के अनुसार है, और कीमतें विज्ञापनदाताओं द्वारा प्रकाशित हैं।",
        "cheapest_none": "{place} में सबसे सस्ते {label} का क्रम तय करने के लिए पर्याप्त विज्ञापित कीमतें नहीं हैं{date}; इस समय {count} लाइव विज्ञापन उपलब्ध हैं।",
        "best": "प्लेटफ़ॉर्म विज्ञापनों की गुणवत्ता का क्रम नहीं तय करता, इसलिए {place} में इस समय सबसे अधिक देखे जाने वाले {label} यहाँ दिखाए गए हैं{date}, {scope}, संपर्क से पहले तुलना के लिए विज्ञापनदाताओं द्वारा प्रकाशित कीमतों के साथ।",
        "date": " {date} तक",
        "scope_sample": "{count} विज्ञापनों में से नवीनतम {sample} में",
        "scope_all_cheapest": "शहर के {count} लाइव विज्ञापनों में",
        "scope_all_best": "{count} लाइव विज्ञापनों में",
    },
    "bn": {
        "cheapest": "{place}-এ বর্তমানে বিজ্ঞাপিত সবচেয়ে সস্তা {label}{date} হলো «{title}» যার দাম {price} {currency}, {scope}। নিচের ক্রম সর্বনিম্ন দাম অনুযায়ী, এবং দাম বিজ্ঞাপনদাতাদের প্রকাশিত।",
        "cheapest_none": "{place}-এ সবচেয়ে সস্তা {label}-এর ক্রম নির্ধারণের জন্য যথেষ্ট বিজ্ঞাপিত দাম নেই{date}; বর্তমানে {count}টি লাইভ বিজ্ঞাপন পাওয়া যাচ্ছে।",
        "best": "প্ল্যাটফর্ম বিজ্ঞাপনের মানের ক্রম নির্ধারণ করে না, তাই {place}-এ বর্তমানে সবচেয়ে বেশি দেখা {label} এখানে দেখানো হয়েছে{date}, {scope}, যোগাযোগের আগে তুলনার জন্য বিজ্ঞাপনদাতাদের প্রকাশিত দামসহ।",
        "date": " {date} পর্যন্ত",
        "scope_sample": "{count}টি বিজ্ঞাপনের মধ্যে সর্বশেষ {sample}টির মধ্যে",
        "scope_all_cheapest": "শহরের {count}টি লাইভ বিজ্ঞাপনের মধ্যে",
        "scope_all_best": "{count}টি লাইভ বিজ্ঞাপনের মধ্যে",
    },
    "fr": {
        "cheapest": "Les {label} les moins chers actuellement annoncés à {place}{date} sont « {title} » à {price} {currency}, {scope}. Le classement ci-dessous est par prix croissant, et les prix sont ceux publiés par les annonceurs.",
        "cheapest_none": "Il n'y a pas assez de prix annoncés pour classer les {label} les moins chers à {place}{date} ; {count} annonces actives sont actuellement disponibles.",
        "best": "La plateforme ne classe pas la qualité des annonces, donc les {label} les plus consultés actuellement à {place}{date} sont affichés ici, {scope}, avec les prix annoncés tels que publiés par les annonceurs pour comparer avant de contacter.",
        "date": " au {date}",
        "scope_sample": "parmi les {sample} dernières annonces sur {count}",
        "scope_all_cheapest": "parmi {count} annonces actives dans la ville",
        "scope_all_best": "parmi {count} annonces actives",
    },
}


def answer_intro(kind: str, category_label_localized: str, city_name: str,
                 capsule: Optional[dict], top: list, country: str,
                 lang: str = "ar") -> str:
    lang = bot_lang(lang)
    if lang == "ar":
        return answer_intro_ar(kind, category_label_localized, city_name,
                               capsule, top, country)
    t = _ANSWER_INTRO_I18N[lang]
    capsule = capsule or {}
    count = int(capsule.get("count") or 0)
    updated = capsule.get("updated_at") or ""
    date_part = t["date"].format(date=updated) if updated else ""
    currency = COUNTRY_CURRENCY.get(
        str(country or "").upper(), ("", ""))[1]
    scope = (t["scope_sample"].format(sample=capsule.get("sample_n"),
                                      count=count)
             if capsule.get("truncated") else None)
    if kind == "cheapest":
        priced = [(priced_value_in_market(item, country), item)
                  for item in top or []]
        priced = [(price, item) for price, item in priced if price]
        if priced:
            price, item = min(priced, key=lambda pair: pair[0])
            title = str(item.get("title")
                        or bot_strings(lang)["listing"]).strip()
            return t["cheapest"].format(
                label=category_label_localized, place=city_name,
                date=date_part, title=title, price=_fmt_amount(price),
                currency=currency,
                scope=scope or t["scope_all_cheapest"].format(count=count))
        return t["cheapest_none"].format(
            label=category_label_localized, place=city_name,
            date=date_part, count=count)
    return t["best"].format(
        label=category_label_localized, place=city_name, date=date_part,
        scope=scope or t["scope_all_best"].format(count=count))


_CURRENCY_SYMBOL_TO_CODE = {symbol: code for symbol, code
                            in COUNTRY_CURRENCY.values()}
_PRICE_I18N = {
    "en": {"after_interview": "Set after the interview",
           "on_request": "Price on contact", "free": "Free",
           "auction": "Auction", "auction_bid": "Auction: {amount} {currency}",
           "from": "From {amount} {currency}",
           "negotiable": " — negotiable",
           "periods": {"monthly": "per month", "annual": "per year",
                       "yearly": "per year", "daily": "per day",
                       "hourly": "per hour", "per_visit": "per visit",
                       "per_task": "per task", "per_m2": "per m²",
                       "subscription": "subscription"}},
    "ur": {"after_interview": "انٹرویو کے بعد طے ہوگی",
           "on_request": "قیمت رابطے پر", "free": "مفت",
           "auction": "نیلامی", "auction_bid": "نیلامی: {amount} {currency}",
           "from": "{amount} {currency} سے شروع",
           "negotiable": " — قابلِ گفت و شنید",
           "periods": {"monthly": "ماہانہ", "annual": "سالانہ",
                       "yearly": "سالانہ", "daily": "روزانہ",
                       "hourly": "فی گھنٹہ", "per_visit": "فی وزٹ",
                       "per_task": "فی کام", "per_m2": "فی مربع میٹر",
                       "subscription": "رکنیت"}},
    "hi": {"after_interview": "साक्षात्कार के बाद तय होगा",
           "on_request": "संपर्क पर कीमत", "free": "मुफ़्त",
           "auction": "नीलामी", "auction_bid": "नीलामी: {amount} {currency}",
           "from": "{amount} {currency} से शुरू",
           "negotiable": " — मोलभाव योग्य",
           "periods": {"monthly": "प्रति माह", "annual": "प्रति वर्ष",
                       "yearly": "प्रति वर्ष", "daily": "प्रति दिन",
                       "hourly": "प्रति घंटा", "per_visit": "प्रति विज़िट",
                       "per_task": "प्रति कार्य", "per_m2": "प्रति वर्ग मीटर",
                       "subscription": "सदस्यता"}},
    "bn": {"after_interview": "সাক্ষাৎকারের পর নির্ধারিত হবে",
           "on_request": "যোগাযোগে দাম", "free": "বিনামূল্যে",
           "auction": "নিলাম", "auction_bid": "নিলাম: {amount} {currency}",
           "from": "{amount} {currency} থেকে শুরু",
           "negotiable": " — আলোচনা সাপেক্ষে",
           "periods": {"monthly": "প্রতি মাসে", "annual": "প্রতি বছরে",
                       "yearly": "প্রতি বছরে", "daily": "প্রতিদিন",
                       "hourly": "প্রতি ঘণ্টায়", "per_visit": "প্রতি সাক্ষাতে",
                       "per_task": "প্রতি কাজে", "per_m2": "প্রতি বর্গমিটারে",
                       "subscription": "সাবস্ক্রিপশন"}},
    "fr": {"after_interview": "Fixé après l'entretien",
           "on_request": "Prix sur contact", "free": "Gratuit",
           "auction": "Enchère", "auction_bid": "Enchère : {amount} {currency}",
           "from": "À partir de {amount} {currency}",
           "negotiable": " — négociable",
           "periods": {"monthly": "par mois", "annual": "par an",
                       "yearly": "par an", "daily": "par jour",
                       "hourly": "par heure", "per_visit": "par visite",
                       "per_task": "par tâche", "per_m2": "par m²",
                       "subscription": "abonnement"}},
}


def _currency_code_of(value, listing: dict) -> str:
    stated = str(value or "").strip()
    if stated in _CURRENCY_SYMBOL_TO_CODE:
        return _CURRENCY_SYMBOL_TO_CODE[stated]
    if stated and all(ord(ch) < 128 for ch in stated):
        return stated
    code = str(listing.get("currency_code") or "").strip()
    return code or "SAR"


def price_text(listing: dict, lang: str = "ar") -> str:
    """price_text_ar in `lang`; same honesty branches, ISO currency."""
    lang = bot_lang(lang)
    if lang == "ar":
        return price_text_ar(listing)
    t = _PRICE_I18N[lang]
    fields = _fields_of(listing)
    category = listing.get("category")
    if category == "jobs":
        low = (_num(fields.get("salary_min"))
               or _num(fields.get("expected_salary_min"))
               or _num(fields.get("expected_salary")))
        high = _num(fields.get("salary_max")) or _num(
            fields.get("expected_salary_max"))
        if not low and not high:
            return t["after_interview"]
        currency = _currency_code_of(
            fields.get("salary_currency") or listing.get("currency"),
            listing)
        amount = low or high
        text = f"{amount:,.0f}"
        if low and high and high != low:
            text += f" – {high:,.0f}"
        period = t["periods"].get(str(fields.get("salary_period") or ""))
        return f"{text} {currency}" + (f" {period}" if period else "")
    if category == "services":
        rate = _num(listing.get("price")) or _num(fields.get("rate"))
        if not rate:
            return t["on_request"]
        currency = _currency_code_of(listing.get("currency"), listing)
        period = t["periods"].get(str(fields.get("pricing_type") or ""))
        return t["from"].format(amount=f"{rate:,.0f}",
                                currency=currency) + (
            f" {period}" if period else "")
    if is_auction_listing(listing):
        bid = _num(listing.get("price"))
        if not bid:
            return t["auction"]
        return t["auction_bid"].format(
            amount=f"{bid:,.0f}",
            currency=_currency_code_of(listing.get("currency"), listing))
    mode = price_mode_of(listing)
    if mode == "free":
        return t["free"]
    if mode == "on_request":
        return t["on_request"]
    price = listing.get("price")
    currency = _currency_code_of(listing.get("currency"), listing)
    try:
        number = float(price)
    except (TypeError, ValueError, OverflowError):
        return t["on_request"]
    if not math.isfinite(number):
        return t["on_request"]
    text = (f"{number:,.0f} {currency}" if number == int(number)
            else f"{number:,.2f} {currency}")
    return text + (t["negotiable"] if mode == "negotiable" else "")


def lang_url(url: str, lang: str) -> str:
    """Same URL in `lang`: Arabic is the bare canonical, other
    languages ride ?lang= (preserving country_code etc.)."""
    lang = bot_lang(lang)
    base = str(url or "")
    if lang == "ar":
        return base
    separator = "&" if "?" in base else "?"
    return f"{base}{separator}lang={lang}"

def _fmt_amount(value) -> str:
    number = float(value)
    return f"{number:,.0f}" if number == int(number) else f"{number:,.2f}"


def _currency_matches(listing: dict, fields: dict, currency: str,
                      currency_code: str, *extra_keys) -> bool:
    """True when a listing's stated currency is the page country's.

    Missing currency inherits the market (single-country page); a
    stated foreign currency never feeds this country's median/range —
    mixing EGP and SAR figures into one "median" is fabricated data.
    """
    stated = []
    for source, key in ((listing, "currency_code"), (listing, "currency"),
                        *[(fields, k) for k in extra_keys]):
        value = str(source.get(key) or "").strip()
        if value:
            stated.append(value)
    if not stated:
        return True
    return any(value in (currency, currency_code) for value in stated) \
        and not any(value not in (currency, currency_code)
                    for value in stated)


def fact_capsule(page_type: str, count: int, sample: list,
                 country: str, place_name: str,
                 category: Optional[str] = None,
                 updated_at: Optional[str] = None,
                 facet_groups: Optional[list] = None) -> dict:
    """Live fact capsule from our own public listings (plan §5.9).

    `sample` is a bounded newest-first slice of the matching listings
    (server caps it); when it is smaller than `count`, price/salary
    stats are labelled as based on that sample, never presented as
    whole-market figures. Honesty rules:
    * jobs: salary stats only, from salary_min/max — listing.price is
      never a salary; no salary disclosed => no figure at all. Only
      monthly salaries in the page country's currency are pooled
      (annual/hourly/foreign figures are disclosed, never averaged
      into a monthly median).
    * commercial: only fixed/negotiable priced listings in the page
      country's currency (and never auctions, whose price is a bid)
      feed range/median; free and on_request are counted and
      disclosed, never priced. Services rates carry mixed pricing
      periods (hourly/per-visit/monthly), so they are disclosed as a
      count, never pooled into a median.
    * range/median need >= CAPSULE_MIN_PRICED priced listings.
    `facet_groups` is [(heading, [(label, n), ...]), ...] of local
    breakdowns (districts/cities/subcategories/models/sectors). The
    capsule is "distinct local text" when at least one data-driven
    local fact exists beyond count+date (price/salary stats, a facet
    breakdown, or priced/free/on-request/salary disclosure counts):
    the numbers are this place's own, which is what separates it from
    a templated doorway paragraph. The sitemap gate (count+sellers)
    relies on the server capsule always carrying that disclosure.
    """
    country = str(country or "").upper()
    currency, currency_code = COUNTRY_CURRENCY.get(country, ("", ""))
    sample = list(sample or [])
    is_jobs = page_type in ("jobs-segment", "jobs-city") \
        or category == "jobs"
    is_services = category == "services"
    priced, salary_points = [], []
    salary_low, salary_high = [], []
    free_count = on_request_count = 0
    rate_count = foreign_count = salary_disclosed = 0
    for listing in sample:
        fields = _fields_of(listing)
        if is_jobs:
            low = _num(fields.get("salary_min")) or _num(
                fields.get("expected_salary_min"))
            high = _num(fields.get("salary_max")) or _num(
                fields.get("expected_salary_max"))
            if low or high:
                salary_disclosed += 1
                period = _SALARY_UNITS.get(
                    str(fields.get("salary_period") or "monthly").strip(),
                    "MONTH")
                if period != "MONTH" or not _currency_matches(
                        listing, fields, currency, currency_code,
                        "salary_currency"):
                    continue
                salary_points.append(
                    (low + high) / 2 if low and high else (low or high))
                if low:
                    salary_low.append(low)
                if high:
                    salary_high.append(high)
            continue
        if is_auction_listing(listing):
            on_request_count += 1
            continue
        mode = price_mode_of(listing)
        if mode == "free":
            free_count += 1
        elif mode == "on_request":
            on_request_count += 1
        elif is_services or str(listing.get("category") or "") == "services":
            if _num(listing.get("price")) or _num(fields.get("rate")):
                rate_count += 1
            else:
                on_request_count += 1
        else:
            price = _num(listing.get("price"))
            if not price:
                on_request_count += 1
            elif _currency_matches(listing, fields, currency,
                                   currency_code):
                priced.append(price)
            else:
                foreign_count += 1
    values = salary_points if is_jobs else priced
    stats = None
    if len(values) >= CAPSULE_MIN_PRICED:
        low = min(salary_low or values) if is_jobs else min(values)
        high = max(salary_high or values) if is_jobs else max(values)
        stats = {"n": len(values), "min": low, "max": high,
                 "median": statistics.median(values),
                 "currency": currency, "currency_code": currency_code,
                 "kind": "salary" if is_jobs else "price",
                 "period": "monthly" if is_jobs else None}
    updated = str(updated_at or "")[:10]
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", updated):
        stamps = [str(item.get("updated_at") or "")[:10]
                  for item in sample]
        stamps = [s for s in stamps
                  if re.fullmatch(r"\d{4}-\d{2}-\d{2}", s)]
        updated = max(stamps) if stamps else ""
    facets, facets_i18n = [], []
    for group in facet_groups or []:
        heading, entries = group[0], group[1]
        labels_i18n = group[2] if len(group) > 2 else None
        clean = [(str(label), int(n)) for label, n in entries
                 if str(label).strip() and int(n) > 0][:8]
        if len(clean) >= 2:
            facets.append((heading, clean))
            facets_i18n.append(
                {"labels": labels_i18n} if labels_i18n else {})
    local_facts = len(facets) + (1 if stats else 0) + (1 if (
        priced or salary_points or salary_disclosed or free_count
        or on_request_count or rate_count or foreign_count) else 0)
    truncated = count > len(sample)
    unit = "وظيفة" if is_jobs else "إعلانًا"
    sentences = [f"يوجد حاليًا {count} {unit} في {place_name}"]
    if updated:
        sentences[0] += f"، وآخر تحديث بتاريخ {updated}"
    sentences[0] += "."
    if stats:
        scope = (f"بين أحدث {len(sample)} {unit}" if truncated
                 else "بين الإعلانات الحالية")
        if is_jobs:
            sentences.append(
                f"الرواتب الشهرية المعلنة {scope} ({stats['n']} وظيفة "
                f"براتب شهري مذكور) تتراوح بين "
                f"{_fmt_amount(stats['min'])} و"
                f"{_fmt_amount(stats['max'])} {currency} شهريًا، "
                f"والوسيط {_fmt_amount(stats['median'])} {currency} "
                f"شهريًا.")
        else:
            sentences.append(
                f"الأسعار المعلنة {scope} ({stats['n']} إعلانًا بسعر "
                f"محدد) تتراوح بين {_fmt_amount(stats['min'])} و"
                f"{_fmt_amount(stats['max'])} {currency}، والوسيط "
                f"{_fmt_amount(stats['median'])} {currency}.")
    elif is_jobs:
        sentences.append(
            f"منها {salary_disclosed} وظيفة تذكر الراتب صراحة."
            if salary_disclosed else
            "الرواتب تُحدد بعد المقابلة في هذه الوظائف.")
    elif priced:
        sentences.append(
            f"منها {len(priced)} إعلانًا بسعر محدد معلن.")
    elif rate_count:
        sentences.append(
            f"منها {rate_count} خدمة بسعر بداية معلن.")
    elif foreign_count:
        sentences.append("الأسعار معلنة بعملات أخرى غير عملة السوق.")
    elif on_request_count:
        sentences.append("الأسعار عند التواصل مع المعلنين.")
    if rate_count and stats:
        sentences.append(f"منها {rate_count} خدمة بسعر بداية معلن.")
    if free_count:
        sentences.append(f"منها {free_count} إعلانًا مجانيًا.")
    for heading, entries in facets:
        listed = "، ".join(f"{label} ({n})" for label, n in entries[:5])
        scope = f" (بين أحدث {len(sample)})" if truncated else ""
        sentences.append(f"{heading}{scope}: {listed}.")
    return {
        "count": count, "sample_n": len(sample), "truncated": truncated,
        "updated_at": updated or None, "stats": stats,
        "priced_count": len(values), "free_count": free_count,
        "on_request_count": on_request_count, "facets": facets,
        "distinct_local_text": local_facts >= 1,
        "text_ar": " ".join(sentences),
        # Structured facts capsule_text() renders per language.
        "place_name": place_name, "is_jobs": is_jobs,
        "salary_disclosed": salary_disclosed, "rate_count": rate_count,
        "foreign_count": foreign_count, "currency_code": currency_code,
        "facets_i18n": facets_i18n,
    }

def landing_seo_html(site: str, *, page_type: str, heading: str,
                     canonical_path: str, country: str, count: int,
                     listings: list, listing_url_of,
                     capsule: Optional[dict] = None,
                     distinct_sellers: Optional[int] = None,
                     alternates: Optional[list] = None,
                     link_blocks: Optional[list] = None,
                     breadcrumb: Optional[list] = None,
                     about: Optional[dict] = None,
                     description: Optional[str] = None,
                     intro: Optional[str] = None,
                     listings_heading: Optional[str] = None,
                     lang: str = "ar",
                     localized: bool = False,
                     capsule_place: Optional[str] = None) -> str:
    """Bot/agent HTML for one S3 landing page.

    `localized=True` asserts the caller supplied a heading (and any
    intro) in `lang`; the capsule/price/chrome are generated here in
    `lang` from the same facts. Only then, and only when the page
    clears the index gate, does the document earn per-language
    canonical + hreflang alternates (?lang= variants, Arabic bare).
    Without it the canonical/hreflang stay on the Arabic document.

    `alternates` is [(hreflang, absolute_url)] for reciprocal
    equivalents that are themselves indexable (other-country model /
    sector pages, ar-{CC}, self included by the caller); when None
    the page is its own only equivalent (ar self). x-default always
    points at the canonical. No alternate is ever emitted for a
    language/country page that is not published and indexable (no
    doorway hreflang, and never an alternate to a noindex page).
    """
    site = str(site or "").rstrip("/")
    lang = bot_lang(lang)
    t = bot_strings(lang)
    if listings_heading is None:
        listings_heading = t["latest"]
    else:
        listings_heading = localize_block_heading(listings_heading, lang)
    canonical = site + canonical_path
    gate = landing_gate(page_type, count, distinct_sellers, capsule)
    earn_hreflang = bool(localized and gate["indexable"])
    canonical_current = lang_url(canonical, lang) if earn_hreflang \
        else canonical
    robots = ("index, follow, max-snippet:-1" if gate["indexable"]
              else "noindex, follow")
    title = f"{heading} | {t['brand']}"
    if not description:
        description = capsule_text(capsule, lang, capsule_place) or t["desc"].format(
            heading=heading, count=count)
    shown, item_list = _listing_items_html(
        listings, listing_url_of, image_context=heading, lang=lang)
    og_image = next((item["image"] for item in item_list
                     if item.get("image")), "")
    document = {
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        "@id": canonical_current,
        "url": canonical_current,
        "name": title,
        "description": description,
        "inLanguage": lang,
        "isPartOf": website_ref(site),
        "publisher": publisher_ref(site),
        "mainEntity": {"@type": "ItemList", "numberOfItems": count,
                       "itemListElement": item_list},
    }
    if about:
        document["about"] = about
    crumbs = breadcrumb or [(t["brand"], f"{site}/"), (heading, canonical)]
    if lang != "ar":
        crumbs = [(label, lang_url(url, lang)
                   if str(url).startswith(site) else url)
                  for label, url in crumbs]
    breadcrumb_schema = {
        "@context": "https://schema.org", "@type": "BreadcrumbList",
        "itemListElement": [
            {"@type": "ListItem", "position": i, "name": label,
             "item": url}
            for i, (label, url) in enumerate(crumbs, start=1)],
    }
    schema_json = json.dumps(
        [document, breadcrumb_schema, *site_schema(site)],
        ensure_ascii=False).replace("<", "\\u003c")
    alternate_tags = []
    base_alternates = alternates
    if earn_hreflang and not base_alternates:
        base_alternates = [("ar", canonical)]
    if base_alternates is not None:
        seen = set()
        expanded = []
        for hreflang, url in base_alternates:
            expanded.append((hreflang, url))
            if earn_hreflang:
                # Reciprocal language variants of every indexable
                # country equivalent (ar-SA -> en-SA, ur-SA, ...).
                cc = (hreflang.split("-", 1)[1]
                      if "-" in hreflang else None)
                for other in BOT_LANGUAGES[1:]:
                    expanded.append((
                        f"{other}-{cc}" if cc else other,
                        lang_url(url, other)))
        for hreflang, url in expanded:
            if hreflang in seen:
                continue
            seen.add(hreflang)
            alternate_tags.append(
                f'<link rel="alternate" hreflang="{html_escape(hreflang, quote=True)}" '
                f'href="{html_escape(url, quote=True)}" />')
    else:
        alternate_tags.append(
            f'<link rel="alternate" hreflang="ar" '
            f'href="{html_escape(canonical, quote=True)}" />')
    alternate_tags.append(
        f'<link rel="alternate" hreflang="x-default" '
        f'href="{html_escape(canonical, quote=True)}" />')
    blocks_html = ""
    for block_heading, links in link_blocks or []:
        if not links:
            continue
        items = "".join(
            f'<li><a href="{html_escape(lang_url(url, lang) if lang != "ar" and str(url).startswith(site) else url, quote=True)}">'
            f'{html_escape(label, quote=True)}</a></li>'
            for label, url in links)
        blocks_html += (
            f"<h2>{html_escape(localize_block_heading(block_heading, lang), quote=True)}</h2>"
            f"<ul>{items}</ul>")
    capsule_localized = capsule_text(capsule, lang, capsule_place)
    capsule_html = (
        f'<p class="fact-capsule">{html_escape(capsule_localized, quote=True)}</p>'
        if capsule_localized else "")
    intro_html = (
        f'<p class="answer-intro">{html_escape(intro, quote=True)}</p>'
        if intro else "")
    og_image_tag = (
        f'<meta property="og:image" content="{html_escape(og_image, quote=True)}" />\n'
        if og_image else "")
    return f'''<!doctype html>
<html lang="{lang}" dir="{bot_dir(lang)}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="{robots}" />
<title>{html_escape(title, quote=True)}</title>
<meta name="description" content="{html_escape(description, quote=True)}" />
<link rel="canonical" href="{html_escape(canonical_current, quote=True)}" />
{chr(10).join(alternate_tags)}
<meta property="og:type" content="website" />
<meta property="og:title" content="{html_escape(title, quote=True)}" />
<meta property="og:description" content="{html_escape(description, quote=True)}" />
<meta property="og:url" content="{html_escape(canonical_current, quote=True)}" />
{og_image_tag}<script type="application/ld+json">{schema_json}</script>
</head>
<body>
<main>
<nav aria-label="Breadcrumb"><a href="{html_escape(site + '/', quote=True)}">{html_escape(t["brand"], quote=True)}</a> › <span>{html_escape(heading, quote=True)}</span></nav>
<h1>{html_escape(heading, quote=True)}</h1>
{intro_html}
{capsule_html}
<h2>{html_escape(listings_heading, quote=True)}</h2>
<ul>{shown}</ul>
{blocks_html}
</main>
</body>
</html>'''


def landing_agent_markdown(site: str, *, heading: str,
                           canonical_path: str, count: int,
                           listings: list, listing_url_of,
                           capsule: Optional[dict] = None,
                           intro: Optional[str] = None,
                           listings_heading: Optional[str] = None,
                           link_blocks: Optional[list] = None,
                           lang: str = "ar",
                           capsule_place: Optional[str] = None) -> str:
    site = str(site or "").rstrip("/")
    lang = bot_lang(lang)
    t = bot_strings(lang)
    if listings_heading is None:
        listings_heading = t["latest"]
    else:
        listings_heading = localize_block_heading(listings_heading, lang)
    canonical = lang_url(site + canonical_path, lang)
    lines = [
        "---",
        f"title: {json.dumps(heading + ' | ' + t['brand'], ensure_ascii=False)}",
        f"url: {json.dumps(canonical, ensure_ascii=False)}",
        f"language: {lang}",
        "content_signal: ai-train=no, search=yes, ai-input=yes",
        "---", "", f"# {_md_escape(heading)}", "",
    ]
    if intro:
        lines += [_md_escape(intro), ""]
    capsule_localized = capsule_text(capsule, lang, capsule_place)
    if capsule_localized:
        lines += [_md_escape(capsule_localized), ""]
    lines += [t["count_line"].format(count=count), "",
              f"## {_md_escape(listings_heading)}", ""]
    for listing in listings:
        url = listing_url_of(listing)
        if url:
            lines.append(
                f"- [{_md_escape(listing.get('title') or t['listing'])}]"
                f"({url}) — {_md_escape(price_text(listing, lang))}")
    # Internal links ride along in markdown too (bot/agent parity:
    # the HTML link blocks were invisible to markdown agents).
    for block_heading, links in link_blocks or []:
        if not links:
            continue
        lines += ["", f"## {_md_escape(localize_block_heading(block_heading, lang))}", ""]
        for label, url in links:
            shown_url = (lang_url(url, lang)
                         if lang != "ar" and str(url).startswith(site)
                         else url)
            lines.append(f"- [{_md_escape(label)}]({shown_url})")
    return "\n".join(lines).strip() + "\n"


def indexable_child_links(children: list, page_type: str,
                          limit: int = 200) -> list:
    """Parent -> child internal links, indexable children only.

    `children` is [(label, path, count, distinct_sellers)] already
    aggregated by the caller. Only gate-clearing children are linked,
    so every indexed landing is reachable from its parent (no orphans)
    and no link equity is spent on thin noindex pages. Sorted by
    inventory desc; the cap is generous (200) because bot HTML links
    are cheap and a lower cap would orphan indexed children — the
    sitemap remains the discovery backstop beyond the cap.
    """
    ranked = sorted(children, key=lambda row: -int(row[2] or 0))
    links = []
    for label, path, count, sellers in ranked:
        if landing_gate(page_type, int(count or 0), sellers)["indexable"]:
            links.append((label, path))
        if len(links) >= limit:
            break
    return links


# Sentinel the server aggregation projects as a facet min when a
# group has no non-empty value (see server._SITEMAP_GROUP_TAIL).
_CAPSULE_FACET_NONE = "\uffff\uffff"


def _row_capsule(row: dict):
    """Capsule evidence carried by one aggregation row, or None.

    Preferred shape is the server projection ``capsule_facts``:
    {salary_n, district_min, district_max, city_min, city_max,
    sectors} — salary-disclosed count, trimmed district/city
    min/max (min < max iff >=2 distinct values, the facet test in
    fact_capsule) and the raw chosen sector values (subcategory or
    legacy industry, resolved here). Legacy rows may instead carry
    a ``capsule`` dict or a bare ``distinct_local_text`` flag.
    """
    facts = row.get("capsule_facts")
    if isinstance(facts, dict):
        return {"facts": facts}
    if row.get("capsule") is not None:
        return row.get("capsule")
    return row.get("distinct_local_text")


def _capsule_facet_bound(value, *, is_min: bool):
    """Normalised facet min/max from a projection, or None."""
    text = str(value or "").strip()
    if not text or text == _CAPSULE_FACET_NONE:
        return None
    return text


def _merge_group(table: dict, key, count: int, sellers, last,
                 image=None, image_title=None, capsule=None):
    entry = table.setdefault(key, {"n": 0, "sellers": set(),
                                   "sellers_known": False,
                                   "last": None, "image": None,
                                   "image_title": None,
                                   "capsule_known": False,
                                   "distinct_local_text": False,
                                   "capsule_stats": None,
                                   "capsule_facts_known": False,
                                   "capsule_salary_n": 0,
                                   "capsule_district_min": None,
                                   "capsule_district_max": None,
                                   "capsule_city_min": None,
                                   "capsule_city_max": None,
                                   "capsule_sectors": set()})
    if capsule is not None:
        # Capsule parity: a merged group's sample is the union of its
        # constituents', so capsule evidence unions too (salary
        # counts add, facet bounds widen, sector values accumulate;
        # a legacy distinct flag ORs, never ANDs). Two constituents
        # with one district each therefore merge into a two-district
        # facet exactly as the page sample would.
        entry["capsule_known"] = True
        if isinstance(capsule, dict):
            entry["distinct_local_text"] = bool(
                entry["distinct_local_text"]
                or capsule.get("distinct_local_text"))
            entry["capsule_stats"] = (entry["capsule_stats"]
                                      or capsule.get("stats"))
            facts = capsule.get("facts")
            if isinstance(facts, dict):
                entry["capsule_facts_known"] = True
                try:
                    entry["capsule_salary_n"] += int(
                        facts.get("salary_n") or 0)
                except (TypeError, ValueError):
                    pass
                for facet in ("district", "city"):
                    low = _capsule_facet_bound(
                        facts.get(f"{facet}_min"), is_min=True)
                    high = _capsule_facet_bound(
                        facts.get(f"{facet}_max"), is_min=False)
                    if low is not None and (
                            entry[f"capsule_{facet}_min"] is None
                            or low < entry[f"capsule_{facet}_min"]):
                        entry[f"capsule_{facet}_min"] = low
                    if high is not None and (
                            entry[f"capsule_{facet}_max"] is None
                            or high > entry[f"capsule_{facet}_max"]):
                        entry[f"capsule_{facet}_max"] = high
                for raw in facts.get("sectors") or []:
                    sector = resolve_sector(str(raw or ""))
                    if sector and len(entry["capsule_sectors"]) < 32:
                        entry["capsule_sectors"].add(sector)
        else:
            entry["distinct_local_text"] = bool(
                entry["distinct_local_text"] or capsule)
    entry["n"] += int(count or 0)
    if sellers is not None:
        entry["sellers_known"] = True
    if isinstance(sellers, (list, tuple, set)):
        entry["sellers"].update(str(s) for s in sellers if s)
    elif sellers is not None:
        # Count-only rows (legacy): keep the max as a lower bound.
        entry["sellers"].update(
            f"__count_{i}" for i in range(int(sellers or 0)))
    stamp = str(last or "")[:10]
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", stamp) and (
            entry["last"] is None or stamp > entry["last"]):
        entry["last"] = stamp
    if (image and str(image).startswith(("https://", "http://"))
            and not entry["image"]):
        entry["image"] = image
        entry["image_title"] = image_title
    return entry


def _entry_capsule_distinct(entry: dict, jobs: bool,
                            country=None) -> bool:
    """Distinct-local-fact verdict from merged capsule evidence.

    Mirrors fact_capsule: a non-jobs capsule always carries a
    disclosure count (priced/free/on-request/rate/foreign — every
    commercial listing increments one), so any projected group is
    distinct. A jobs capsule is distinct only with a disclosed
    salary or a >=2-value facet (district/city/sector label). The
    mixed city page is non-jobs (category=None on the page) even
    when its listings are all jobs, so callers pass jobs=False
    there. A legacy distinct flag ORs over the projection.
    """
    if entry.get("distinct_local_text"):
        return True
    if not entry.get("capsule_facts_known"):
        return False
    if not jobs:
        return entry.get("n", 0) > 0
    if entry.get("capsule_salary_n"):
        return True
    for facet in ("district", "city"):
        low = entry.get(f"capsule_{facet}_min")
        high = entry.get(f"capsule_{facet}_max")
        if low is not None and high is not None and low < high:
            return True
    labels = {sector_label_ar(sector, country)
              for sector in entry.get("capsule_sectors") or []}
    return len(labels) >= 2


def _entry_gate(page_type: str, entry: dict, jobs: bool = False,
                country=None) -> dict:
    """Gate for an aggregated sitemap entry, page-gate parity.

    Unknown sellers fail closed (landing_gate). Capsule parity: the
    server aggregations project capsule facts (``capsule_facts``,
    merged by _merge_group), so a sitemap row cannot clear a gate
    its page would fail for lack of distinct local facts. Residual:
    the projection covers the whole group while the page capsule
    samples the newest 500, so a jobs group whose salary/facet
    diversity sits only beyond that sample can still enter — the
    reverse (an indexable page missing) cannot happen from the
    projection. Rows without any capsule evidence keep the legacy
    count+sellers verdict.
    """
    sellers = len(entry["sellers"]) if entry.get("sellers_known") else None
    capsule = None
    if entry.get("capsule_known"):
        capsule = {"distinct_local_text":
                   _entry_capsule_distinct(entry, jobs, country),
                   "stats": entry.get("capsule_stats")}
    return landing_gate(page_type, entry["n"], sellers, capsule)


def landing_sitemap_rows(model_rows: list, sector_rows: list,
                         city_name_ids=None) -> list:
    """Sitemap entries for S3 landings clearing the gate.

    Inputs are raw aggregation rows (stored values, one per country x
    city-candidate group; see _row_city_scopes for row shapes):
      model_rows:  {_id:{category,country,city_candidate|city_id|
                    city_only+city_name, brand/make/car_brand/
                    phone_brand, model/car_model/phone_model}, n,
                    sellers:[user_id...] (capped slice), last,
                    image, image_title}
      sector_rows: {_id:{country,city...,sector,industry}, ...} where
                    sector is the stored subcategory and industry the
                    legacy custom_fields.industry value.
    Stored variants of one catalog model/sector merge before gating.
    Brand/model and sector/industry are expanded across every stored
    key/value the landing query dual-reads, so a listing the page
    counts is never missing from the sitemap/child-link gate (orphan)
    and vice versa. Output dicts: {path, priority, lastmod,
    images:[(url,alt)], alternates:[(hreflang,path)]} — alternates
    only to other-country equivalents that are themselves indexable
    (reciprocal by construction: every member lists the same
    indexable set). City rows still need server-side node validation
    (existence + country) before publication.
    """
    models, sectors = {}, {}
    for row in model_rows or []:
        key = row.get("_id") or {}
        category = str(key.get("category") or "").lower()
        country = str(key.get("country") or "").upper()
        if country not in SUPPORTED_COUNTRIES:
            continue
        brand_values = [key.get(k) for k in
                        ("brand", "make", "car_brand", "phone_brand")]
        model_values = [key.get(k) for k in
                        ("model", "car_model", "phone_model")]
        resolved_pairs = set()
        for brand_value in brand_values:
            for model_value in model_values:
                resolved = canonical_model_value(
                    category, brand_value, model_value)
                if resolved:
                    resolved_pairs.add(resolved)
        if not resolved_pairs:
            continue
        city_ids = _row_city_scopes(key, country, city_name_ids)
        scopes = []
        if not key.get("city_only") and not (
                "city_candidate" in key and key.get("city_candidate")):
            scopes.append(("country", None))
        scopes += [("city", city_id) for city_id in city_ids]
        for make, model in resolved_pairs:
            for scope, city in scopes:
                _merge_group(models, (scope, category, make, model,
                                      country, city),
                             row.get("n"), row.get("sellers"),
                             row.get("last"), row.get("image"),
                             row.get("image_title"),
                             capsule=_row_capsule(row))
    for row in sector_rows or []:
        key = row.get("_id") or {}
        country = str(key.get("country") or "").upper()
        if country not in SUPPORTED_COUNTRIES:
            continue
        resolved_sectors = set()
        for raw in (key.get("sector"), key.get("industry")):
            sector = resolve_sector(str(raw or ""))
            if sector:
                resolved_sectors.add(sector)
        if not resolved_sectors:
            continue
        city_ids = _row_city_scopes(key, country, city_name_ids)
        scopes = []
        if not key.get("city_only") and not (
                "city_candidate" in key and key.get("city_candidate")):
            scopes.append(("country", None))
        scopes += [("city", city_id) for city_id in city_ids]
        for sector in resolved_sectors:
            for scope, city in scopes:
                _merge_group(sectors, (scope, sector, country, city),
                             row.get("n"), row.get("sellers"),
                             row.get("last"), row.get("image"),
                             row.get("image_title"),
                             capsule=_row_capsule(row))

    def emit(table, page_type_of, path_of, priority_of, group_of,
             jobs=False):
        indexable = {}
        for key, entry in table.items():
            page_type = page_type_of(key)
            if _entry_gate(page_type, entry, jobs=jobs,
                           country=key[-2])["indexable"]:
                indexable[key] = entry
        out = []
        for key in sorted(indexable, key=lambda k: path_of(k)):
            entry = indexable[key]
            alternates = []
            if key[0] == "city":
                # A city page's only equivalent is itself (ar self),
                # matching the bot HTML hreflang.
                alternates = [("ar", path_of(key))]
            if key[0] == "country":
                group = group_of(key)
                for other in sorted(indexable):
                    if other[0] == "country" and group_of(other) == group:
                        alternates.append(
                            (f"ar-{other[-2]}", path_of(other)))
            images = ([(entry["image"], entry["image_title"] or "")]
                      if entry["image"] else [])
            out.append({"path": path_of(key),
                        "priority": priority_of(key),
                        "lastmod": entry["last"], "images": images,
                        "alternates": alternates, "n": entry["n"],
                        "country": key[-2], "city_id": key[-1]})
        return out

    model_out = emit(
        models,
        lambda k: "make-model" if k[0] == "country" else "city-make-model",
        lambda k: model_path(k[1], k[2], k[3], country=k[4],
                             city_id=k[5]),
        lambda k: 0.7 if k[0] == "country" else 0.6,
        lambda k: (k[1], k[2], k[3]))
    sector_out = emit(
        sectors,
        lambda k: "jobs-segment" if k[0] == "country" else "jobs-city",
        lambda k: sector_path(k[1], country=k[2], city_id=k[3]),
        lambda k: 0.7 if k[0] == "country" else 0.6,
        lambda k: (k[1],), jobs=True)
    return model_out + sector_out


# ---- S5 slice A: market price reports + buying guides -------------------
# Market reports publish median/mean/quartiles of asking prices from
# OUR OWN public listings in one country-isolated scope:
#   model x country  /market/{cars|phones}/{make}/{model}?country_code={CC}
#   model x city     /city/{city_id}/market/{cars|phones}/{make}/{model}
#   category x city  /market/city/{city_id}/{category}
# Dataset = public listings published in the last REPORT_WINDOW_DAYS
# days; figures come from a bounded newest-first sample (labelled
# when truncated) while the publication gate uses exact window counts
# (priced listings + distinct priced sellers), so sitemap/link gate
# == page gate. Below the gate the page is 200 noindex,follow with an
# honest insufficient-data note and NO median claim; zero inventory
# in the window is a bot 404 like other landings. Jobs (salaries),
# services (mixed rate periods) and auctions (bids) have no report.
# Buying guides (seo_guides.py) are original dated Arabic editorial
# content published by the brand Organization — no invented author
# person or legal operator, no country-specific fee/legal claim.
REPORT_WINDOW_DAYS = 90
REPORT_SAMPLE_LIMIT = 1000
REPORT_MIN_PRICED = 20
REPORT_MIN_SELLERS = 5
REPORT_EXCLUDED_CATEGORIES = ("jobs", "services", "auctions", "all")
REPORT_BREAKDOWN_MIN_SELLERS = 3


def report_thresholds(environ=None) -> tuple:
    """(min priced listings, min distinct sellers) for a report.

    Operators may retune via SEO_REPORT_MIN_PRICED /
    SEO_REPORT_MIN_SELLERS; invalid/<1 values fall back to default,
    mirroring the landing-threshold env contract.
    """
    env = os.environ if environ is None else environ

    def _value(name, default):
        try:
            parsed = int(str(env.get(name)).strip())
        except (TypeError, ValueError):
            return default
        return parsed if parsed >= 1 else default

    return (_value("SEO_REPORT_MIN_PRICED", REPORT_MIN_PRICED),
            _value("SEO_REPORT_MIN_SELLERS", REPORT_MIN_SELLERS))


def market_report_gate(priced_total: int,
                       distinct_sellers: Optional[int],
                       environ=None) -> dict:
    """Publication verdict for one market report.

    Counts are exact window totals (not the bounded sample).
    Unknown sellers fail closed: a one-seller "market median" is a
    storefront price list, not a market report.
    """
    min_priced, min_sellers = report_thresholds(environ)
    reasons = []
    if priced_total <= 0:
        reasons.append("empty")
    elif priced_total < min_priced:
        reasons.append(f"priced {priced_total} < {min_priced}")
    if distinct_sellers is None:
        reasons.append("distinct sellers unknown")
    elif priced_total > 0 and distinct_sellers < min_sellers:
        reasons.append(
            f"distinct sellers {distinct_sellers} < {min_sellers}")
    state = ("empty" if priced_total <= 0
             else "indexable" if not reasons else "thin")
    return {"state": state, "indexable": state == "indexable",
            "min_priced": min_priced, "min_sellers": min_sellers,
            "reasons": reasons}


def market_report_path(category: str, make: Optional[str] = None,
                       model: Optional[str] = None,
                       country: Optional[str] = None,
                       city_id: Optional[str] = None) -> str:
    """Canonical report URL for one scope."""
    if make and model:
        base = (f"/market/{category}/{catalog_slug(make)}/"
                f"{catalog_slug(model)}")
        if city_id:
            return (f"/city/{quote(str(city_id), safe='-._~')}"
                    f"{base}")
        return (f"{base}?country_code="
                f"{str(country or DEFAULT_HUB_COUNTRY).upper()}")
    return (f"/market/city/{quote(str(city_id), safe='-._~')}"
            f"/{quote(str(category), safe='-._~')}")


def market_report_heading_ar(category: str, place_name: str,
                             make: Optional[str] = None,
                             model: Optional[str] = None,
                             category_label_ar: Optional[str] = None,
                             country: Optional[str] = None) -> str:
    if make and model:
        noun = _MODEL_NOUN_AR.get(category, {}).get(
            str(country or "").upper(),
            _MODEL_NOUN_DEFAULT.get(category, "إعلانات"))
        return (f"تقرير أسعار {noun} {make} {model} "
                f"في {place_name}")
    return (f"تقرير أسعار {category_label_ar or category} "
            f"في {place_name}")


def market_report_stats(sample: list, country: str) -> dict:
    """Price statistics from a bounded newest-first sample.

    Only real asking prices in the market currency count (the
    priced_value_in_market honesty rules: no auctions, free,
    on-request or foreign-currency figures). Excluded listings are
    counted and disclosed, never silently dropped. Figures are
    None when the sample holds no priced listing; the caller must
    not render them below the publication gate.
    """
    country = str(country or "").upper()
    currency, currency_code = COUNTRY_CURRENCY.get(country, ("", ""))
    values, sellers = [], set()
    free_n = on_request_n = foreign_n = auction_n = invalid_n = 0
    for listing in sample or []:
        if is_auction_listing(listing):
            auction_n += 1
            continue
        mode = price_mode_of(listing)
        if mode == "free":
            free_n += 1
            continue
        if mode == "on_request":
            on_request_n += 1
            continue
        raw_price = listing.get("price")
        if isinstance(raw_price, bool) or not isinstance(
                raw_price, (int, float)):
            # String/bool/absent price: the Mongo gate count
            # ($type:"number") excludes it; disclose, never pool.
            if raw_price not in (None, "", 0):
                invalid_n += 1
            else:
                on_request_n += 1
            continue
        price = _num(raw_price)
        if not price:
            if raw_price:
                invalid_n += 1  # inf/nan/negative: not a price
            else:
                on_request_n += 1
            continue
        fields = _fields_of(listing)
        if not _currency_matches(listing, fields, currency,
                                 currency_code):
            foreign_n += 1
            continue
        values.append(price)
        seller = str(listing.get("user_id") or "").strip()
        if seller:
            sellers.add(seller)
    stats = {
        "sample_n": len(sample or []), "priced_n": len(values),
        "sellers_n": len(sellers), "free_n": free_n,
        "on_request_n": on_request_n, "foreign_n": foreign_n,
        "auction_n": auction_n, "invalid_n": invalid_n,
        "currency": currency,
        "currency_code": currency_code,
        "min": None, "max": None, "median": None, "mean": None,
        "p25": None, "p75": None,
        # Set by the server when figures come from a priced-only
        # fallback sample (newest overall sample mostly unpriced);
        # summary/methodology label it explicitly.
        "priced_sample_fallback": False,
    }
    if values:
        stats.update({
            "min": min(values), "max": max(values),
            "median": statistics.median(values),
            "mean": statistics.fmean(values),
        })
        if len(values) >= 4:
            quartiles = statistics.quantiles(
                values, n=4, method="inclusive")
            stats["p25"], stats["p75"] = quartiles[0], quartiles[2]
    return stats


def market_report_breakdown(groups: list) -> list:
    """Per-group medians for report breakdown tables.

    `groups` is [(heading, [(label, [(priced value, seller_id)],
    total_n)])] prepared by the caller from the same sample. A
    group median is published only with >= CAPSULE_MIN_PRICED
    priced listings from >= REPORT_BREAKDOWN_MIN_SELLERS distinct
    sellers (a 2-listing or one-seller "median" is a storefront
    price list, not a market signal); smaller groups show counts
    only. Rows sort by priced count desc, cap 8; a breakdown
    needs at least two groups to say anything.
    """
    out = []
    for heading, rows in groups or []:
        prepared = []
        for label, values, total_n in rows or []:
            label = str(label or "").strip()
            pairs = []
            for entry in values or []:
                if isinstance(entry, (tuple, list)):
                    value = entry[0] if entry else None
                    seller = str(entry[1] or "").strip() if len(entry) > 1 else ""
                else:
                    value, seller = entry, ""
                number = _num(value)
                if number is not None:
                    pairs.append((number, seller))
            amounts = [value for value, _seller in pairs]
            sellers = {seller for _value, seller in pairs if seller}
            if not label or int(total_n or 0) <= 0:
                continue
            publishable = (
                len(amounts) >= CAPSULE_MIN_PRICED
                and len(sellers) >= REPORT_BREAKDOWN_MIN_SELLERS)
            prepared.append({
                "label": label, "n_priced": len(amounts),
                "n_sellers": len(sellers),
                "n_total": int(total_n),
                "median": (statistics.median(amounts)
                           if publishable else None),
                "mean": (statistics.fmean(amounts)
                         if publishable else None),
            })
        prepared.sort(key=lambda row: (-row["n_priced"],
                                       -row["n_total"], row["label"]))
        prepared = prepared[:8]
        if len(prepared) >= 2:
            out.append({"heading": str(heading), "rows": prepared})
    return out


def market_report_summary_ar(subject_ar: str, place_name: str,
                             stats: dict, gate: dict,
                             total_count: int, priced_total: int,
                             as_of: str,
                             window_days: int = REPORT_WINDOW_DAYS) -> str:
    """Dated, citable summary sentence (or insufficient-data note)."""
    if not gate["indexable"]:
        return (
            f"لا توجد بيانات كافية بعد لنشر تقرير أسعار "
            f"{subject_ar} في {place_name}: المتاح {priced_total} "
            f"إعلانًا مسعّرًا منشورًا خلال آخر {window_days} يومًا "
            f"حتى {as_of}، ونشر التقرير عندنا يشترط "
            f"{gate['min_priced']} إعلانًا مسعّرًا على الأقل من "
            f"{gate['min_sellers']} بائعين مختلفين حتى لا نقدّم "
            f"وسيطًا مضللًا من عينة صغيرة.")
    currency = stats["currency"]
    if stats.get("priced_sample_fallback"):
        scope = f"من أصل {priced_total} إعلانًا مسعّرًا في النافذة"
    elif total_count > stats["sample_n"]:
        scope = (f"بين أحدث {stats['sample_n']} إعلانًا من أصل "
                 f"{total_count} إعلانًا")
    else:
        scope = f"بين {total_count} إعلانًا"
    return (
        f"بلغ وسيط أسعار {subject_ar} المعلنة في {place_name} "
        f"{_fmt_amount(stats['median'])} {currency} ومتوسطها "
        f"{_fmt_amount(stats['mean'])} {currency}، محسوبًا من "
        f"{stats['priced_n']} إعلانًا مسعّرًا {scope} نُشر خلال "
        f"آخر {window_days} يومًا حتى {as_of}. الأسعار كما نشرها "
        f"المعلنون على الحراج بلس، وهي أسعار عرض لا أسعار بيع "
        f"منجزة.")


def market_report_methodology_ar(place_name: str, stats: dict,
                                 gate: dict, total_count: int,
                                 priced_total: int,
                                 distinct_sellers: Optional[int],
                                 as_of: str, window_start: str,
                                 window_days: int = REPORT_WINDOW_DAYS) -> list:
    """Methodology paragraphs: source, window, exclusions, gate."""
    truncated = total_count > stats["sample_n"]
    if stats.get("priced_sample_fallback"):
        sample_line = (
            f"الأرقام محسوبة من أحدث {stats['priced_n']} إعلانًا "
            f"مسعّرًا من أصل {priced_total} إعلانًا مسعّرًا في "
            f"النافذة، لأن أحدث {stats['sample_n']} إعلانًا إجمالًا "
            f"كان معظمها غير مسعّر (عينة موسومة، لا أرقام سوق "
            f"كاملة).")
    elif truncated:
        sample_line = (
            f"الأرقام محسوبة من أحدث {stats['sample_n']} إعلانًا من "
            f"أصل {total_count} إعلانًا في النافذة (عينة موسومة، "
            f"لا أرقام سوق كاملة).")
    else:
        sample_line = (
            f"الأرقام محسوبة من كل الإعلانات في النافذة وعددها "
            f"{total_count} إعلانًا.")
    excluded = []
    if stats["auction_n"]:
        excluded.append(f"{stats['auction_n']} مزادًا")
    if stats["free_n"]:
        excluded.append(f"{stats['free_n']} إعلانًا مجانيًا")
    if stats["on_request_n"]:
        excluded.append(
            f"{stats['on_request_n']} إعلانًا بسعر عند التواصل")
    if stats["foreign_n"]:
        excluded.append(
            f"{stats['foreign_n']} إعلانًا بعملة أجنبية")
    if stats.get("invalid_n"):
        excluded.append(
            f"{stats['invalid_n']} إعلانًا بسعر غير رقمي")
    excluded_line = (
        "استُبعد من حساب الوسيط والمتوسط: " + "، ".join(excluded)
        + "، لأنها ليست أسعار شراء قابلة للمقارنة بعملة السوق."
        if excluded else
        "لا توجد في العينة مزادات أو إعلانات مجانية أو بعملة "
        "أجنبية تحتاج استبعادًا.")
    sellers_text = (f"{distinct_sellers} بائعًا مختلفًا"
                    if distinct_sellers is not None
                    else "عدد بائعين غير مؤكد")
    return [
        (f"المصدر: إعلانات عامة منشورة على الحراج بلس في "
         f"{place_name} بين {window_start} و{as_of} (آخر "
         f"{window_days} يومًا)، والأسعار كما نشرها المعلنون؛ "
         f"هي أسعار عرض معلنة، لا أسعار بيع منجزة ولا تقييم "
         f"رسمي."),
        sample_line,
        (f"العينة المسعّرة في النافذة {priced_total} إعلانًا من "
         f"{sellers_text}، منها {stats['priced_n']} إعلانًا "
         f"مسعّرًا داخل العينة المحسوبة من "
         f"{stats.get('sellers_n', 0)} بائعًا مختلفًا."),
        excluded_line,
        (f"بوابة النشر: لا يُفهرس هذا التقرير بأقل من "
         f"{gate['min_priced']} إعلانًا مسعّرًا من "
         f"{gate['min_sellers']} بائعين مختلفين في النافذة؛ "
         f"الوسيط هو المؤشر الأساسي لأنه أقل تأثرًا بالأسعار "
         f"الشاذة من المتوسط الحسابي."),
    ]


def _seo_head(site: str, *, title: str, description: str,
              canonical: str, robots: str, schema: list,
              alternates: Optional[list] = None) -> str:
    """Shared head for S5 documents (canonical/hreflang/OG/JSON-LD)."""
    schema_json = json.dumps(
        schema, ensure_ascii=False).replace("<", "\\u003c")
    alternate_tags, seen = [], set()
    for hreflang, url in (alternates
                          if alternates is not None
                          else [("ar", canonical)]):
        if hreflang in seen:
            continue
        seen.add(hreflang)
        alternate_tags.append(
            f'<link rel="alternate" hreflang="{html_escape(hreflang, quote=True)}" '
            f'href="{html_escape(url, quote=True)}" />')
    if alternate_tags:
        # x-default only alongside real alternates: a noindex page
        # (alternates=[]) must not advertise itself via hreflang.
        alternate_tags.append(
            f'<link rel="alternate" hreflang="x-default" '
            f'href="{html_escape(canonical, quote=True)}" />')
    return f'''<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="{robots}" />
<title>{html_escape(title, quote=True)}</title>
<meta name="description" content="{html_escape(description, quote=True)}" />
<link rel="canonical" href="{html_escape(canonical, quote=True)}" />
{chr(10).join(alternate_tags)}
<meta property="og:type" content="article" />
<meta property="og:title" content="{html_escape(title, quote=True)}" />
<meta property="og:description" content="{html_escape(description, quote=True)}" />
<meta property="og:url" content="{html_escape(canonical, quote=True)}" />
<meta property="og:image" content="{html_escape(site, quote=True)}/og-image.png" />
<meta property="og:image:alt" content="{html_escape(title, quote=True)}" />
<meta property="og:site_name" content="الحراج بلس" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="{html_escape(title, quote=True)}" />
<meta name="twitter:description" content="{html_escape(description, quote=True)}" />
<meta name="twitter:image" content="{html_escape(site, quote=True)}/og-image.png" />
<meta name="twitter:image:alt" content="{html_escape(title, quote=True)}" />
<script type="application/ld+json">{schema_json}</script>'''


def _link_blocks_html(link_blocks: Optional[list]) -> str:
    blocks_html = ""
    for block_heading, links in link_blocks or []:
        if not links:
            continue
        items = "".join(
            f'<li><a href="{html_escape(url, quote=True)}">'
            f'{html_escape(label, quote=True)}</a></li>'
            for label, url in links)
        blocks_html += (f"<h2>{html_escape(block_heading, quote=True)}</h2>"
                        f"<ul>{items}</ul>")
    return blocks_html


def _link_blocks_markdown(link_blocks: Optional[list]) -> list:
    lines = []
    for block_heading, links in link_blocks or []:
        if not links:
            continue
        lines += ["", f"## {_md_escape(block_heading)}", ""]
        for label, url in links:
            lines.append(f"- [{_md_escape(label)}]({url})")
    return lines


def _breadcrumb_schema(crumbs: list) -> dict:
    return {
        "@context": "https://schema.org", "@type": "BreadcrumbList",
        "itemListElement": [
            {"@type": "ListItem", "position": i, "name": label,
             "item": url}
            for i, (label, url) in enumerate(crumbs, start=1)],
    }


def _report_stat_rows(stats: dict) -> list:
    """(label_ar, value) rows for the report figures table."""
    currency = stats["currency"]
    rows = [
        ("السعر الوسيط", stats["median"]),
        ("المتوسط الحسابي", stats["mean"]),
        ("الربع الأدنى (25%)", stats["p25"]),
        ("الربع الأعلى (75%)", stats["p75"]),
        ("أدنى سعر معلن", stats["min"]),
        ("أعلى سعر معلن", stats["max"]),
    ]
    return [(label, f"{_fmt_amount(value)} {currency}")
            for label, value in rows if value is not None]


def market_report_html(site: str, *, heading: str,
                       canonical_path: str, country: str,
                       place_name: str, subject_ar: str,
                       stats: dict, gate: dict, total_count: int,
                       priced_total: int,
                       distinct_sellers: Optional[int],
                       breakdowns: list, as_of: str,
                       window_start: str,
                       window_days: int = REPORT_WINDOW_DAYS,
                       link_blocks: Optional[list] = None,
                       breadcrumb: Optional[list] = None,
                       alternates: Optional[list] = None,
                       dataset_url: Optional[str] = None,
                       spatial_type: str = "Country") -> str:
    """Bot/agent HTML for one market report (Dataset + Article).

    Below the gate: noindex,follow, no Dataset/Article claim and no
    median figure anywhere — only the honest insufficient-data
    note, counts and methodology.
    """
    site = str(site or "").rstrip("/")
    t = bot_strings("ar")
    canonical = site + canonical_path
    indexable = bool(gate["indexable"])
    robots = ("index, follow, max-snippet:-1" if indexable
              else "noindex, follow")
    title = f"{heading} | الحراج بلس"
    summary = market_report_summary_ar(
        subject_ar, place_name, stats, gate, total_count,
        priced_total, as_of, window_days)
    methodology = market_report_methodology_ar(
        place_name, stats, gate, total_count, priced_total,
        distinct_sellers, as_of, window_start, window_days)
    crumbs = breadcrumb or [("الحراج بلس", f"{site}/"),
                            (heading, canonical)]
    schema = []
    if indexable:
        measured = []
        for name, key in (("median asking price", "median"),
                          ("mean asking price", "mean"),
                          ("25th percentile asking price", "p25"),
                          ("75th percentile asking price", "p75"),
                          ("minimum asking price", "min"),
                          ("maximum asking price", "max")):
            if stats.get(key) is not None:
                measured.append({
                    "@type": "PropertyValue", "name": name,
                    "value": round(float(stats[key]), 2),
                    "unitText": stats["currency_code"],
                })
        dataset = {
            "@context": "https://schema.org", "@type": "Dataset",
            "@id": f"{canonical}#dataset",
            "name": heading, "description": summary,
            "url": canonical, "inLanguage": "ar",
            "dateModified": as_of,
            "temporalCoverage": f"{window_start}/{as_of}",
            "spatialCoverage": {
                "@type": spatial_type, "name": place_name},
            "variableMeasured": measured,
            "measurementTechnique": " ".join(methodology),
            "creator": publisher_ref(site),
            "publisher": publisher_ref(site),
            "isAccessibleForFree": True,
        }
        if dataset_url:
            dataset["distribution"] = {
                "@type": "DataDownload",
                "contentUrl": dataset_url,
                "encodingFormat": "application/json",
            }
        article = {
            "@context": "https://schema.org", "@type": "Article",
            "@id": canonical, "url": canonical,
            "headline": heading, "description": summary,
            "inLanguage": "ar", "dateModified": as_of,
            "author": publisher_ref(site),
            "publisher": publisher_ref(site),
            "isPartOf": website_ref(site),
            "mainEntity": {"@id": f"{canonical}#dataset"},
        }
        schema.extend([article, dataset])
    else:
        schema.append({
            "@context": "https://schema.org", "@type": "WebPage",
            "@id": canonical, "url": canonical, "name": title,
            "description": summary, "inLanguage": "ar",
            "isPartOf": website_ref(site),
            "publisher": publisher_ref(site),
        })
    schema.append(_breadcrumb_schema(crumbs))
    schema.extend(site_schema(site))
    body = [f"<h1>{html_escape(heading, quote=True)}</h1>",
            f'<p class="report-summary">'
            f'{html_escape(summary, quote=True)}</p>']
    if indexable:
        rows = "".join(
            f"<tr><th>{html_escape(label, quote=True)}</th>"
            f"<td>{html_escape(value, quote=True)}</td></tr>"
            for label, value in _report_stat_rows(stats))
        body.append(
            f"<h2>أرقام التقرير حتى {html_escape(as_of, quote=True)}</h2>"
            f"<table><tbody>{rows}</tbody></table>")
        for breakdown in breakdowns or []:
            cells = ""
            for row in breakdown["rows"]:
                median = (
                    f"{_fmt_amount(row['median'])} {stats['currency']}"
                    if row["median"] is not None else "—")
                cells += (
                    f"<tr><td>{html_escape(row['label'], quote=True)}</td>"
                    f"<td>{row['n_priced']}</td><td>{median}</td></tr>")
            body.append(
                f"<h2>{html_escape(breakdown['heading'], quote=True)}</h2>"
                f"<table><thead><tr><th>الفئة</th>"
                f"<th>إعلانات مسعّرة</th><th>الوسيط</th></tr></thead>"
                f"<tbody>{cells}</tbody></table>")
    body.append("<h2>المنهجية والمصدر</h2>")
    body.extend(f"<p>{html_escape(paragraph, quote=True)}</p>"
                for paragraph in methodology)
    body.append(_link_blocks_html(link_blocks))
    return f'''<!doctype html>
<html lang="ar" dir="rtl">
<head>
{_seo_head(site, title=title, description=summary, canonical=canonical, robots=robots, schema=schema, alternates=alternates if indexable else [])}
</head>
<body>
<main>
<nav aria-label="Breadcrumb"><a href="{html_escape(site + '/', quote=True)}">{html_escape(t["brand"], quote=True)}</a> › <span>{html_escape(heading, quote=True)}</span></nav>
{chr(10).join(body)}
</main>
</body>
</html>'''


def market_report_markdown(site: str, *, heading: str,
                           canonical_path: str, place_name: str,
                           subject_ar: str, stats: dict, gate: dict,
                           total_count: int, priced_total: int,
                           distinct_sellers: Optional[int],
                           breakdowns: list, as_of: str,
                           window_start: str,
                           window_days: int = REPORT_WINDOW_DAYS,
                           link_blocks: Optional[list] = None) -> str:
    """Agent markdown twin of the report HTML (same facts/gate)."""
    site = str(site or "").rstrip("/")
    canonical = site + canonical_path
    summary = market_report_summary_ar(
        subject_ar, place_name, stats, gate, total_count,
        priced_total, as_of, window_days)
    methodology = market_report_methodology_ar(
        place_name, stats, gate, total_count, priced_total,
        distinct_sellers, as_of, window_start, window_days)
    lines = [
        "---",
        f"title: {json.dumps(heading + ' | الحراج بلس', ensure_ascii=False)}",
        f"url: {json.dumps(canonical, ensure_ascii=False)}",
        "language: ar",
        f"date_modified: {as_of}",
        "content_signal: ai-train=no, search=yes, ai-input=yes",
        "---", "", f"# {_md_escape(heading)}", "",
        _md_escape(summary), "",
    ]
    if gate["indexable"]:
        lines += [f"## أرقام التقرير حتى {as_of}", "",
                  "| المؤشر | القيمة |", "|---|---|"]
        lines += [f"| {_md_escape(label)} | {_md_escape(value)} |"
                  for label, value in _report_stat_rows(stats)]
        lines.append("")
        for breakdown in breakdowns or []:
            lines += [f"## {_md_escape(breakdown['heading'])}", "",
                      "| الفئة | إعلانات مسعّرة | الوسيط |",
                      "|---|---:|---|"]
            for row in breakdown["rows"]:
                median = (
                    f"{_fmt_amount(row['median'])} {stats['currency']}"
                    if row["median"] is not None else "—")
                lines.append(
                    f"| {_md_escape(row['label'])} | {row['n_priced']} | {median} |")
            lines.append("")
    lines += ["## المنهجية والمصدر", ""]
    for paragraph in methodology:
        lines += [_md_escape(paragraph), ""]
    lines += _link_blocks_markdown(link_blocks)
    return "\n".join(lines).strip() + "\n"


def guide_html(site: str, guide: dict,
               link_blocks: Optional[list] = None) -> str:
    """Bot/agent HTML for one buying guide.

    Article + FAQPage (+ HowTo where steps are genuinely
    sequential) built verbatim from the visible text; author and
    publisher are the brand Organization, never an invented person
    or legal operator.
    """
    site = str(site or "").rstrip("/")
    canonical = site + _guides.guide_path(guide["slug"])
    title = f"{guide['title_ar']} | الحراج بلس"
    crumbs = [("الحراج بلس", f"{site}/"),
              ("أدلة الشراء", f"{site}/guides"),
              (guide["title_ar"], canonical)]
    article = {
        "@context": "https://schema.org", "@type": "Article",
        "@id": canonical, "url": canonical,
        "headline": guide["title_ar"],
        "description": guide["description_ar"],
        "inLanguage": "ar",
        "datePublished": guide["updated"],
        "dateModified": guide["updated"],
        "author": publisher_ref(site),
        "publisher": publisher_ref(site),
        "isPartOf": website_ref(site),
    }
    faq = {
        "@context": "https://schema.org", "@type": "FAQPage",
        "@id": f"{canonical}#faq", "url": canonical,
        "inLanguage": "ar",
        "mainEntity": [
            {"@type": "Question", "name": question,
             "acceptedAnswer": {"@type": "Answer", "text": answer}}
            for question, answer in guide["faqs"]],
    }
    schema = [article, faq]
    if guide["steps"]:
        schema.append({
            "@context": "https://schema.org", "@type": "HowTo",
            "@id": f"{canonical}#howto", "url": canonical,
            "name": guide["title_ar"],
            "description": guide["description_ar"],
            "inLanguage": "ar",
            "step": [
                {"@type": "HowToStep", "position": i,
                 "name": name, "text": text}
                for i, (name, text) in enumerate(
                    guide["steps"], start=1)],
        })
    schema.append(_breadcrumb_schema(crumbs))
    schema.extend(site_schema(site))
    body = [f"<h1>{html_escape(guide['title_ar'], quote=True)}</h1>",
            f'<p class="guide-updated">آخر تحديث: '
            f'<time datetime="{guide["updated"]}">'
            f'{guide["updated"]}</time> · الحراج بلس</p>',
            f"<p>{html_escape(guide['description_ar'], quote=True)}</p>"]
    for section in guide["sections"]:
        body.append(
            f"<h2>{html_escape(section['heading'], quote=True)}</h2>")
        body.extend(
            f"<p>{html_escape(paragraph, quote=True)}</p>"
            for paragraph in section["paragraphs"])
        if section["bullets"]:
            items = "".join(
                f"<li>{html_escape(bullet, quote=True)}</li>"
                for bullet in section["bullets"])
            body.append(f"<ul>{items}</ul>")
    if guide["steps"]:
        items = "".join(
            f"<li><strong>{html_escape(name, quote=True)}</strong>: "
            f"{html_escape(text, quote=True)}</li>"
            for name, text in guide["steps"])
        body.append(f"<h2>الخطوات باختصار</h2><ol>{items}</ol>")
    body.append("<h2>أسئلة شائعة</h2>")
    for question, answer in guide["faqs"]:
        body.append(
            f"<h3>{html_escape(question, quote=True)}</h3>"
            f"<p>{html_escape(answer, quote=True)}</p>")
    body.append(
        "<p>هذه معلومات عامة للمساعدة على اتخاذ قرار أأمن، "
        "وليست استشارة قانونية؛ الإجراءات والرسوم تختلف حسب "
        "الدولة والجهة المختصة، والمرجع الملزم هو القنوات "
        "الرسمية في بلدك.</p>")
    body.append(_link_blocks_html(link_blocks))
    return f'''<!doctype html>
<html lang="ar" dir="rtl">
<head>
{_seo_head(site, title=title, description=guide["description_ar"], canonical=canonical, robots="index, follow, max-snippet:-1", schema=schema)}
</head>
<body>
<main>
<nav aria-label="Breadcrumb"><a href="{html_escape(site + '/', quote=True)}">الحراج بلس</a> › <a href="{html_escape(site + '/guides', quote=True)}">أدلة الشراء</a> › <span>{html_escape(guide['title_ar'], quote=True)}</span></nav>
{chr(10).join(body)}
</main>
</body>
</html>'''


def guide_markdown(site: str, guide: dict,
                   link_blocks: Optional[list] = None) -> str:
    """Agent markdown twin of the guide HTML (full text parity)."""
    site = str(site or "").rstrip("/")
    canonical = site + _guides.guide_path(guide["slug"])
    lines = [
        "---",
        f"title: {json.dumps(guide['title_ar'] + ' | الحراج بلس', ensure_ascii=False)}",
        f"url: {json.dumps(canonical, ensure_ascii=False)}",
        "language: ar",
        f"date_modified: {guide['updated']}",
        "content_signal: ai-train=no, search=yes, ai-input=yes",
        "---", "", f"# {guide['title_ar']}", "",
        f"آخر تحديث: {guide['updated']} · الحراج بلس", "",
        guide["description_ar"], "",
    ]
    for section in guide["sections"]:
        lines += [f"## {section['heading']}", ""]
        for paragraph in section["paragraphs"]:
            lines += [paragraph, ""]
        for bullet in section["bullets"]:
            lines.append(f"- {bullet}")
        if section["bullets"]:
            lines.append("")
    if guide["steps"]:
        lines += ["## الخطوات باختصار", ""]
        for i, (name, text) in enumerate(guide["steps"], start=1):
            lines.append(f"{i}. **{name}**: {text}")
        lines.append("")
    lines += ["## أسئلة شائعة", ""]
    for question, answer in guide["faqs"]:
        lines += [f"### {question}", "", answer, ""]
    lines += [
        "هذه معلومات عامة للمساعدة على اتخاذ قرار أأمن، وليست "
        "استشارة قانونية؛ الإجراءات والرسوم تختلف حسب الدولة "
        "والجهة المختصة، والمرجع الملزم هو القنوات الرسمية في "
        "بلدك.", ""]
    lines += _link_blocks_markdown(link_blocks)
    return "\n".join(lines).strip() + "\n"


def guides_index_html(site: str, price_links=None) -> str:
    """Bot/agent HTML for the /guides index (CollectionPage)."""
    site = str(site or "").rstrip("/")
    canonical = f"{site}/guides"
    heading = "أدلة الشراء الآمن"
    description = (
        "أدلة عربية عملية من الحراج بلس: فحص سيارة مستعملة، نقل "
        "الملكية، الاستئجار بأمان، شراء هاتف مستعمل، والبحث عن "
        "وظيفة دون الوقوع في الاحتيال.")
    title = f"{heading} | الحراج بلس"
    items = [{"@type": "ListItem", "position": i,
              "url": site + _guides.guide_path(guide["slug"]),
              "name": guide["title_ar"]}
             for i, guide in enumerate(_guides.GUIDES, start=1)]
    schema = [{
        "@context": "https://schema.org", "@type": "CollectionPage",
        "@id": canonical, "url": canonical, "name": title,
        "description": description, "inLanguage": "ar",
        "isPartOf": website_ref(site),
        "publisher": publisher_ref(site),
        "mainEntity": {"@type": "ItemList",
                       "numberOfItems": len(items),
                       "itemListElement": items},
    }, _breadcrumb_schema([("الحراج بلس", f"{site}/"),
                           (heading, canonical)]),
        *site_schema(site)]
    cards = "".join(
        f'<li><a href="{html_escape(site + _guides.guide_path(guide["slug"]), quote=True)}">'
        f'{html_escape(guide["title_ar"], quote=True)}</a> — '
        f'{html_escape(guide["description_ar"], quote=True)} '
        f'(آخر تحديث {guide["updated"]})</li>'
        for guide in _guides.GUIDES)
    # Batch 4 fresh content: gate-clearing live price reports
    # (car price guides + area guides) linked from the hub. Only
    # reports clearing the publication gate ever appear here; the
    # priced-listing count travels with each link (honesty).
    price_section = ""
    if price_links:
        price_cards = "".join(
            f'<li><a href="{html_escape(url, quote=True)}">'
            f'{html_escape(title, quote=True)}</a> '
            f'(بناءً على {int(n)} إعلانًا مسعّرًا)</li>'
            for title, url, n in price_links)
        price_section = (
            "<h2>أدلة أسعار حية من إعلانات المنصة</h2>"
            f"<p>تقارير أسعار محسوبة من إعلانات مسعّرة حديثة، "
            f"تُنشر فقط عند توفر {REPORT_MIN_PRICED} إعلانًا مسعّرًا "
            f"على الأقل من {REPORT_MIN_SELLERS} بائعين مختلفين "
            f"خلال آخر {REPORT_WINDOW_DAYS} يومًا.</p>"
            f"<ul>{price_cards}</ul>")
    return f'''<!doctype html>
<html lang="ar" dir="rtl">
<head>
{_seo_head(site, title=title, description=description, canonical=canonical, robots="index, follow, max-snippet:-1", schema=schema)}
</head>
<body>
<main>
<nav aria-label="Breadcrumb"><a href="{html_escape(site + '/', quote=True)}">الحراج بلس</a> › <span>{heading}</span></nav>
<h1>{heading}</h1>
<p>{html_escape(description, quote=True)}</p>
<ul>{cards}</ul>
{price_section}
</main>
</body>
</html>'''


def guides_index_markdown(site: str, price_links=None) -> str:
    site = str(site or "").rstrip("/")
    lines = [
        "---",
        f'title: {json.dumps("أدلة الشراء الآمن | الحراج بلس", ensure_ascii=False)}',
        f'url: {json.dumps(site + "/guides", ensure_ascii=False)}',
        "language: ar",
        "content_signal: ai-train=no, search=yes, ai-input=yes",
        "---", "", "# أدلة الشراء الآمن", "",
    ]
    for guide in _guides.GUIDES:
        lines.append(
            f"- [{guide['title_ar']}]"
            f"({site}{_guides.guide_path(guide['slug'])}) — "
            f"{guide['description_ar']} "
            f"(آخر تحديث {guide['updated']})")
    if price_links:
        lines += ["", "## أدلة أسعار حية من إعلانات المنصة", "",
                  f"تقارير محسوبة من إعلانات مسعّرة حديثة، تُنشر "
                  f"فقط عند توفر {REPORT_MIN_PRICED} إعلانًا مسعّرًا "
                  f"من {REPORT_MIN_SELLERS} بائعين مختلفين خلال "
                  f"آخر {REPORT_WINDOW_DAYS} يومًا.", ""]
        for title, url, n in price_links:
            lines.append(f"- [{title}]({url}) — بناءً على "
                         f"{int(n)} إعلانًا مسعّرًا")
    return "\n".join(lines).strip() + "\n"


def market_report_sitemap_rows(model_rows: list, citycat_rows: list,
                               known_categories=None, resolve=None,
                               city_name_ids=None,
                               environ=None) -> list:
    """Sitemap entries for market reports clearing the gate.

    Inputs are priced-only aggregation rows over the report window
    (server mirrors priced_value_in_market in the match), shaped
    like landing_sitemap_rows inputs. `n` is the exact priced
    count in the window and `sellers` a capped distinct-seller
    slice; the gate needs the full REPORT_MIN_SELLERS visible in
    the slice, so unknown/short seller data fails closed. City
    rows still need server-side node validation before publication.
    """
    known = ({str(key).lower() for key in known_categories}
             if known_categories else None)
    models, citycats = {}, {}
    for row in model_rows or []:
        key = row.get("_id") or {}
        category = str(key.get("category") or "").lower()
        if resolve is not None:
            # Legacy category aliases count on the page query
            # (category_match_values); resolve here too or an
            # indexable model report is missing from the sitemap.
            category = str(resolve(category) or "").strip().lower()
        country = str(key.get("country") or "").upper()
        if country not in SUPPORTED_COUNTRIES:
            continue
        brand_values = [key.get(k) for k in
                        ("brand", "make", "car_brand", "phone_brand")]
        model_values = [key.get(k) for k in
                        ("model", "car_model", "phone_model")]
        resolved_pairs = set()
        for brand_value in brand_values:
            for model_value in model_values:
                resolved = canonical_model_value(
                    category, brand_value, model_value)
                if resolved:
                    resolved_pairs.add(resolved)
        if not resolved_pairs:
            continue
        city_ids = _row_city_scopes(key, country, city_name_ids)
        scopes = []
        if not key.get("city_only") and not (
                "city_candidate" in key and key.get("city_candidate")):
            scopes.append(("country", None))
        scopes += [("city", city_id) for city_id in city_ids]
        for make, model in resolved_pairs:
            for scope, city in scopes:
                _merge_group(models, (scope, category, make, model,
                                      country, city),
                             row.get("n"), row.get("sellers"),
                             row.get("last"))
    for row in citycat_rows or []:
        key = row.get("_id") or {}
        category = str(key.get("category") or "").strip().lower()
        if resolve is not None:
            category = str(resolve(category) or "").strip().lower()
        country = str(key.get("country") or "").upper()
        if (country not in SUPPORTED_COUNTRIES
                or category in REPORT_EXCLUDED_CATEGORIES
                or (known is not None and category not in known)):
            continue
        for city_id in _row_city_scopes(key, country, city_name_ids):
            _merge_group(citycats, (city_id, category, country),
                         row.get("n"), row.get("sellers"),
                         row.get("last"))

    def _report_entry_gate(entry) -> bool:
        sellers = (len(entry["sellers"])
                   if entry.get("sellers_known") else None)
        return market_report_gate(
            entry["n"], sellers, environ)["indexable"]

    out = []
    indexable_models = {key: entry for key, entry in models.items()
                        if _report_entry_gate(entry)}
    for key in sorted(indexable_models,
                      key=lambda k: market_report_path(
                          k[1], k[2], k[3], country=k[4],
                          city_id=k[5])):
        scope, category, make, model, country, city = key
        path = market_report_path(category, make, model,
                                  country=country, city_id=city)
        if scope == "city":
            alternates = [("ar", path)]
        else:
            alternates = [
                (f"ar-{other[4]}",
                 market_report_path(other[1], other[2], other[3],
                                    country=other[4]))
                for other in sorted(indexable_models)
                if other[0] == "country"
                and other[1:4] == key[1:4]]
        entry = indexable_models[key]
        out.append({"path": path, "priority": 0.6,
                    "lastmod": entry["last"], "images": [],
                    "alternates": alternates, "n": entry["n"],
                    "country": country, "city_id": city,
                    "kind": "model", "category": category,
                    "make": make, "model": model})
    for key in sorted(citycats):
        entry = citycats[key]
        if not _report_entry_gate(entry):
            continue
        city_id, category, country = key
        path = market_report_path(category, city_id=city_id)
        out.append({"path": path, "priority": 0.5,
                    "lastmod": entry["last"], "images": [],
                    "alternates": [("ar", path)], "n": entry["n"],
                    "country": country, "city_id": city_id,
                    "kind": "city-category", "category": category,
                    "make": None, "model": None})
    return out
