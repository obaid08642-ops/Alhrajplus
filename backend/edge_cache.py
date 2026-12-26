"""Phase B: CDN edge cache for public reads + Cloudflare purge.

The origin half of edge caching. Cloudflare only caches what a
Cache Rule marks eligible (JSON API responses are NOT cached by
default), so this module owns the contract the rule relies on:

* ``edge_policy()`` decides, per anonymous public GET/HEAD 200,
  whether the response may be shared-cached and with which
  ``Cache-Control`` (browser) / ``CDN-Cache-Control`` (edge) /
  ``Cache-Tag`` headers. Anything personalised -- Authorization
  header, auth cookie, ``Set-Cookie`` on the response, or a
  handler that already said private/no-store -- is never promoted.
* Country isolation: the market travels in the ``country_code``
  query parameter (both clients attach it on every request) and
  the cache key MUST include the full query string. The Cache
  Rule in docs/EDGE-CACHE-REDIS-COUNTERS-AR.md says so in as many
  words: never "ignore query string" on these routes, or an EG
  browse payload would be served to SA visitors.
* Language isolation: card facts localise by ``X-Shaary-Language``,
  which Cloudflare's default cache key does NOT include (``Vary``
  is ignored except Accept-Encoding). Clients therefore also send
  ``lang`` as a query parameter on GETs (web+mobile interceptors)
  and ``_card_lang`` prefers it, so the variant is in the key.
  A request whose language is ONLY in the header (legacy client)
  and is not the default is downgraded to private/no-cache here,
  so it can never fill the shared cache with the wrong language.
* ``CloudflarePurger`` invalidates on writes: coalesced,
  deduplicated, batched (30 URLs per call, the non-Enterprise
  limit), retried on 429/5xx honouring Retry-After, and never
  blocking or failing the write that triggered it. Tag/prefix
  purge are Enterprise features and stay behind env flags; on
  lower plans the URL purge + short edge TTLs bound staleness.

Nothing here imports server.py; the header-policy middleware and
``_cache_invalidate_country`` wire it in.
"""
from __future__ import annotations

import asyncio
import logging
import math
import os
import re
import time
from typing import Optional
from urllib.parse import parse_qsl

logger = logging.getLogger("shaary.edge")

# Public-read allowlist: (path regex, kind). Only these routes may
# be promoted to shared edge caching when the handler set a plain
# ``public, max-age=N`` (or nothing); routes whose handler already
# sets ``public, s-maxage=N`` keep their TTL via the split below.
# Detail (``/api/listings/{id}``) is deliberately absent: it carries
# seller phone and is private/no-cache by design.
_PUBLIC_ROUTES = (
    (re.compile(r"^/api/listings$"), "listings"),
    # POST90 legacy retirement: GET /api/search and the /api/stories
    # alias are gone (404) — no edge rule may promote them; clients
    # use /api/listings (+ suggest/trending) and /api/listings/stories.
    (re.compile(r"^/api/listings/(trending|recommended|stories)$"),
     "listings"),
    (re.compile(r"^/api/listings/[^/]+/(comments|questions|similar|"
                r"neighbors)$"), "detail"),
    (re.compile(r"^/api/meta/"), "categories"),
    # Legal/static pages are code-shipped reference text (handler
    # sets public, max-age=3600); without a kind they fell into
    # the dynamic listings cap and browser max-age was zeroed.
    (re.compile(r"^/api/static-pages/"), "categories"),
    # Boundary required: sibling paths such as
    # /api/locations/countriesXYZ or /api/agent/listings-admin are
    # different routes and must not inherit shared caching.
    (re.compile(r"^/api/locations/(countries|regions|cities)(/|$)"),
     "categories"),
    (re.compile(r"^/api/agent/(search|listings)(/|$)"), "search"),
    (re.compile(r"^/api/discovery/"), "search"),
    (re.compile(r"^/api/ads$"), "listings"),
    (re.compile(r"^/api/sellers/[^/]+$"), "detail"),
    (re.compile(r"^/(sitemap\.xml|sitemaps/)"), "sitemap"),
    (re.compile(r"^/(listing|category|city|model|jobs|answer|"
                r"market|guides|compare)(/|$)"), "seo_page"),
    (re.compile(r"^/(robots\.txt|llms\.txt|llms-full\.txt)$"),
     "seo_page"),
)

# kind -> (edge TTL cap, stale-while-revalidate, stale-if-error)
_KIND_TTLS = {
    "listings": (60, 300, 3600),
    "search": (30, 120, 1800),
    "detail": (120, 300, 3600),
    "categories": (3600, 86400, 86400),
    "seo_page": (300, 3600, 86400),
    "sitemap": (3600, 86400, 86400),
}

_AUTH_COOKIES = {"access_token", "refresh_token"}
_LANGS = {"ar", "en", "ur", "hi", "bn", "fr"}
_CC_RE = re.compile(r"^[A-Za-z]{2}$")


def public_route_kind(path: str) -> Optional[str]:
    if not isinstance(path, str):
        return None
    for pattern, kind in _PUBLIC_ROUTES:
        if pattern.match(path):
            return kind
    return None


def _query_params(query_string: str) -> dict:
    if not isinstance(query_string, str):
        return {}
    try:
        return dict(parse_qsl(query_string,
                              keep_blank_values=True))
    except Exception:
        return {}


def country_of(path: str, query_string: str) -> str:
    """Market identity of a public read, for tags/purge scoping.

    Explicit ``country_code`` query wins; SEO landings encode the
    market in the path (``/category/eg/...`` style segments are
    handled by the generic tag); absent means the SA default
    market the handlers themselves fall back to."""
    cc = str(_query_params(query_string).get("country_code")
             or "").strip().upper()
    if _CC_RE.match(cc):
        return cc
    return "SA"


def cache_tags(path: str, query_string: str, kind: str) -> list:
    """Cache-Tag values (Enterprise tag purge; harmless elsewhere).

    Tags are country-scoped first: invalidating EG must never evict
    SA. Listing-scoped tags let a comment/question write evict only
    that listing's public sub-reads."""
    cc = country_of(path, query_string)
    tags = [f"cc:{cc}", f"kind:{kind}:{cc}"]
    m = re.match(r"^/api/listings/([^/]+)/", path or "")
    if m and m.group(1) not in ("trending", "recommended",
                                "stories", "recent", "me"):
        tags.append(f"listing:{m.group(1)}")
    m = re.match(r"^/listing/([^/]+)", path or "")
    if m:
        tags.append(f"seo-listing:{m.group(1)[:120]}")
    if kind == "sitemap":
        tags.append("sitemap")
    # Cache-Tag values: no spaces/commas (comma is the separator).
    return [re.sub(r"[^A-Za-z0-9:_.\-]", "-", t) for t in tags]


def _directives(cache_control: str) -> dict:
    out = {}
    if not isinstance(cache_control, str):
        return out
    for part in cache_control.split(","):
        part = part.strip()
        if "=" in part:
            k, v = part.split("=", 1)
            out[k.strip().lower()] = v.strip()
        elif part:
            out[part.lower()] = None
    return out


def edge_policy(*, method: str, path: str, query_string: str,
                status: int, request_headers: dict,
                response_headers: dict) -> Optional[dict]:
    """Headers to set on a public read, or None to leave as-is.

    ``request_headers``/``response_headers`` are lower-cased-name
    dicts. Returns a dict that may include Cache-Control,
    CDN-Cache-Control, Cache-Tag and Vary additions; the caller
    replaces those header names wholesale.

    Downgrade rule: a response the handler marked shared-cacheable
    (``public`` + s-maxage/max-age) but that was produced for an
    authenticated or header-language-only request is forced back
    to ``private, no-cache`` -- it must not fill a shared cache.
    """
    if method not in ("GET", "HEAD") or status != 200:
        return None
    if not isinstance(request_headers, dict):
        request_headers = {}
    if not isinstance(response_headers, dict):
        response_headers = {}
    kind = public_route_kind(path)
    current = response_headers.get("cache-control", "")
    directives = _directives(current)
    handler_public = ("public" in directives
                      and "no-store" not in directives
                      and "private" not in directives)
    handler_shared = (handler_public
                      and ("s-maxage" in directives
                           or "max-age" in directives))
    if kind is None and not handler_public:
        return None
    if "private" in directives or "no-store" in directives:
        return None  # handler said no; never promote

    # --- personalisation guards -----------------------------------
    cookie_names = {
        part.split("=", 1)[0].strip()
        for part in str(request_headers.get("cookie") or "").split(";")
        if "=" in part}
    authenticated = ("authorization" in request_headers
                     or bool(cookie_names & _AUTH_COOKIES))
    params = _query_params(query_string)
    header_lang = str(request_headers.get("x-shaary-language")
                      or request_headers.get("x-haraj-language")
                      or "").strip().lower()
    query_lang = str(params.get("lang") or "").strip().lower()
    # Language variant not in the cache key and not the default:
    # filling the shared cache would serve this language to
    # everyone else on the same URL.
    lang_unsafe = (query_lang not in _LANGS
                   and header_lang in _LANGS
                   and header_lang != "ar")
    if authenticated or lang_unsafe \
            or "set-cookie" in response_headers:
        # Even a bare "public" (heuristic caching) must not survive
        # on an authenticated / wrong-language / Set-Cookie reply.
        if handler_public or kind is not None:
            return {"Cache-Control": "private, no-cache",
                    "CDN-Cache-Control": None,
                    "Cache-Tag": None}
        return None

    if kind is None and not handler_shared:
        return None  # bare public, anonymous: leave as handler set
    if kind is None:
        kind = "listings"
    cap, swr, sie = _KIND_TTLS[kind]
    # Edge TTL: handler's s-maxage wins, else its max-age, else the
    # kind cap; never above the cap for dynamic kinds so a stray
    # long max-age cannot pin a feed (categories/sitemap caps are
    # already long). Immutable static assets are not API reads and
    # keep their header untouched.
    if "immutable" in directives:
        return None
    try:
        edge = int(directives.get("s-maxage")
                   or directives.get("max-age") or cap)
    except (TypeError, ValueError):
        edge = cap
    # The kind cap binds every kind, categories included: a stray
    # handler max-age must not pin reference data (or the browser
    # copy below) for years past a purge.
    edge = max(0, min(edge, cap))
    try:
        swr = int(directives.get("stale-while-revalidate") or swr)
    except (TypeError, ValueError):
        pass
    # Negative is invalid; unbounded SWR would serve stale long
    # past the edge TTL and defeat purge-bounded staleness.
    swr = max(0, min(swr, _KIND_TTLS[kind][1]))
    try:
        browser = int(directives.get("max-age") or 0) \
            if "s-maxage" not in directives else 0
    except (TypeError, ValueError):
        browser = 0
    # Browser revalidates dynamic reads (max-age=0) so a purge is
    # visible on next navigation; reference data may sit in the
    # browser for its handler TTL.
    if kind not in ("categories", "sitemap"):
        browser = 0
    browser = max(0, min(browser, cap))
    return {
        # s-maxage mirrors the edge TTL for shared caches that do not
        # read CDN-Cache-Control, so public polling hits the edge, not
        # the origin; browser max-age stays as computed above.
        "Cache-Control": (f"public, max-age={browser}, "
                          f"s-maxage={edge}, "
                          f"stale-while-revalidate={swr}, "
                          f"stale-if-error={sie}"),
        "CDN-Cache-Control": (f"public, max-age={edge}, "
                              f"stale-while-revalidate={swr}, "
                              f"stale-if-error={sie}"),
        "Cache-Tag": ",".join(
            cache_tags(path, query_string, kind)),
    }


# ------------------------------------------------------------ purge
def _env_float(name: str, default: float) -> float:
    try:
        value = float(os.environ.get(name) or default)
    except (TypeError, ValueError):
        return default
    return value if math.isfinite(value) else default


class CloudflarePurger:
    """Coalescing, best-effort Cloudflare cache invalidation.

    Writes call ``schedule_*`` (sync, non-blocking); a background
    task drains after ``coalesce_s`` so a burst of listing writes
    in one country becomes one purge call, not one per write.
    Unconfigured (no zone/token) = silent no-op with stats, which
    is the launch state until the owner wires the zone; edge TTLs
    bound staleness meanwhile. The API token is only ever sent in
    the Authorization header and never logged.
    """

    def __init__(self, *, zone_id: str = "", api_token: str = "",
                 site_url: str = "", coalesce_s: float = 2.0,
                 max_queue: int = 5000, transport=None,
                 purge_tags_enabled: bool = False,
                 purge_prefixes_enabled: bool = False):
        self.zone_id = zone_id.strip() \
            if isinstance(zone_id, str) else ""
        self._token = api_token.strip() \
            if isinstance(api_token, str) else ""
        self.site_url = site_url.rstrip("/") \
            if isinstance(site_url, str) else ""
        try:
            if isinstance(coalesce_s, bool):
                raise TypeError("bool is not a duration")
            coalesce_s = float(coalesce_s)
        except (TypeError, ValueError, OverflowError):
            coalesce_s = 2.0
        if not math.isfinite(coalesce_s):
            coalesce_s = 2.0
        self.coalesce_s = min(60.0, max(0.0, coalesce_s))
        try:
            if isinstance(max_queue, bool) or (
                    isinstance(max_queue, float)
                    and not max_queue.is_integer()):
                raise TypeError("bool/fractional is not a cap")
            max_queue = int(max_queue)
        except (TypeError, ValueError, OverflowError):
            max_queue = 5000
        self.max_queue = max(100, max_queue)
        self._transport = transport  # async (url, json, headers)
        # -> (status, headers dict, body dict); tests inject this.
        self.purge_tags_enabled = purge_tags_enabled
        self.purge_prefixes_enabled = purge_prefixes_enabled
        self._urls: dict = {}
        self._tags: dict = {}
        self._prefixes: dict = {}
        self._task: Optional[asyncio.Task] = None
        self._lock = None
        self.stats = {"scheduled_urls": 0, "scheduled_tags": 0,
                      "purged_urls": 0, "purged_tags": 0,
                      "calls": 0, "errors": 0, "dropped": 0,
                      "unconfigured": 0}

    @classmethod
    def from_env(cls) -> "CloudflarePurger":
        return cls(
            zone_id=os.environ.get("CF_ZONE_ID")
            or os.environ.get("CLOUDFLARE_ZONE_ID", ""),
            api_token=os.environ.get("CF_API_TOKEN")
            or os.environ.get("CLOUDFLARE_API_TOKEN", ""),
            site_url=os.environ.get("PUBLIC_SITE_URL")
            or os.environ.get("SITE_URL", ""),
            # __init__ guards non-finite; a non-numeric env value
            # must not crash get_purger() on the write path.
            coalesce_s=_env_float("CF_PURGE_COALESCE_S", 2.0),
            purge_tags_enabled=os.environ.get(
                "CF_PURGE_TAGS") == "1",
            purge_prefixes_enabled=os.environ.get(
                "CF_PURGE_PREFIXES") == "1",
        )

    @property
    def configured(self) -> bool:
        return bool(self.zone_id and self._token)

    # -- scheduling (sync; safe from sync invalidation sites) -----
    def _enqueue(self, bucket: dict, values, stat: str) -> None:
        # A bare string is ONE url/tag/prefix, never its letters;
        # any other non-collection schedules nothing.
        if isinstance(values, str):
            values = (values,)
        elif not isinstance(values, (list, tuple, set, frozenset)):
            values = ()
        for v in values:
            v = str(v or "").strip()
            if not v:
                continue
            if v not in bucket and len(bucket) >= self.max_queue:
                self.stats["dropped"] += 1
                continue
            bucket[v] = time.monotonic()
            self.stats[stat] += 1
        self._ensure_task()

    def schedule_urls(self, urls) -> None:
        self._enqueue(self._urls, urls, "scheduled_urls")

    def schedule_tags(self, tags) -> None:
        self._enqueue(self._tags, tags, "scheduled_tags")

    def schedule_prefixes(self, prefixes) -> None:
        self._enqueue(self._prefixes, prefixes, "scheduled_tags")

    def schedule_country(self, country_code: Optional[str]) -> None:
        """Invalidate one market's public feeds (or all markets).

        Tag purge (Enterprise) evicts every query variant; the URL
        list covers the canonical feed URLs on lower plans. Other
        query variants expire by their short edge TTL -- stated in
        the doc, not hidden."""
        cc_in = country_code.strip().upper() \
            if isinstance(country_code, str) else ""
        codes = [cc_in] if _CC_RE.match(cc_in) else []
        if not codes:
            # All-market invalidation: tag per known market is the
            # caller's job (it knows the list); here purge the
            # sitemap + bare feeds.
            self.schedule_tags(["sitemap"])
            if self.site_url:
                self.schedule_urls([
                    f"{self.site_url}/sitemap.xml",
                    f"{self.site_url}/api/listings",
                ])
            return
        cc = codes[0]
        self.schedule_tags([f"cc:{cc}", f"kind:listings:{cc}",
                            f"kind:search:{cc}", "sitemap"])
        if self.site_url:
            feeds = ("/api/listings",
                     "/api/listings/trending",
                     "/api/listings/recommended",
                     "/api/listings/stories", "/api/ads")
            urls = [f"{self.site_url}{f}?country_code={cc}"
                    for f in feeds]
            urls.append(f"{self.site_url}/sitemap.xml")
            if cc == "SA":  # default market also lives bare
                urls += [f"{self.site_url}{f}" for f in feeds]
            self.schedule_urls(urls)

    def _ensure_task(self) -> None:
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return  # drained on next schedule inside a loop
        if self._task is None or self._task.done():
            self._task = loop.create_task(self._drain_loop())

    async def _drain_loop(self) -> None:
        try:
            while self._urls or self._tags or self._prefixes:
                if self.coalesce_s:
                    await asyncio.sleep(self.coalesce_s)
                await self.flush()
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.warning("[edge] purge drain failed",
                           exc_info=True)

    async def flush(self) -> dict:
        """Send everything queued now. Never raises."""
        urls = list(self._urls)
        tags = list(self._tags)
        prefixes = list(self._prefixes)
        self._urls, self._tags, self._prefixes = {}, {}, {}
        if not (urls or tags or prefixes):
            return {"urls": 0, "tags": 0, "calls": 0}
        if not self.configured:
            self.stats["unconfigured"] += 1
            return {"urls": 0, "tags": 0, "calls": 0,
                    "unconfigured": True}
        calls = 0
        # URL purge: 30 per call on non-Enterprise plans.
        for i in range(0, len(urls), 30):
            chunk = urls[i:i + 30]
            if await self._purge({"files": chunk}):
                self.stats["purged_urls"] += len(chunk)
            calls += 1
        if tags and self.purge_tags_enabled:
            for i in range(0, len(tags), 30):
                chunk = tags[i:i + 30]
                if await self._purge({"tags": chunk}):
                    self.stats["purged_tags"] += len(chunk)
                calls += 1
        if prefixes and self.purge_prefixes_enabled:
            for i in range(0, len(prefixes), 30):
                if await self._purge(
                        {"prefixes": prefixes[i:i + 30]}):
                    self.stats["purged_tags"] += len(
                        prefixes[i:i + 30])
                calls += 1
        return {"urls": len(urls), "tags": len(tags),
                "calls": calls}

    async def _purge(self, payload: dict) -> bool:
        url = (f"https://api.cloudflare.com/client/v4/zones/"
               f"{self.zone_id}/purge_cache")
        headers = {"Authorization": f"Bearer {self._token}",
                   "Content-Type": "application/json"}
        delay = 1.0
        for attempt in range(3):
            self.stats["calls"] += 1
            try:
                if self._transport is not None:
                    status, resp_headers, _body = \
                        await self._transport(url, payload, headers)
                else:
                    import httpx
                    async with httpx.AsyncClient(timeout=10.0) as c:
                        r = await c.post(url, json=payload,
                                         headers=headers)
                    status, resp_headers = r.status_code, r.headers
            except Exception:
                status, resp_headers = 0, {}
            if status == 200:
                return True
            self.stats["errors"] += 1
            if status not in (0, 429) and status < 500:
                logger.warning(
                    "[edge] CF purge rejected status=%s keys=%s",
                    status, sorted(payload))
                return False
            if attempt < 2:
                retry_after = 0.0
                try:
                    retry_after = float(
                        resp_headers.get("retry-after") or 0) \
                        if isinstance(resp_headers, dict) else 0.0
                except (TypeError, ValueError, OverflowError):
                    pass
                if not math.isfinite(retry_after):
                    retry_after = 0.0
                await asyncio.sleep(
                    min(30.0, max(delay, retry_after)))
                delay *= 2
        return False

    async def stop(self) -> None:
        if self._task and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except (asyncio.CancelledError, Exception):
                pass
        await self.flush()


_purger: Optional[CloudflarePurger] = None


def get_purger() -> CloudflarePurger:
    global _purger
    if _purger is None:
        _purger = CloudflarePurger.from_env()
    return _purger
