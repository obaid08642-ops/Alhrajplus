"""Phase 4 slice 4S: SEO surface builders (pure, unit-testable).

Category hubs are country-isolated: a hub URL always resolves to exactly
one market (explicit ?country_code= > CDN geo header > hp_country cookie >
platform default SA), so bot HTML never mixes countries/currencies.
City landing pages (/city/{node_id} and /city/{node_id}/{category}) are
indexable only at/above CITY_INDEX_MIN_LISTINGS public listings; below
that they render with noindex,follow and stay out of the sitemap — no
doorway/thin pages. Listing structured data is typed per category
(JobPosting / Vehicle / RealEstateListing / Product) with honest
price_mode handling: free => Offer price 0, on_request => no Offer at
all (never a fake price), fixed/negotiable => real price.
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timedelta, timezone
from html import escape as html_escape
from typing import Optional
from urllib.parse import quote

SUPPORTED_COUNTRIES = ("SA", "AE", "KW", "QA", "BH", "OM", "EG")
DEFAULT_HUB_COUNTRY = "SA"
CITY_INDEX_MIN_LISTINGS = 3
# Category x country hubs use the same thin-page gate as city pages:
# below this many public listings a hub is noindex and out of the sitemap.
HUB_INDEX_MIN_LISTINGS = CITY_INDEX_MIN_LISTINGS

COUNTRY_NAMES_AR = {
    "SA": "السعودية", "AE": "الإمارات", "KW": "الكويت", "QA": "قطر",
    "BH": "البحرين", "OM": "عُمان", "EG": "مصر",
}
COUNTRY_NAMES_EN = {
    "SA": "Saudi Arabia", "AE": "United Arab Emirates", "KW": "Kuwait",
    "QA": "Qatar", "BH": "Bahrain", "OM": "Oman", "EG": "Egypt",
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
    fields = listing.get("custom_fields") or {}
    mode = str(fields.get("price_mode") or "").strip().lower()
    if mode in ("fixed", "negotiable", "on_request", "free"):
        return mode
    price = listing.get("price")
    try:
        number = float(price) if price is not None and str(price).strip() else None
    except (TypeError, ValueError):
        number = None
    if number is not None and number > 0:
        return "negotiable" if fields.get("negotiable") else "fixed"
    return "on_request"


_PERIOD_AR = {"monthly": "شهرياً", "annual": "سنوياً", "yearly": "سنوياً",
              "daily": "يومياً", "hourly": "بالساعة", "per_visit": "للزيارة",
              "per_task": "للمهمة", "per_m2": "للمتر المربع",
              "subscription": "اشتراك"}


def _num(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def price_text_ar(listing: dict) -> str:
    fields = listing.get("custom_fields") or {}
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
    mode = price_mode_of(listing)
    if mode == "free":
        return "مجاني"
    if mode == "on_request":
        return "السعر عند التواصل"
    price = listing.get("price")
    currency = str(listing.get("currency") or "ر.س")
    try:
        number = float(price)
    except (TypeError, ValueError):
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
        except (TypeError, ValueError):
            return None
        if price <= 0:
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
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def job_posting_schema(listing: dict, canonical: str, title: str,
                       description: str, language: str = "ar") -> dict:
    fields = listing.get("custom_fields") or {}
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
    fields = listing.get("custom_fields") or {}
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
    vin = str(fields.get("vin") or "").strip()
    if 5 <= len(vin) <= 64:
        schema["vehicleIdentificationNumber"] = vin
    offer = offer_schema(listing, canonical)
    if offer:
        schema["offers"] = offer
    return schema


def real_estate_schema(listing: dict, canonical: str, title: str,
                       description: str, language: str = "ar") -> dict:
    fields = listing.get("custom_fields") or {}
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


def _listing_items_html(listings: list, listing_url_of) -> tuple[str, list]:
    shown, item_list = [], []
    for position, listing in enumerate(listings, start=1):
        url = listing_url_of(listing)
        if not url:
            continue
        title = str(listing.get("title") or "إعلان").strip()
        city = str(listing.get("city") or "").strip()
        shown.append(
            f'<li><a href="{html_escape(url, quote=True)}">'
            f'{html_escape(title, quote=True)}</a>'
            f' — {html_escape(price_text_ar(listing), quote=True)}'
            + (f' — {html_escape(city, quote=True)}' if city else "")
            + "</li>")
        item_list.append({"@type": "ListItem", "position": position,
                          "url": url, "name": title})
    return "".join(shown), item_list


def city_seo_html(site: str, node: dict, count: int, listings: list,
                  listing_url_of, category: Optional[dict] = None,
                  category_links: Optional[list] = None,
                  sibling_links: Optional[list] = None) -> str:
    """City (or city+category) landing document for crawlers/agents."""
    city_name = str(node.get("name_ar") or node.get("id") or "").strip()
    country = str(node.get("country_code") or node.get("country") or "").upper()
    country_name = COUNTRY_NAMES_AR.get(country, "")
    node_id = str(node.get("id") or "")
    if category:
        category_name = str(category.get("name_ar") or category.get("key") or "")
        heading = f"إعلانات {category_name} في {city_name}"
        canonical = (f"{site}/city/{quote(node_id, safe='-._~')}/"
                     f"{quote(str(category.get('key') or ''), safe='-._~')}")
    else:
        category_name = ""
        heading = f"إعلانات {city_name}"
        canonical = f"{site}/city/{quote(node_id, safe='-._~')}"
    title = f"{heading}" + (f" — {country_name}" if country_name else "") + " | الحراج بلس"
    description = (f"تصفح أحدث {heading} على الحراج بلس"
                   + (f" في {country_name}" if country_name else "")
                   + f". عدد الإعلانات المتاحة حاليًا: {count}.")
    indexable = count >= CITY_INDEX_MIN_LISTINGS
    robots = ("index, follow, max-snippet:-1" if indexable
              else "noindex, follow")
    shown, item_list = _listing_items_html(listings, listing_url_of)
    document = {
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        "@id": canonical,
        "url": canonical,
        "name": title,
        "description": description,
        "inLanguage": "ar",
        "isPartOf": website_ref(site),
        "publisher": publisher_ref(site),
        "about": {"@type": "City", "name": city_name,
                  **({"containedInPlace": {"@type": "Country", "name": country}}
                     if country in SUPPORTED_COUNTRIES else {})},
        "mainEntity": {"@type": "ItemList", "numberOfItems": count,
                       "itemListElement": item_list},
    }
    breadcrumb_items = [
        {"@type": "ListItem", "position": 1, "name": "الحراج بلس",
         "item": f"{site}/"},
        {"@type": "ListItem", "position": 2, "name": f"إعلانات {city_name}",
         "item": f"{site}/city/{quote(node_id, safe='-._~')}"},
    ]
    if category:
        breadcrumb_items.append(
            {"@type": "ListItem", "position": 3, "name": heading,
             "item": canonical})
    breadcrumb = {"@context": "https://schema.org", "@type": "BreadcrumbList",
                  "itemListElement": breadcrumb_items}
    schema_json = json.dumps(
        [document, breadcrumb, *site_schema(site)],
        ensure_ascii=False).replace("<", "\\u003c")

    def links_block(heading_text, links):
        if not links:
            return ""
        items = "".join(
            f'<li><a href="{html_escape(url, quote=True)}">'
            f'{html_escape(label, quote=True)}</a></li>'
            for label, url in links)
        return f"<h2>{html_escape(heading_text, quote=True)}</h2><ul>{items}</ul>"

    city_url = f"{site}/city/{quote(node_id, safe='-._~')}"
    hub_link = ""
    if category:
        hub_url = (f"{site}/category/{quote(str(category.get('key') or ''), safe='-._~')}"
                   f"?country_code={country}")
        hub_link = (f'<p><a href="{html_escape(hub_url, quote=True)}">'
                    f'كل إعلانات {html_escape(category_name, quote=True)}'
                    f' في {html_escape(country_name, quote=True)}</a> · '
                    f'<a href="{html_escape(city_url, quote=True)}">'
                    f'كل إعلانات {html_escape(city_name, quote=True)}</a></p>')
    return f'''<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="{robots}" />
<title>{html_escape(title, quote=True)}</title>
<meta name="description" content="{html_escape(description, quote=True)}" />
<link rel="canonical" href="{html_escape(canonical, quote=True)}" />
<link rel="alternate" hreflang="ar" href="{html_escape(canonical, quote=True)}" />
<link rel="alternate" hreflang="x-default" href="{html_escape(canonical, quote=True)}" />
<meta property="og:type" content="website" />
<meta property="og:title" content="{html_escape(title, quote=True)}" />
<meta property="og:description" content="{html_escape(description, quote=True)}" />
<meta property="og:url" content="{html_escape(canonical, quote=True)}" />
<script type="application/ld+json">{schema_json}</script>
</head>
<body>
<main>
<nav aria-label="Breadcrumb"><a href="{html_escape(site + '/', quote=True)}">الحراج بلس</a> › <span>{html_escape(heading, quote=True)}</span></nav>
<h1>{html_escape(heading, quote=True)}</h1>
<p>{html_escape(description, quote=True)}</p>
<h2>أحدث الإعلانات</h2>
<ul>{shown}</ul>
{links_block(f"فئات في {city_name}", category_links)}
{links_block("مدن أخرى", sibling_links)}
{hub_link}
<p><a href="{html_escape(canonical, quote=True)}">تصفح {html_escape(heading, quote=True)} على الحراج بلس</a></p>
</main>
</body>
</html>'''


def city_agent_markdown(site: str, node: dict, count: int, listings: list,
                        listing_url_of, category: Optional[dict] = None) -> str:
    city_name = str(node.get("name_ar") or node.get("id") or "").strip()
    node_id = str(node.get("id") or "")
    if category:
        heading = f"إعلانات {category.get('name_ar') or category.get('key')} في {city_name}"
        canonical = f"{site}/city/{node_id}/{category.get('key')}"
    else:
        heading = f"إعلانات {city_name}"
        canonical = f"{site}/city/{node_id}"
    lines = [
        "---",
        f"title: {json.dumps(heading + ' | الحراج بلس', ensure_ascii=False)}",
        f"url: {json.dumps(canonical, ensure_ascii=False)}",
        "language: ar",
        "content_signal: ai-train=no, search=yes, ai-input=yes",
        "---", "", f"# {heading}", "",
        f"عدد الإعلانات العامة المتاحة: {count}", "",
        "## أحدث الإعلانات", "",
    ]
    for listing in listings:
        url = listing_url_of(listing)
        if url:
            lines.append(
                f"- [{str(listing.get('title') or 'إعلان').strip()}]"
                f"({url}) — {price_text_ar(listing)}")
    return "\n".join(lines).strip() + "\n"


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
        "logo": f"{site}/logo-haraj.png",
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
    fields = listing.get("custom_fields") or {}
    return (str(listing.get("listing_format") or "").strip().lower()
            == "auction"
            or str(listing.get("category") or "").strip().lower()
            == "auctions"
            or fields.get("is_auction") in (True, "yes", "true", 1))


def auction_ended_at(listing: dict) -> Optional[datetime]:
    """Auction closing moment from current + legacy fields, if any."""
    if not is_auction_listing(listing):
        return None
    fields = listing.get("custom_fields") or {}
    meta = listing.get("auction_meta") or {}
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
    status = str(listing.get("status") or "").strip().lower()
    if status == "sold":
        return "هذا الإعلان تم بيعه — لم يعد متاحًا للتواصل."
    return "هذا الإعلان منتهٍ — لم يعد متاحًا للتواصل."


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
        deadline = str((listing.get("custom_fields") or {}).get(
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


def similar_listings_html(listings: list, listing_url_of) -> str:
    if not listings:
        return ""
    shown, _ = _listing_items_html(listings, listing_url_of)
    if not shown:
        return ""
    return f"<h2>إعلانات مشابهة</h2><ul>{shown}</ul>"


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
                      city_url: str = "") -> str:
    """Structured 410 document: what ended, and where to go instead."""
    site = str(site or "").rstrip("/")
    title = str(listing.get("title") or "إعلان").strip()[:200]
    banner = ended_banner_ar(listing)
    links = []
    if category_url:
        links.append(
            f'<li><a href="{html_escape(category_url, quote=True)}">'
            f'إعلانات {html_escape(category_label or "الفئة", quote=True)}'
            f'</a></li>')
    if city_url:
        links.append(
            f'<li><a href="{html_escape(city_url, quote=True)}">'
            f'إعلانات {html_escape(city_label or "المدينة", quote=True)}'
            f'</a></li>')
    links_block = (f"<h2>تصفح بدلًا من ذلك</h2><ul>{''.join(links)}</ul>"
                   if links else "")
    return f'''<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, follow" />
<title>{html_escape(title, quote=True)} | الحراج بلس</title>
</head>
<body>
<main>
<nav aria-label="Breadcrumb"><a href="{html_escape(site + '/', quote=True)}">الحراج بلس</a> › <span>{html_escape(title, quote=True)}</span></nav>
<h1>{html_escape(title, quote=True)}</h1>
<p><strong>{html_escape(banner, quote=True)}</strong></p>
<p>انتهت فترة عرض هذا الإعلان وتمت إزالته من نتائج البحث.</p>
{links_block}
{similar_listings_html(similar or [], listing_url_of)}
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


def llms_txt(site: str, categories: list) -> str:
    site = str(site or "").rstrip("/")
    category_lines = "\n".join(
        f"- {name_en} ({name_ar}): "
        f"{site}/category/{quote(key, safe='-._~')}?country_code={{CC}}"
        for key, name_ar, name_en in _category_rows(categories))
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

- Category hub (one country per hub): {site}/category/{{category}}?country_code={{CC}}
- City landing: {site}/city/{{city_id}} and {site}/city/{{city_id}}/{{category}}
- Listing: {site}/listing/{{slug}}
- Seller storefront: {site}/seller/{{seller_id}}
- Company profile: {site}/company/{{employer_id}}
- Auctions: {site}/auctions · Deals: {site}/deals · Reels: {site}/reels
  · Flights: {site}/flights
- Sitemap index: {site}/sitemap.xml

## Categories ({len(_category_rows(categories))})

{category_lines}

## Machine-readable access

- Full agent guide: {site}/llms-full.txt
- API catalog: {site}/.well-known/api-catalog
- Read-only MCP server: {site}/api/mcp
- API documentation: {site}/docs/api
- Agent skills: {site}/.well-known/agent-skills/index.json

## Content policy

Public content may be indexed for search and used as input to answer
user requests (Content-Signal: ai-train=no, search=yes, ai-input=yes).
It may not be used for AI model training. Account, chat, wallet and
administration areas are private and excluded. The platform does not
hold buyer/seller funds and offers no escrow: transactions are arranged
directly between buyer and seller. Contact: {site}/contact
"""


def llms_full_txt(site: str, categories: list) -> str:
    site = str(site or "").rstrip("/")
    category_blocks = []
    for key, name_ar, name_en in _category_rows(categories):
        hubs = " · ".join(
            f"{cc}: {site}/category/{quote(key, safe='-._~')}"
            f"?country_code={cc}"
            for cc in SUPPORTED_COUNTRIES)
        category_blocks.append(f"- {name_en} ({name_ar}, key `{key}`)\n"
                               f"  {hubs}")
    return f"""# Haraj Plus (الحراج بلس) — full agent guide

> Arabic-first classified marketplace with country-isolated public
> listings. This file expands {site}/llms.txt for agents and answer
> engines. Public content may be used for search and retrieval
> (ai-input), never for model training (ai-train=no).

## Markets

- Countries: {_countries_line()}
- Default market when none is selected: Saudi Arabia (SA). Category
  hubs always resolve to exactly one country via ?country_code=.
- Languages: {_languages_line()}. Arabic is the source language;
  other languages are advertised only where a validated localisation
  of that exact listing exists (?lang= on the listing URL).

## URL patterns

- Home: {site}/
- Category hub: {site}/category/{{category}}?country_code={{CC}}
- City landing: {site}/city/{{city_id}}
- City + category landing: {site}/city/{{city_id}}/{{category}}
- Listing (canonical slug): {site}/listing/{{slug}}
- Seller storefront: {site}/seller/{{seller_id}}
- Company profile: {site}/company/{{employer_id}}
- Auctions: {site}/auctions · Deals: {site}/deals · Reels: {site}/reels
  · Flights: {site}/flights
- Sitemap index: {site}/sitemap.xml
  (children: {site}/sitemaps/static.xml,
  {site}/sitemaps/listings/{{page}}.xml)

## Categories and country hubs ({len(_category_rows(categories))} categories)

{chr(10).join(category_blocks)}

## Listing lifecycle and indexing policy

- Active, approved public listings are indexable and listed in the
  sitemap; discovery signals (sitemap + IndexNow) fire on publish,
  edit, expiry, sale and removal.
- Expired, sold or ended listings leave discovery immediately. For
  {ENDED_GRACE_DAYS} days after ending, the direct URL serves an honest
  noindex page with similar active listings; after that, crawlers and
  agents receive HTTP 410 with links to the category/city hubs and
  similar listings. Deleted or never-public listings return 404.
- Category and city hubs enter the sitemap only with at least
  {HUB_INDEX_MIN_LISTINGS} public listings; thinner hubs are
  noindex,follow, and empty hubs are not indexable pages.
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

- llms.txt: {site}/llms.txt
- API catalog: {site}/.well-known/api-catalog
- Agentic resource discovery: {site}/.well-known/ai-catalog.json
- Read-only MCP server: {site}/api/mcp (tools: search_public_listings,
  get_public_listing)
- API documentation: {site}/docs/api
- Agent skills: {site}/.well-known/agent-skills/index.json
- Markdown variants: send Accept: text/markdown on listing, category
  and city URLs.

## Policy

- Content-Signal: ai-train=no, search=yes, ai-input=yes. Training
  crawlers are disallowed in {site}/robots.txt; search, retrieval and
  user-fetch agents are allowed on public pages only.
- Private areas (accounts, chat, offers, wallet, administration,
  search query space) are disallowed and must not be accessed.
- The platform does not hold buyer/seller funds and offers no escrow
  or payment holding; buyers and sellers transact directly.
- Contact: {site}/contact · Terms: {site}/terms ·
  Privacy: {site}/privacy · Refunds: {site}/refunds
"""


# ---- sitemap hub rows ----------------------------------------------------
def hub_sitemap_rows(rows: list, known_categories, resolve=None) -> list:
    """(path, priority, lastmod) for hubs/cities clearing the thin gate.

    Aggregation rows are {_id: {category, country, city_id}, n, last}
    where last is the max updated_at in the group. Category x country
    hubs, city pages and city+category pages all require at least
    HUB_INDEX_MIN_LISTINGS public listings. lastmod is the newest
    listing update inside the hub (ISO date) or None when unknown —
    never a fabricated "today".
    """
    known = {str(key).lower() for key in known_categories}
    hubs, cities, city_cats = {}, {}, {}

    def bump(table, key, count, last):
        entry = table.setdefault(key, [0, None])
        entry[0] += count
        stamp = str(last or "")[:10]
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", stamp):
            stamp = ""
        if stamp and (entry[1] is None or stamp > entry[1]):
            entry[1] = stamp

    for row in rows or []:
        key = row.get("_id") or {}
        category = str(key.get("category") or "").strip().lower()
        if resolve is not None:
            category = str(resolve(category) or "").strip().lower()
        country = str(key.get("country") or "").upper()
        if (category not in known or category == "all"
                or country not in SUPPORTED_COUNTRIES):
            continue
        count = int(row.get("n") or 0)
        last = row.get("last")
        bump(hubs, (category, country), count, last)
        city_id = str(key.get("city_id") or "").strip().lower()
        if city_id and city_id.split("-")[0].upper() == country:
            bump(cities, city_id, count, last)
            bump(city_cats, (city_id, category), count, last)
    threshold = HUB_INDEX_MIN_LISTINGS
    out = [(f"/category/{quote(cat, safe='-._~')}?country_code={cc}",
            0.8, last)
           for (cat, cc), (n, last) in sorted(hubs.items())
           if n >= threshold]
    out += [(f"/city/{quote(city_id, safe='-._~')}", 0.7, last)
            for city_id, (n, last) in sorted(cities.items())
            if n >= threshold]
    out += [(f"/city/{quote(city_id, safe='-._~')}"
             f"/{quote(cat, safe='-._~')}", 0.6, last)
            for (city_id, cat), (n, last) in sorted(city_cats.items())
            if n >= threshold]
    return out
