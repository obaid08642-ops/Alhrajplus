"""SEO S5 slice B: ASO/deep-links/social-deals/comparison surfaces.

Pure builders only — no DB, no network, no invented identifiers.

* App/Universal Links documents are generated ONLY from real env/config
  values (Apple team/bundle, Android package + SHA-256 fingerprints).
  Unconfigured or placeholder values yield ``{}`` / ``[]`` so the
  ``/.well-known/*`` endpoints 404 until the owner configures them;
  a fake association file is worse than none (it would claim another
  app's identity to the OS).
* Deal-post templates are for MANUAL/admin sharing. Nothing here posts
  anywhere; auto-posting needs owner social accounts + tokens.
* The competitor comparison is dated, sourced, and worded so a feature
  we did not observe on a competitor's audited public page reads
  "not stated on the audited page", never "they don't have it".
  Competitor names appear only in visible page content — never in
  meta keywords or any hidden metadata.
"""
from __future__ import annotations

import html as _html
import json
import os
import re
from urllib.parse import quote, urlencode, urlparse, urlunparse, parse_qsl

# ---------------------------------------------------------------------------
# Deep-link route mapping: web path <-> app screen (single source of truth;
# mobile/App.js linking config and the AASA components mirror this table).
# ---------------------------------------------------------------------------
DEEP_LINK_ROUTES = [
    {"web": "/listing/:id", "app_screen": "ListingDetail",
     "app_path": "listing/:id", "ios_component": "/listing/*"},
    {"web": "/category/:categoryKey", "app_screen": "CategoryListings",
     "app_path": "category/:categoryKey", "ios_component": "/category/*"},
    {"web": "/city/:slug/:categoryKey", "app_screen": "CityCategory",
     "app_path": "city/:slug/:categoryKey", "ios_component": "/city/*"},
    {"web": "/city/:slug", "app_screen": "CitySearch",
     "app_path": "city/:slug", "ios_component": "/city/*"},
    {"web": "/seller/:sellerId", "app_screen": "SellerProfile",
     "app_path": "seller/:sellerId", "ios_component": "/seller/*"},
    {"web": "/company/:employerId", "app_screen": "Company",
     "app_path": "company/:employerId", "ios_component": "/company/*"},
    {"web": "/deals", "app_screen": "Deals", "app_path": "deals",
     "ios_component": "/deals"},
    {"web": "/auctions", "app_screen": "Auctions", "app_path": "auctions",
     "ios_component": "/auctions"},
    {"web": "/reels", "app_screen": "ReelsTab", "app_path": "reels",
     "ios_component": "/reels"},
    {"web": "/compare", "app_screen": None, "app_path": None,
     "ios_component": "/compare",
     "note": "web-only comparison page; opens in browser until an app "
             "screen exists"},
]

_PLACEHOLDER = re.compile(
    r"REPLACE|YOUR_|XXXX|TODO|EXAMPLE|PLACEHOLDER", re.IGNORECASE)
_SHA256 = re.compile(r"(?:[0-9A-F]{2}:){31}[0-9A-F]{2}")
_PACKAGE = re.compile(r"[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+")
_TEAM_ID = re.compile(r"[A-Z0-9]{10}")
_BUNDLE_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9.-]*[A-Za-z0-9]")


def _env(env, name):
    return str((env if env is not None else os.environ).get(name) or "").strip()


def android_asset_links(env=None) -> list:
    """assetlinks.json statements from env, or [] when unconfigured.

    Env: ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS (comma-separated
    colon-hex SHA-256 of the release signing cert, from Play Console)
    and optional ANDROID_APP_LINK_PACKAGE (default the app.json package).
    """
    fingerprints = []
    for value in _env(env, "ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS").split(","):
        candidate = value.strip().upper()
        repeated_byte = len(set(candidate.replace(":", ""))) <= 2 \
            and len(set(candidate.split(":"))) == 1
        if (_SHA256.fullmatch(candidate) and not repeated_byte
                and not _PLACEHOLDER.search(candidate)):
            if candidate not in fingerprints:
                fingerprints.append(candidate)
    if not fingerprints:
        return []
    package = _env(env, "ANDROID_APP_LINK_PACKAGE") or "com.harajplus.app"
    if not _PACKAGE.fullmatch(package) or _PLACEHOLDER.search(package):
        return []
    return [{
        "relation": ["delegate_permission/common.handle_all_urls"],
        "target": {"namespace": "android_app", "package_name": package,
                   "sha256_cert_fingerprints": fingerprints},
    }]


def apple_app_site_association(env=None) -> dict:
    """AASA document from env, or {} when unconfigured.

    Env: IOS_UNIVERSAL_LINK_APP_IDS (comma-separated TEAMID.bundle.id)
    or the pair APPLE_TEAM_ID + IOS_BUNDLE_ID (default bundle from
    app.json). The team id is owner-only (Apple Developer membership).
    """
    app_ids = []
    for value in _env(env, "IOS_UNIVERSAL_LINK_APP_IDS").split(","):
        candidate = value.strip()
        team, _, bundle = candidate.partition(".")
        if (_TEAM_ID.fullmatch(team) and len(set(team)) > 1
                and _BUNDLE_ID.fullmatch(bundle)
                and not _PLACEHOLDER.search(candidate)
                and candidate not in app_ids):
            app_ids.append(candidate)
    if not app_ids:
        team = _env(env, "APPLE_TEAM_ID")
        bundle = _env(env, "IOS_BUNDLE_ID") or "com.harajplus.app"
        if (_TEAM_ID.fullmatch(team) and len(set(team)) > 1
                and _BUNDLE_ID.fullmatch(bundle)
                and not _PLACEHOLDER.search(team + bundle)):
            app_ids = [f"{team}.{bundle}"]
    if not app_ids:
        return {}
    components, seen = [], set()
    # City sub-surfaces with no app screen (model/jobs landings and
    # market reports) stay in the browser; /city/* alone would
    # claim them into an unmatched app route.
    for excluded in ("/city/*/market/*", "/city/*/model/*",
                     "/city/*/jobs/*"):
        components.append({"/": excluded, "exclude": True})
    for route in DEEP_LINK_ROUTES:
        if not route.get("app_screen"):
            continue  # web-only (e.g. /compare): never claim it
        path = route["ios_component"]
        if path not in seen:
            seen.add(path)
            components.append({"/": path})
    return {"applinks": {"details": [{"appIDs": app_ids,
                                      "components": components}]}}


def deep_link_config_status(env=None) -> dict:
    """Configured-or-not per platform, naming missing env vars only.

    Never echoes values: fingerprints/team ids are public once served,
    but a status endpoint must not become a config oracle pre-launch.
    """
    android = bool(android_asset_links(env))
    ios = bool(apple_app_site_association(env))
    return {
        "android_app_links_configured": android,
        "ios_universal_links_configured": ios,
        "missing_env": (
            ([] if android else ["ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS"])
            + ([] if ios else ["IOS_UNIVERSAL_LINK_APP_IDS or APPLE_TEAM_ID"])),
        "routes": DEEP_LINK_ROUTES,
        "final_domain_blocked": (
            "association files only verify on the final production "
            "domain over HTTPS; domain/name decision (S0) is owner-pending"),
    }


# ---------------------------------------------------------------------------
# UTM conventions + manual deal-post templates (social deals).
# ---------------------------------------------------------------------------
UTM_SOURCES = ("whatsapp", "telegram", "x", "facebook", "instagram",
               "snapchat", "tiktok", "copy", "admin")
UTM_MEDIUMS = ("social", "share", "referral", "qr")


def _utm_slug(value, fallback):
    slug = re.sub(r"[^a-z0-9]+", "-", str(value or "").strip().lower())
    return slug.strip("-")[:60] or fallback


def build_utm_url(url, *, source, medium="social", campaign="deal",
                  content=None) -> str:
    """Append convention UTM params; unknown source/medium is an error,
    not a silently invented taxonomy value."""
    source = str(source or "").strip().lower()
    medium = str(medium or "").strip().lower()
    if source not in UTM_SOURCES:
        raise ValueError(f"unknown utm_source: {source!r}")
    if medium not in UTM_MEDIUMS:
        raise ValueError(f"unknown utm_medium: {medium!r}")
    parts = urlparse(str(url or ""))
    if parts.scheme not in ("http", "https") or not parts.netloc:
        raise ValueError("utm target must be an absolute http(s) URL")
    query = dict(parse_qsl(parts.query, keep_blank_values=True))
    query.update({
        "utm_source": source,
        "utm_medium": medium,
        "utm_campaign": _utm_slug(campaign, "deal"),
    })
    if content:
        query["utm_content"] = _utm_slug(content, "listing")
    return urlunparse(parts._replace(query=urlencode(query)))


def _honest_price(listing):
    """(amount, currency_code) only for a real active sale price.

    Mirrors the OG/schema honesty rules: jobs/services salaries,
    auction bids, on-request and ended listings never get a price in
    a share post.
    """
    category = str(listing.get("category") or "").lower()
    cf = listing.get("custom_fields") or {}
    if category in ("jobs", "services", "auctions"):
        return None
    if (str(listing.get("listing_format") or "").lower() == "auction"
            or cf.get("is_auction") in (True, "yes", "true", 1)):
        return None
    if str(cf.get("price_mode") or "").strip().lower() not in (
            "", "fixed", "negotiable"):
        return None  # free / on_request / unknown: no sale price
    if str(listing.get("status") or "active").lower() != "active":
        return None
    raw = listing.get("price")
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        return None
    amount = float(raw)
    if amount <= 0 or amount != amount or amount == float("inf"):
        return None
    currency = str(listing.get("currency_code") or listing.get("currency")
                   or "").strip()
    if not currency:
        return None  # an amount with no currency is not a price claim
    return amount, currency


def _price_label(listing, lang):
    honest = _honest_price(listing)
    if not honest:
        return ""
    amount, currency = honest
    shown = f"{amount:,.0f}" if amount == int(amount) else f"{amount:,.2f}"
    return f"{shown} {currency}".strip()


def deal_post(listing, *, site, canonical_url, channel="whatsapp",
              lang="ar") -> dict:
    """Manual-share deal post from listing data. No auto-posting.

    Returns ready-to-paste text + UTM-tagged URL + per-channel share
    intents an admin/seller taps themselves. Hashtags come from the
    listing's own category/city only — never competitor names.
    """
    lang = "en" if str(lang).lower().startswith("en") else "ar"
    title = str(listing.get("title") or "").strip()[:160]
    city = str(listing.get("city") or "").strip()
    price = _price_label(listing, lang)
    url = build_utm_url(canonical_url, source=channel, medium="social",
                        campaign="deal",
                        content=str(listing.get("slug")
                                    or listing.get("id") or "listing"))
    tags = []
    for raw in (listing.get("category"), city):
        tag = re.sub(r"[^\w\u0600-\u06ff]+", "_", str(raw or "").strip(),
                     flags=re.UNICODE).strip("_")
        if tag and tag not in tags:
            tags.append("#" + tag)
    brand_tag = "#الحراج_بلس" if lang == "ar" else "#AlhrajPlus"
    if brand_tag not in tags:
        tags.append(brand_tag)
    facts = " • ".join(x for x in (price, city) if x)
    if lang == "ar":
        lines = [f"🔥 {title}"] + ([facts] if facts else []) + [
            "التفاصيل والصور والتواصل مع البائع:", url, " ".join(tags)]
    else:
        lines = [f"🔥 {title}"] + ([facts] if facts else []) + [
            "Details, photos and seller contact:", url, " ".join(tags)]
    text = "\n".join(lines)
    images = listing.get("images") or []
    image = next((str(i) for i in images
                  if str(i).startswith(("https://", "http://"))), "")
    enc_text, enc_url = quote(text), quote(url, safe="")
    return {
        "manual_only": True,
        "auto_posting": False,
        "channel": channel,
        "lang": lang,
        "text": text,
        "url": url,
        "image": image or f"{str(site).rstrip('/')}/og-image.png",
        "share_intents": {
            "whatsapp": f"https://wa.me/?text={enc_text}",
            "telegram": f"https://t.me/share/url?url={enc_url}&text={enc_text}",
            "x": f"https://twitter.com/intent/tweet?text={enc_text}",
            "facebook": f"https://www.facebook.com/sharer/sharer.php?u={enc_url}",
        },
    }


# ---------------------------------------------------------------------------
# Share-card (OG) audit + normalization.
# ---------------------------------------------------------------------------
_OG_REQUIRED = ("og:type", "og:title", "og:description", "og:url",
                "og:image", "og:site_name", "twitter:card",
                "twitter:title", "twitter:description", "twitter:image")


def audit_og_tags(html_text) -> dict:
    """Check a share-card document for the required OG/Twitter tags and
    absolute image/url values. Returns {ok, missing, issues}."""
    text = str(html_text or "")
    found = {}
    for match in re.finditer(
            r'<meta\s+(?:property|name)="([^"]+)"\s+content="([^"]*)"',
            text, re.IGNORECASE):
        found.setdefault(match.group(1).lower(), match.group(2))
    missing = [tag for tag in _OG_REQUIRED if not found.get(tag)]
    issues = []
    for tag in ("og:image", "og:url", "twitter:image"):
        value = found.get(tag) or ""
        if value and not value.startswith(("https://", "http://")):
            issues.append(f"{tag} is not absolute: {value[:80]}")
    if found.get("og:image") and not found.get("og:image:alt"):
        issues.append("og:image:alt missing")
    if re.search(r'<meta\s+name="keywords"', text, re.IGNORECASE):
        issues.append("meta keywords present (policy: none on share cards)")
    return {"ok": not missing and not issues, "missing": missing,
            "issues": issues, "tags": sorted(found)}


def absolute_image_url(image, site) -> str:
    """Normalize a listing image to an absolute http(s) URL or the
    site fallback card. Relative paths get the site origin; data:/
    blob:/javascript: never reach a share card."""
    raw = str(image or "").strip()
    site = str(site or "").rstrip("/")
    if raw.startswith(("https://", "http://")):
        return raw
    if raw.startswith("/") and not raw.startswith("//"):
        return site + raw
    return f"{site}/og-image.png"


# ---------------------------------------------------------------------------
# Competitor comparison (legal, dated, sourced; visible content only).
# Facts below are limited to what the repo's dated competitor audits
# observed on each competitor's own public page, plus our own shipped
# surfaces. "not_stated" = not observed on the audited page.
# ---------------------------------------------------------------------------
COMPARISON_REVIEWED_AT = "2026-08-16"   # competitor page audits (repo)
COMPARISON_UPDATED_AT = "2026-12-10"    # this page's editorial date

_PLATFORMS = [
    {"key": "alhrajplus", "name_ar": "الحراج بلس", "name_en": "Alhraj Plus",
     "source": None},
    {"key": "haraj", "name_ar": "حراج", "name_en": "Haraj",
     "source": "https://haraj.com.sa/en/"},
    {"key": "opensooq", "name_ar": "السوق المفتوح", "name_en": "OpenSooq",
     "source": "https://www.opensooq.com/en"},
    {"key": "dubizzle", "name_ar": "دوبزل", "name_en": "dubizzle",
     "source": "https://uae.dubizzle.com/"},
]

# value: "yes" | "not_stated"; note keys are per-language short facts.
_ROWS = [
    {"feature_ar": "إعلانات مبوبة (سيارات، عقار، أجهزة، أثاث…)",
     "feature_en": "Classifieds (cars, property, electronics, furniture…)",
     "values": {"alhrajplus": "yes", "haraj": "yes",
                "opensooq": "yes", "dubizzle": "yes"}},
    {"feature_ar": "وظائف ضمن نفس المنصة",
     "feature_en": "Jobs inside the same platform",
     "values": {"alhrajplus": "yes", "haraj": "yes",
                "opensooq": "yes", "dubizzle": "yes"}},
    {"feature_ar": "شات داخل المنصة مع البائع",
     "feature_en": "In-platform chat with the seller",
     "values": {"alhrajplus": "yes", "haraj": "not_stated",
                "opensooq": "yes", "dubizzle": "yes"}},
    {"feature_ar": "حفظ البحث وإعادة تشغيله",
     "feature_en": "Saved searches you can re-run",
     "values": {"alhrajplus": "yes", "haraj": "not_stated",
                "opensooq": "yes", "dubizzle": "yes"}},
    {"feature_ar": "صفحة متجر للبائع",
     "feature_en": "Seller storefront page",
     "values": {"alhrajplus": "yes", "haraj": "not_stated",
                "opensooq": "yes", "dubizzle": "not_stated"}},
    {"feature_ar": "مزادات داخل المنصة",
     "feature_en": "In-platform auctions",
     "values": {"alhrajplus": "yes", "haraj": "not_stated",
                "opensooq": "not_stated", "dubizzle": "not_stated"}},
    {"feature_ar": "فيديو قصير (ريلز) لعرض الإعلانات",
     "feature_en": "Short video (reels) for listings",
     "values": {"alhrajplus": "yes", "haraj": "not_stated",
                "opensooq": "yes", "dubizzle": "not_stated"}},
    {"feature_ar": "بحث بمساعدة الذكاء الاصطناعي",
     "feature_en": "AI-assisted search",
     "values": {"alhrajplus": "yes", "haraj": "not_stated",
                "opensooq": "not_stated", "dubizzle": "yes"}},
    {"feature_ar": "عزل كامل بين الدول (كل سوق مستقل بإعلاناته وعملته)",
     "feature_en": "Full country isolation (each market separate)",
     "values": {"alhrajplus": "yes", "haraj": "not_stated",
                "opensooq": "not_stated", "dubizzle": "not_stated"}},
    {"feature_ar": "واجهة برمجية عامة للبحث للوكلاء الذكيين (API/MCP)",
     "feature_en": "Public agent search API / MCP",
     "values": {"alhrajplus": "yes", "haraj": "not_stated",
                "opensooq": "not_stated", "dubizzle": "not_stated"}},
    {"feature_ar": "حجز داخل المنصة",
     "feature_en": "In-platform booking",
     "values": {"alhrajplus": "not_stated", "haraj": "not_stated",
                "opensooq": "not_stated", "dubizzle": "yes"},
     "note_ar": "الحراج بلس لا يحتجز أموال المشترين؛ التواصل والدفع مباشرة بين الطرفين.",
     "note_en": "Alhraj Plus never holds buyer money; parties deal directly."},
]


def comparison_payload(lang="ar") -> dict:
    lang = "en" if str(lang).lower().startswith("en") else "ar"
    yes = "متوفر" if lang == "ar" else "Available"
    not_stated = ("غير مذكور في الصفحة المدققة" if lang == "ar"
                  else "Not stated on the audited page")
    return {
        "lang": lang,
        "path": "/compare" if lang == "ar" else "/compare?lang=en",
        "reviewed_at": COMPARISON_REVIEWED_AT,
        "updated_at": COMPARISON_UPDATED_AT,
        "title": ("مقارنة منصات الإعلانات المبوبة" if lang == "ar"
                  else "Classifieds platform comparison"),
        "intro": (
            "مقارنة واقعية مؤرخة بين الحراج بلس ومنصات إعلانات مبوبة "
            "معروفة، مبنية فقط على ما تعلنه كل منصة في صفحتها العامة. "
            "«غير مذكور في الصفحة المدققة» تعني أننا لم نلاحظ الميزة في "
            "الصفحة التي راجعناها بتاريخ المراجعة، وليست ادعاءً بغيابها. "
            "الميزات تتغير؛ تحقق من موقع كل منصة قبل القرار."
            if lang == "ar" else
            "A dated, factual comparison of Alhraj Plus with well-known "
            "classifieds platforms, based only on what each platform "
            "states on its own public page. \"Not stated on the audited "
            "page\" means we did not observe the feature on the page "
            "reviewed on the review date — it is not a claim that the "
            "feature does not exist. Features change; check each "
            "platform's site before deciding."),
        "platforms": [
            {"key": p["key"],
             "name": p["name_ar"] if lang == "ar" else p["name_en"],
             "source": p["source"]}
            for p in _PLATFORMS],
        "rows": [
            {"feature": row["feature_ar"] if lang == "ar"
             else row["feature_en"],
             "values": {k: (yes if v == "yes" else not_stated)
                        for k, v in row["values"].items()},
             "note": row.get("note_ar") if lang == "ar"
             else row.get("note_en")}
            for row in _ROWS],
        "disclaimer": (
            "أسماء المنصات الأخرى وعلاماتها ملك لأصحابها، وذكرها هنا "
            "للمقارنة التحريرية فقط دون أي ارتباط أو تأييد."
            if lang == "ar" else
            "Other platforms' names and marks belong to their owners; "
            "they are named here for editorial comparison only, with "
            "no affiliation or endorsement."),
    }


def comparison_html(site, lang="ar") -> str:
    """Bot/agent HTML for /compare — same facts as the human SPA page
    (both render comparison_payload), no meta keywords, no hidden text."""
    data = comparison_payload(lang)
    site = str(site or "").rstrip("/")
    canonical = site + data["path"]
    ar_url, en_url = site + "/compare", site + "/compare?lang=en"
    esc = lambda v: _html.escape(str(v or ""), quote=True)
    head_cells = "".join(
        f'<th scope="col">{esc(p["name"])}</th>' for p in data["platforms"])
    body_rows = ""
    for row in data["rows"]:
        cells = "".join(
            f'<td>{esc(row["values"][p["key"]])}</td>'
            for p in data["platforms"])
        note = (f'<p>{esc(row["note"])}</p>' if row.get("note") else "")
        body_rows += (f'<tr><th scope="row">{esc(row["feature"])}{note}'
                      f'</th>{cells}</tr>')
    sources = "".join(
        f'<li>{esc(p["name"])}: <a href="{esc(p["source"])}" '
        f'rel="noopener">{esc(p["source"])}</a></li>'
        for p in data["platforms"] if p["source"])
    schema = {
        "@context": "https://schema.org", "@type": "WebPage",
        "@id": canonical, "url": canonical, "name": data["title"],
        "description": data["intro"], "inLanguage": data["lang"],
        "dateModified": data["updated_at"],
    }
    schema_json = json.dumps(schema, ensure_ascii=False).replace(
        "<", "\\u003c")
    rtl = data["lang"] == "ar"
    reviewed_label = "تاريخ مراجعة المصادر" if rtl else "Sources reviewed"
    updated_label = "آخر تحديث" if rtl else "Last updated"
    sources_label = "المصادر" if rtl else "Sources"
    return f'''<!doctype html>
<html lang="{data["lang"]}" dir="{"rtl" if rtl else "ltr"}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="index, follow, max-snippet:-1" />
<title>{esc(data["title"])} | {"الحراج بلس" if rtl else "Alhraj Plus"}</title>
<meta name="description" content="{esc(data["intro"])}" />
<link rel="canonical" href="{esc(canonical)}" />
<link rel="alternate" hreflang="ar" href="{esc(ar_url)}" />
<link rel="alternate" hreflang="en" href="{esc(en_url)}" />
<link rel="alternate" hreflang="x-default" href="{esc(ar_url)}" />
<meta property="og:type" content="website" />
<meta property="og:title" content="{esc(data["title"])}" />
<meta property="og:description" content="{esc(data["intro"])}" />
<meta property="og:url" content="{esc(canonical)}" />
<meta property="og:image" content="{esc(site)}/og-image.png" />
<meta property="og:image:alt" content="{esc(data["title"])}" />
<meta property="og:site_name" content="{"الحراج بلس" if rtl else "Alhraj Plus"}" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="{esc(data["title"])}" />
<meta name="twitter:description" content="{esc(data["intro"])}" />
<meta name="twitter:image" content="{esc(site)}/og-image.png" />
<script type="application/ld+json">{schema_json}</script>
</head>
<body>
<main>
<h1>{esc(data["title"])}</h1>
<p>{esc(data["intro"])}</p>
<p>{reviewed_label}: {data["reviewed_at"]} • {updated_label}: {data["updated_at"]}</p>
<table>
<thead><tr><th scope="col"></th>{head_cells}</tr></thead>
<tbody>{body_rows}</tbody>
</table>
<h2>{sources_label}</h2>
<ul>{sources}</ul>
<p>{esc(data["disclaimer"])}</p>
</main>
</body>
</html>'''


def comparison_markdown(site, lang="ar") -> str:
    """Agent markdown twin of /compare (same payload, same facts)."""
    data = comparison_payload(lang)
    site = str(site or "").rstrip("/")
    canonical = site + data["path"]
    reviewed = ("تاريخ مراجعة المصادر" if data["lang"] == "ar"
                else "Sources reviewed")
    updated = "آخر تحديث" if data["lang"] == "ar" else "Last updated"
    sources = "المصادر" if data["lang"] == "ar" else "Sources"
    lines = [
        "---",
        f"title: {json.dumps(data['title'], ensure_ascii=False)}",
        f"url: {json.dumps(canonical, ensure_ascii=False)}",
        f"language: {data['lang']}",
        f"date_modified: {data['updated_at']}",
        "content_signal: ai-train=no, search=yes, ai-input=yes",
        "---", "", f"# {data['title']}", "", data["intro"], "",
        f"{reviewed}: {data['reviewed_at']} • "
        f"{updated}: {data['updated_at']}", "",
        "| | " + " | ".join(p["name"] for p in data["platforms"])
        + " |",
        "|---|" + "---|" * len(data["platforms"]),
    ]
    for row in data["rows"]:
        cells = " | ".join(row["values"][p["key"]]
                            for p in data["platforms"])
        lines.append(f"| {row['feature']} | {cells} |")
        if row.get("note"):
            lines.append(f"  {row['note']}")
    lines += ["", f"## {sources}", ""]
    lines += [f"- {p['name']}: {p['source']}"
              for p in data["platforms"] if p["source"]]
    lines += ["", data["disclaimer"], ""]
    return "\n".join(lines)
