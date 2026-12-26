"""Single domain plug-in (SEO S0-ready).

ONE env var drives every public surface: ``SITE_URL``.

    SITE_URL=https://www.example.com

Derived from it (never hardcode a domain elsewhere):
canonical/OG/schema URLs, sitemap, robots.txt, llms.txt, IndexNow
host + key location, CORS default origins, email links/footers,
support/contact mailboxes, deep-link prefixes, associated domains
(iOS applinks / Android intent hosts), store-link fallbacks.

Legacy aliases still honoured so existing deploys keep working:
``FRONTEND_URL`` (previous name for the same origin) and
``BACKEND_PUBLIC_URL`` (API origin, only when it really differs).

Documented fallback: when neither SITE_URL nor FRONTEND_URL is set
the canonical ``https://www.shaary.net`` is used so
local/dev/test runs stay deterministic. Production env-check
(``env_errors``) FAILS CLOSED on that placeholder — a real launch
must name its real domain explicitly (SITE_URL=https://www.shaary.net).
"""
from __future__ import annotations

import os
import re
from urllib.parse import urlparse

FALLBACK_SITE_URL = "https://www.shaary.net"
FALLBACK_HOST = "shaary.net"

# Origins that stay allowed during/after a domain migration so old
# links, previews and the legacy domain keep working until the owner
# retires them. These are transition allowances, not canonicals.
LEGACY_CORS_ORIGINS = (
    # Pre-rename hosts (alhraj.online / alhrajplus.com) stay allowed for
    # CORS during the transition; canonical is https://www.shaary.net.
    "https://alhraj.online",
    "https://www.alhraj.online",
    "https://alhrajplus.com",
    "https://www.alhrajplus.com",
    "https://haraj-plus.web.app",
    "https://haraj-plus.firebaseapp.com",
    "https://haraj-plus.vercel.app",
    "https://alhrajplus.vercel.app",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
)

_HOST_RE = re.compile(
    r"^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$")


def _env(env=None):
    return os.environ if env is None else env


def _clean(value) -> str:
    """Only a real string counts; anything else is unset.

    Stored/imported env can carry bool/int/list/dict values: str()
    stringifying them minted fake support emails ("True") and store
    URLs ("['https://x']"), and str(10**5000) crashed past the
    4300-digit limit instead of failing closed to the fallback.
    """
    return value.strip() if isinstance(value, str) else ""


def _get(env, key) -> str:
    try:
        return _clean(_env(env).get(key))
    except Exception:
        return ""


def normalize_origin(raw) -> str:
    """Normalize an origin or raise ValueError. Bare host -> https."""
    value = _clean(raw).rstrip("/")
    if not value:
        raise ValueError("empty origin")
    if "://" not in value:
        value = "https://" + value
    parsed = urlparse(value)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("invalid origin")
    host = parsed.hostname.lower()
    if host != "localhost" and not _HOST_RE.match(host):
        raise ValueError(f"invalid host: {host!r}")
    port = f":{parsed.port}" if parsed.port else ""
    # The shaary.net apex redirects to www, so canonicals
    # must name www. Any other domain is taken exactly as configured
    # (apex vs www is the owner's DNS choice, not ours to second-guess).
    if host == FALLBACK_HOST:
        host = "www." + host
    return f"{parsed.scheme}://{host}{port}"


def site_url(env=None) -> str:
    """Canonical public origin. SITE_URL > FRONTEND_URL > fallback."""
    for key in ("SITE_URL", "FRONTEND_URL"):
        raw = _get(env, key)
        if raw:
            try:
                return normalize_origin(raw)
            except ValueError:
                continue
    return FALLBACK_SITE_URL


def configured_site_url(env=None) -> str:
    """SITE_URL/FRONTEND_URL when actually set, else '' (no fallback)."""
    for key in ("SITE_URL", "FRONTEND_URL"):
        raw = _get(env, key)
        if raw:
            try:
                return normalize_origin(raw)
            except ValueError:
                continue
    return ""


def site_url_or(request_base: str = "", env=None) -> str:
    """Configured origin, else the request's own base (OAuth/email
    callbacks on an unconfigured deploy), else the placeholder."""
    return (configured_site_url(env)
            or _clean(request_base).rstrip("/")
            or FALLBACK_SITE_URL)


def site_host(env=None) -> str:
    return urlparse(site_url(env)).hostname or FALLBACK_HOST


def apex_host(env=None) -> str:
    host = site_host(env)
    return host[4:] if host.startswith("www.") else host


def host_variants(env=None) -> list:
    """[configured host, its apex/www twin] de-duplicated, in order."""
    host, apex = site_host(env), apex_host(env)
    out = [host]
    twin = apex if host.startswith("www.") else "www." + apex
    if twin not in out:
        out.append(twin)
    return out


def canonical(path: str = "/", env=None) -> str:
    p = "/" + (_clean(path) or "/").lstrip("/")
    return site_url(env) + ("" if p == "/" else p)


def og_image(env=None) -> str:
    return canonical("/og-image.png", env)


def backend_url(env=None, request_base: str = "") -> str:
    raw = _get(env, "BACKEND_PUBLIC_URL")
    if raw:
        try:
            return normalize_origin(raw)
        except ValueError:
            pass
    base = _clean(request_base).rstrip("/")
    return base or site_url(env)


def support_email(env=None) -> str:
    return _get(env, "SUPPORT_EMAIL") or f"support@{apex_host(env)}"


def contact_email(env=None) -> str:
    return _get(env, "CONTACT_EMAIL") or f"contact@{apex_host(env)}"


def store_urls(env=None) -> dict:
    """Empty string = not published yet (honest, never invented)."""
    return {
        "app_store": (_get(env, "APP_STORE_URL")
                      or _get(env, "REACT_APP_APPSTORE_URL")),
        "google_play": (_get(env, "GOOGLE_PLAY_URL")
                        or _get(env, "REACT_APP_PLAYSTORE_URL")),
    }


def cors_default_origins(env=None) -> list:
    scheme = urlparse(site_url(env)).scheme or "https"
    out = [f"{scheme}://{h}" for h in host_variants(env)]
    for origin in LEGACY_CORS_ORIGINS:
        if origin not in out:
            out.append(origin)
    return out


def deep_link_prefixes(env=None) -> list:
    return [f"https://{h}" for h in host_variants(env)]


def associated_domains(env=None) -> list:
    return [f"applinks:{h}" for h in host_variants(env)]


def indexnow_host(env=None) -> str:
    return site_host(env)


def indexnow_key_location(key: str, env=None) -> str:
    return f"{site_url(env)}/{_clean(key)}.txt"


def surfaces(env=None) -> dict:
    """Every public surface the plug-in drives (test/migration proof)."""
    site = site_url(env)
    return {
        "site_url": site,
        "host": site_host(env),
        "apex_host": apex_host(env),
        "canonical_home": canonical("/", env),
        "canonical_listing_example": canonical("/listing/example", env),
        "og_url": site + "/",
        "og_image": og_image(env),
        "schema_organization_id": f"{site}/#organization",
        "schema_website_id": f"{site}/#website",
        "sitemap": f"{site}/sitemap.xml",
        "robots": f"{site}/robots.txt",
        "llms_txt": f"{site}/llms.txt",
        "llms_full_txt": f"{site}/llms-full.txt",
        "indexnow_host": indexnow_host(env),
        "indexnow_key_location_example": indexnow_key_location("KEY", env),
        "cors_origins": cors_default_origins(env),
        "deep_link_prefixes": deep_link_prefixes(env),
        "associated_domains": associated_domains(env),
        "android_intent_hosts": host_variants(env),
        "support_email": support_email(env),
        "contact_email": contact_email(env),
        "store_urls": store_urls(env),
        "privacy_url": canonical("/privacy", env),
        "terms_url": canonical("/terms", env),
        "support_url": canonical("/contact", env),
    }


def env_errors(env=None, *, production: bool = False) -> list:
    """Fail-closed domain env check. Returns [] when launch-safe.

    In production: SITE_URL (or legacy FRONTEND_URL) must be set,
    https, and not the placeholder fallback; CORS_ORIGINS, when set,
    must include the site origin; store URLs, when set, must be
    https. Outside production only malformed values are errors.
    """
    errors = []
    raw = _get(env, "SITE_URL") or _get(env, "FRONTEND_URL")
    if raw:
        try:
            origin = normalize_origin(raw)
        except ValueError as exc:
            errors.append(f"SITE_URL/FRONTEND_URL invalid: {exc}")
            origin = ""
        if production and origin:
            if not origin.startswith("https://"):
                errors.append("SITE_URL must be https in production")
            if origin == FALLBACK_SITE_URL:
                errors.append(
                    "SITE_URL still names the placeholder fallback "
                    f"{FALLBACK_SITE_URL} — set the real domain (S0)")
    elif production:
        errors.append(
            "SITE_URL is not set in production (fail-closed: the "
            "placeholder fallback must never serve a real launch)")
    cors = _get(env, "CORS_ORIGINS")
    if cors:
        allowed = {o.strip().rstrip("/") for o in cors.split(",") if o.strip()}
        if "*" in allowed:
            # server.py turns a "*" entry into allow_origins=["*"]
            # with allow_credentials=True. In production that must
            # fail closed here too — including "*" mixed into a list
            # ("https://site,*"), which the old substring skip let
            # through unchecked. A dev-only wildcard stays usable.
            if production:
                errors.append(
                    "CORS_ORIGINS contains '*' with credentialed CORS "
                    "is forbidden in production")
        elif site_url(env) not in allowed:
            errors.append(
                f"CORS_ORIGINS does not include the site origin "
                f"{site_url(env)}")
    for name, url in store_urls(env).items():
        if url and not url.startswith("https://"):
            errors.append(f"store URL {name} must be https: {url}")
    for key in ("SUPPORT_EMAIL", "CONTACT_EMAIL"):
        val = _get(env, key)
        if val and "@" not in val:
            errors.append(f"{key} is not an email address: {val}")
    return errors
