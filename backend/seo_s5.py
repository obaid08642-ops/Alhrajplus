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
# mobile/src/deepLink.js parseDeepLink + mobile/App.js linking config and
# the AASA components mirror this table). City URLs land on the canonical
# Search / CategoryListings screens since the 2026-12-31 journey merge
# removed the CitySearch / CityCategory alias routes.
# ---------------------------------------------------------------------------
DEEP_LINK_ROUTES = [
    {"web": "/listing/:id", "app_screen": "ListingDetail",
     "app_path": "listing/:id", "ios_component": "/listing/*"},
    {"web": "/category/:categoryKey", "app_screen": "CategoryListings",
     "app_path": "category/:categoryKey", "ios_component": "/category/*"},
    {"web": "/city/:slug/:categoryKey", "app_screen": "CategoryListings",
     "app_path": "city/:slug/:categoryKey", "ios_component": "/city/*"},
    {"web": "/city/:slug", "app_screen": "Search",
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
                     "/city/*/jobs/*", "/*/city/*/market/*",
                     "/*/city/*/model/*", "/*/city/*/jobs/*"):
        components.append({"/": excluded, "exclude": True})
    for route in DEEP_LINK_ROUTES:
        if not route.get("app_screen"):
            continue  # web-only (e.g. /compare): never claim it
        path = route["ios_component"]
        # Share/deep links are country-prefixed (/{cc}/listing/...)
        # while the SEO canonical is bare (/listing/...): claim both
        # or iOS never opens shared links in the app. Android intent
        # filters and the Workers AASA already claim both forms.
        for candidate in (path, f"/*{path}"):
            if candidate not in seen:
                seen.add(candidate)
                components.append({"/": candidate})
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
            "association files only verify once shaary.net serves "
            "them over HTTPS from the production origin; merged "
            "config alone does not verify"),
    }


# ---------------------------------------------------------------------------
# UTM conventions + manual deal-post templates (social deals).
# ---------------------------------------------------------------------------
UTM_SOURCES = ("whatsapp", "telegram", "x", "facebook", "instagram",
               "snapchat", "tiktok", "copy", "admin")
UTM_MEDIUMS = ("social", "share", "referral", "qr")


def _valid_absolute_http_url(raw) -> bool:
    """True only for a well-formed absolute http(s) URL.

    Python validates the port lazily (only on ``.port`` access) and
    ``urlparse`` itself raises on malformed bracketed hosts, so both
    must be touched inside the guard. Userinfo, port 0, backslashes
    (browsers normalise ``\\`` to ``//``) and whitespace/control
    characters never belong in a share-card or UTM URL.
    """
    if not raw or "\\" in raw or any(ord(c) <= 0x20 for c in raw):
        return False
    try:
        parts = urlparse(raw)
        port = parts.port
        host = parts.hostname
        userinfo = parts.username or parts.password
    except ValueError:
        return False
    return (parts.scheme in ("http", "https") and bool(host)
            and not userinfo and port != 0)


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
    if not _valid_absolute_http_url(str(url or "")):
        raise ValueError("utm target must be an absolute http(s) URL")
    parts = urlparse(str(url or ""))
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
    brand_tag = "#شاري" if lang == "ar" else "#Shaary"
    if brand_tag not in tags:
        tags.append(brand_tag)
    facts = " • ".join(x for x in (price, city) if x)
    if lang == "ar":
        lines = [f"{title}"] + ([facts] if facts else []) + [
            "التفاصيل والصور والتواصل مع البائع:", url, " ".join(tags)]
    else:
        lines = [f"{title}"] + ([facts] if facts else []) + [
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
    if _valid_absolute_http_url(raw):
        return raw
    if (raw.startswith("/") and not raw.startswith("//")
            and "\\" not in raw
            and not any(ord(c) <= 0x20 for c in raw)):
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
    {"key": "shaary", "name_ar": "شاري", "name_en": "Shaary",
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
     "values": {"shaary": "yes", "haraj": "yes",
                "opensooq": "yes", "dubizzle": "yes"}},
    {"feature_ar": "وظائف ضمن نفس المنصة",
     "feature_en": "Jobs inside the same platform",
     "values": {"shaary": "yes", "haraj": "yes",
                "opensooq": "yes", "dubizzle": "yes"}},
    {"feature_ar": "شات داخل المنصة مع البائع",
     "feature_en": "In-platform chat with the seller",
     "values": {"shaary": "yes", "haraj": "not_stated",
                "opensooq": "yes", "dubizzle": "yes"}},
    {"feature_ar": "حفظ البحث وإعادة تشغيله",
     "feature_en": "Saved searches you can re-run",
     "values": {"shaary": "yes", "haraj": "not_stated",
                "opensooq": "yes", "dubizzle": "yes"}},
    {"feature_ar": "صفحة متجر للبائع",
     "feature_en": "Seller storefront page",
     "values": {"shaary": "yes", "haraj": "not_stated",
                "opensooq": "yes", "dubizzle": "not_stated"}},
    {"feature_ar": "مزادات داخل المنصة",
     "feature_en": "In-platform auctions",
     "values": {"shaary": "yes", "haraj": "not_stated",
                "opensooq": "not_stated", "dubizzle": "not_stated"}},
    {"feature_ar": "فيديو قصير (ريلز) لعرض الإعلانات",
     "feature_en": "Short video (reels) for listings",
     "values": {"shaary": "yes", "haraj": "not_stated",
                "opensooq": "yes", "dubizzle": "not_stated"}},
    {"feature_ar": "بحث بمساعدة الذكاء الاصطناعي",
     "feature_en": "AI-assisted search",
     "values": {"shaary": "yes", "haraj": "not_stated",
                "opensooq": "not_stated", "dubizzle": "yes"}},
    {"feature_ar": "عزل كامل بين الدول (كل سوق مستقل بإعلاناته وعملته)",
     "feature_en": "Full country isolation (each market separate)",
     "values": {"shaary": "yes", "haraj": "not_stated",
                "opensooq": "not_stated", "dubizzle": "not_stated"}},
    {"feature_ar": "واجهة برمجية عامة للبحث للوكلاء الذكيين (API/MCP)",
     "feature_en": "Public agent search API / MCP",
     "values": {"shaary": "yes", "haraj": "not_stated",
                "opensooq": "not_stated", "dubizzle": "not_stated"}},
    {"feature_ar": "حجز داخل المنصة",
     "feature_en": "In-platform booking",
     "values": {"shaary": "not_stated", "haraj": "not_stated",
                "opensooq": "not_stated", "dubizzle": "yes"},
     "note_ar": "شاري لا يحتجز أموال المشترين؛ التواصل والدفع مباشرة بين الطرفين.",
     "note_en": "Shaary never holds buyer money; parties deal directly."},
]


# POST90 audit 2أ-10: bot/agent HTML for the remaining UI languages
# (ur/hi/bn/fr; ar/en existed). Every string below is a translation of
# the same dated facts — no new claims per language, so hreflang
# alternates between the six renderings stay honest. Platform names
# stay in their Latin brand form outside ar.
COMPARE_LANGUAGES = ("ar", "en", "ur", "hi", "bn", "fr")
_COMPARE_I18N = {
    "ur": {
        "yes": "دستیاب", "not_stated": "جانچے گئے صفحے پر مذکور نہیں",
        "title": "کلاسیفائیڈ اشتہارات کے پلیٹ فارمز کا موازنہ",
        "intro": "شاری اور معروف کلاسیفائیڈ اشتہارات کے پلیٹ فارمز کا تاریخ شدہ، حقائق پر مبنی موازنہ، جو صرف اسی پر مبنی ہے جو ہر پلیٹ فارم اپنے عوامی صفحے پر بیان کرتا ہے۔ «جانچے گئے صفحے پر مذکور نہیں» کا مطلب ہے کہ ہم نے جائزے کی تاریخ کو دیکھے گئے صفحے پر یہ خصوصیت نہیں دیکھی؛ یہ اس کے نہ ہونے کا دعویٰ نہیں ہے۔ خصوصیات بدلتی رہتی ہیں؛ فیصلے سے پہلے ہر پلیٹ فارم کی ویب سائٹ دیکھیں۔",
        "disclaimer": "دوسرے پلیٹ فارمز کے نام اور نشانات ان کے مالکان کی ملکیت ہیں؛ یہاں ان کا ذکر صرف ادارتی موازنے کے لیے ہے، کسی وابستگی یا تائید کے بغیر۔",
        "reviewed": "ماخذ کے جائزے کی تاریخ", "updated": "آخری تازہ کاری",
        "sources": "ماخذ", "brand": "شاری",
        "features": [
            "کلاسیفائیڈ اشتہارات (گاڑیاں، جائیداد، الیکٹرانکس، فرنیچر…)",
            "اسی پلیٹ فارم کے اندر ملازمتیں",
            "بیچنے والے کے ساتھ پلیٹ فارم کے اندر چیٹ",
            "محفوظ کردہ تلاش دوبارہ چلانا",
            "بیچنے والے کی دکان کا صفحہ",
            "پلیٹ فارم کے اندر نیلامیاں",
            "اشتہارات دکھانے کے لیے مختصر ویڈیو (ریلز)",
            "مصنوعی ذہانت کی مدد سے تلاش",
            "ملکوں کے درمیان مکمل علیحدگی (ہر مارکیٹ اپنے اشتہارات اور کرنسی کے ساتھ الگ)",
            "ذہین ایجنٹوں کے لیے عوامی تلاش API / MCP",
            "پلیٹ فارم کے اندر بکنگ",
        ],
        "note": "شاری خریداروں کی رقم اپنے پاس نہیں رکھتا؛ فریقین براہ راست معاملہ کرتے ہیں۔",
    },
    "hi": {
        "yes": "उपलब्ध", "not_stated": "जाँचे गए पृष्ठ पर उल्लेख नहीं",
        "title": "क्लासीफाइड प्लेटफ़ॉर्म की तुलना",
        "intro": "शारी और जाने-माने क्लासीफाइड प्लेटफ़ॉर्म की तारीख़ सहित तथ्यात्मक तुलना, जो केवल उसी पर आधारित है जो हर प्लेटफ़ॉर्म अपने सार्वजनिक पृष्ठ पर बताता है। «जाँचे गए पृष्ठ पर उल्लेख नहीं» का मतलब है कि समीक्षा की तारीख़ को देखे गए पृष्ठ पर हमें वह सुविधा नहीं दिखी; यह उसके न होने का दावा नहीं है। सुविधाएँ बदलती रहती हैं; निर्णय से पहले हर प्लेटफ़ॉर्म की वेबसाइट देखें।",
        "disclaimer": "अन्य प्लेटफ़ॉर्म के नाम और चिह्न उनके मालिकों के हैं; यहाँ उनका उल्लेख केवल संपादकीय तुलना के लिए है, किसी संबंध या समर्थन के बिना।",
        "reviewed": "स्रोत समीक्षा की तारीख़", "updated": "अंतिम अद्यतन",
        "sources": "स्रोत", "brand": "Shaary",
        "features": [
            "क्लासीफाइड विज्ञापन (कारें, संपत्ति, इलेक्ट्रॉनिक्स, फ़र्नीचर…)",
            "उसी प्लेटफ़ॉर्म के अंदर नौकरियाँ",
            "विक्रेता के साथ प्लेटफ़ॉर्म के अंदर चैट",
            "सहेजी गई खोज फिर से चलाना",
            "विक्रेता की दुकान का पृष्ठ",
            "प्लेटफ़ॉर्म के अंदर नीलामी",
            "विज्ञापन दिखाने के लिए छोटा वीडियो (रील्स)",
            "AI-सहायता प्राप्त खोज",
            "देशों के बीच पूर्ण अलगाव (हर बाज़ार अपने विज्ञापनों और मुद्रा के साथ अलग)",
            "AI एजेंटों के लिए सार्वजनिक खोज API / MCP",
            "प्लेटफ़ॉर्म के अंदर बुकिंग",
        ],
        "note": "शारी खरीदारों का पैसा अपने पास नहीं रखता; पक्ष सीधे लेन-देन करते हैं।",
    },
    "bn": {
        "yes": "উপলব্ধ", "not_stated": "যাচাই করা পৃষ্ঠায় উল্লেখ নেই",
        "title": "ক্লাসিফায়েড প্ল্যাটফর্মের তুলনা",
        "intro": "আলশারি ও পরিচিত ক্লাসিফায়েড প্ল্যাটফর্মের তারিখসহ তথ্যভিত্তিক তুলনা, যা শুধুমাত্র প্রতিটি প্ল্যাটফর্ম তার প্রকাশ্য পৃষ্ঠায় যা বলে তার উপর ভিত্তি করে। «যাচাই করা পৃষ্ঠায় উল্লেখ নেই» মানে পর্যালোচনার তারিখে দেখা পৃষ্ঠায় আমরা সেই সুবিধাটি দেখিনি; এটি তার অনুপস্থিতির দাবি নয়। সুবিধা বদলাতে থাকে; সিদ্ধান্তের আগে প্রতিটি প্ল্যাটফর্মের ওয়েবসাইট দেখুন।",
        "disclaimer": "অন্যান্য প্ল্যাটফর্মের নাম ও চিহ্ন তাদের মালিকদের; এখানে সেগুলোর উল্লেখ শুধুমাত্র সম্পাদকীয় তুলনার জন্য, কোনো সম্পর্ক বা সমর্থন ছাড়াই।",
        "reviewed": "উৎস পর্যালোচনার তারিখ", "updated": "সর্বশেষ হালনাগাদ",
        "sources": "উৎস", "brand": "Shaary",
        "features": [
            "ক্লাসিফায়েড বিজ্ঞাপন (গাড়ি, সম্পত্তি, ইলেকট্রনিক্স, আসবাব…)",
            "একই প্ল্যাটফর্মের ভিতরে চাকরি",
            "বিক্রেতার সঙ্গে প্ল্যাটফর্মের ভিতরে চ্যাট",
            "সংরক্ষিত অনুসন্ধান আবার চালানো",
            "বিক্রেতার দোকানের পৃষ্ঠা",
            "প্ল্যাটফর্মের ভিতরে নিলাম",
            "বিজ্ঞাপন দেখানোর জন্য ছোট ভিডিও (রিলস)",
            "AI-সহায়ক অনুসন্ধান",
            "দেশগুলোর মধ্যে সম্পূর্ণ বিচ্ছিন্নতা (প্রতিটি বাজার তার বিজ্ঞাপন ও মুদ্রাসহ আলাদা)",
            "AI এজেন্টদের জন্য প্রকাশ্য অনুসন্ধান API / MCP",
            "প্ল্যাটফর্মের ভিতরে বুকিং",
        ],
        "note": "আলশারি ক্রেতাদের অর্থ নিজের কাছে রাখে না; পক্ষগুলো সরাসরি লেনদেন করে।",
    },
    "fr": {
        "yes": "Disponible",
        "not_stated": "Non mentionné sur la page auditée",
        "title": "Comparaison des plateformes de petites annonces",
        "intro": "Une comparaison datée et factuelle d'Shaary avec des plateformes de petites annonces connues, fondée uniquement sur ce que chaque plateforme indique sur sa page publique. « Non mentionné sur la page auditée » signifie que nous n'avons pas observé la fonction sur la page examinée à la date de révision ; ce n'est pas une affirmation de son absence. Les fonctions évoluent ; vérifiez le site de chaque plateforme avant de décider.",
        "disclaimer": "Les noms et marques des autres plateformes appartiennent à leurs propriétaires ; ils sont cités ici uniquement pour une comparaison éditoriale, sans affiliation ni approbation.",
        "reviewed": "Sources révisées le", "updated": "Dernière mise à jour",
        "sources": "Sources", "brand": "Shaary",
        "features": [
            "Petites annonces (voitures, immobilier, électronique, mobilier…)",
            "Emplois au sein de la même plateforme",
            "Discussion avec le vendeur dans la plateforme",
            "Recherches enregistrées relançables",
            "Page boutique du vendeur",
            "Enchères au sein de la plateforme",
            "Vidéo courte (reels) pour présenter les annonces",
            "Recherche assistée par IA",
            "Isolation complète entre pays (chaque marché séparé, avec ses annonces et sa devise)",
            "API / MCP de recherche publique pour agents IA",
            "Réservation au sein de la plateforme",
        ],
        "note": "Shaary ne détient jamais l'argent des acheteurs ; les parties traitent directement.",
    },
}


def _compare_lang(lang) -> str:
    code = str(lang or "ar").strip().lower()[:2]
    return code if code in COMPARE_LANGUAGES else "ar"


def comparison_payload(lang="ar") -> dict:
    lang = _compare_lang(lang)
    i18n = _COMPARE_I18N.get(lang)
    if i18n:
        return {
            "lang": lang,
            "path": f"/compare?lang={lang}",
            "reviewed_at": COMPARISON_REVIEWED_AT,
            "updated_at": COMPARISON_UPDATED_AT,
            "title": i18n["title"],
            "intro": i18n["intro"],
            "platforms": [
                {"key": p["key"], "name": p["name_en"],
                 "source": p["source"]} for p in _PLATFORMS],
            "rows": [
                {"feature": i18n["features"][i],
                 "values": {k: (i18n["yes"] if v == "yes"
                                else i18n["not_stated"])
                            for k, v in row["values"].items()},
                 "note": i18n["note"] if row.get("note_en") else None}
                for i, row in enumerate(_ROWS)],
            "disclaimer": i18n["disclaimer"],
        }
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
            "مقارنة واقعية مؤرخة بين شاري ومنصات إعلانات مبوبة "
            "معروفة، مبنية فقط على ما تعلنه كل منصة في صفحتها العامة. "
            "«غير مذكور في الصفحة المدققة» تعني أننا لم نلاحظ الميزة في "
            "الصفحة التي راجعناها بتاريخ المراجعة، وليست ادعاءً بغيابها. "
            "الميزات تتغير؛ تحقق من موقع كل منصة قبل القرار."
            if lang == "ar" else
            "A dated, factual comparison of Shaary with well-known "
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
    ar_url = site + "/compare"
    esc = lambda v: _html.escape(str(v or ""), quote=True)
    alternate_tags = "\n".join(
        f'<link rel="alternate" hreflang="{code}" href="'
        f'{esc(ar_url if code == "ar" else ar_url + "?lang=" + code)}" />'
        for code in COMPARE_LANGUAGES)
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
    rtl = data["lang"] in ("ar", "ur")
    i18n = _COMPARE_I18N.get(data["lang"]) or {}
    reviewed_label = i18n.get(
        "reviewed",
        "تاريخ مراجعة المصادر" if data["lang"] == "ar"
        else "Sources reviewed")
    updated_label = i18n.get(
        "updated", "آخر تحديث" if data["lang"] == "ar" else "Last updated")
    sources_label = i18n.get(
        "sources", "المصادر" if data["lang"] == "ar" else "Sources")
    brand = i18n.get(
        "brand", "شاري" if data["lang"] == "ar" else "Shaary")
    return f'''<!doctype html>
<html lang="{data["lang"]}" dir="{"rtl" if rtl else "ltr"}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="index, follow, max-snippet:-1" />
<title>{esc(data["title"])} | {esc(brand)}</title>
<meta name="description" content="{esc(data["intro"])}" />
<link rel="canonical" href="{esc(canonical)}" />
{alternate_tags}
<link rel="alternate" hreflang="x-default" href="{esc(ar_url)}" />
<meta property="og:type" content="website" />
<meta property="og:title" content="{esc(data["title"])}" />
<meta property="og:description" content="{esc(data["intro"])}" />
<meta property="og:url" content="{esc(canonical)}" />
<meta property="og:image" content="{esc(site)}/og-image.png" />
<meta property="og:image:alt" content="{esc(data["title"])}" />
<meta property="og:site_name" content="{esc(brand)}" />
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
    i18n = _COMPARE_I18N.get(data["lang"]) or {}
    reviewed = i18n.get(
        "reviewed", "تاريخ مراجعة المصادر" if data["lang"] == "ar"
        else "Sources reviewed")
    updated = i18n.get(
        "updated", "آخر تحديث" if data["lang"] == "ar" else "Last updated")
    sources = i18n.get(
        "sources", "المصادر" if data["lang"] == "ar" else "Sources")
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
