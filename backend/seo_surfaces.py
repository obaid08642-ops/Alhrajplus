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
from html import escape as html_escape
from typing import Optional
from urllib.parse import quote

SUPPORTED_COUNTRIES = ("SA", "AE", "KW", "QA", "BH", "OM", "EG")
DEFAULT_HUB_COUNTRY = "SA"
CITY_INDEX_MIN_LISTINGS = 3

COUNTRY_NAMES_AR = {
    "SA": "السعودية", "AE": "الإمارات", "KW": "الكويت", "QA": "قطر",
    "BH": "البحرين", "OM": "عُمان", "EG": "مصر",
}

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


def offer_schema(listing: dict, canonical: str) -> Optional[dict]:
    """Honest Offer: free=0, on_request=None, else the real price."""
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
        "availability": "https://schema.org/InStock",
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
    schema_json = json.dumps([document, breadcrumb],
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
