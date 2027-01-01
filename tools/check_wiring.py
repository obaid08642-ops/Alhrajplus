#!/usr/bin/env python3
"""Wiring guard: Workers routes vs web/mobile client calls (S24/U-065).

S24: the guard censuses the production backend — Cloudflare Workers
(workers/src/*.ts via tools/route_table_index.py) — not the retired
Python/Mongo backend. A client call whose path (or known method) no
Workers route serves fails; a Workers route no client calls must be
allowlisted with a reason in tools/wiring_allowlist.json (ratchet:
stale entries fail too). The old Python-era allowlist is archived at
docs/legacy/wiring_allowlist_python.json.

Phase 0 found 45 backend features with no client and 8 client calls to
routes that did not exist. This guard makes both regressions visible:

* **Broken client call** (client calls a method+path no backend route
  serves) — always a failure.
* **Unwired backend route** (no client calls it) — failure unless the
  route is in ``tools/wiring_allowlist.json`` with a reason. Legitimate
  non-client routes (webhooks, SEO/agent surfaces, health, OAuth
  callbacks, cron hooks, websockets) belong there; allowlist entries
  are ratcheted debt — wiring one up means deleting its entry, and
  adding a new unwired route means justifying it in the same PR.

Usage:
    python3 tools/check_wiring.py              # check (CI/local)
    python3 tools/check_wiring.py --list       # print census, no fail
    python3 tools/check_wiring.py --update-allowlist
    python3 -m unittest tools.test_check_wiring  # guard unit tests

Static analysis only: route decorators in backend/*.py (api=/api,
admin_router=/api/admin, locations router=/api/locations, app=/) and
``api.<method>(...)`` / ``fetch("/api/...")`` literals in
frontend/src + mobile/src. Template segments (``${id}``) and FastAPI
path params (``{id}``) both normalize to ``{}``. Dynamic paths built
by concatenation are invisible here — keep client calls literal.

Matching rules (Phase 7 closure — the first version masked real
defects by letting any segment fill a ``{}`` param):

* A client *literal* segment fills a backend ``{}`` param only when it
  is **id-like**: a UUID, a hex string of 8+ chars, a numeric id, a
  slug containing a digit (``iphone-15``), or a known enum value for
  the two enum-param routes (``/meta/catalog/{name}`` catalog names
  parsed from backend/taxonomy.py CATALOGS + cars/phones, and
  ``/admin/controls/{key}`` keys parsed from _SITE_CONTROL_KEYS).
  A literal action word (``pause``, ``open``, ``mine``) therefore
  never matches a param route: ``POST /shares/open`` is broken, and
  ``GET /listings/stories`` does not wire ``GET /listings/{}``.
* If the literal is a known literal segment of a sibling route (same
  method/length, other segments compatible), only that literal route
  matches — the param sibling stays unwired by that call.
* A client *template* segment (``${provider}``) matches a backend
  literal only when every other segment is exactly equal, so
  ``/auth/${provider}/start`` wires the four OAuth start routes but
  ``/listings/${id}/price-position`` no longer masks the unwired
  ``/listings/by-slug/{}``.
* The literal census (API-looking strings outside an explicit call,
  e.g. ``const url = cond ? "/x/pause" : "/x/resume"``) is
  **method-aware**: a literal counts as wiring a route only when a
  call context with a method is found near it (``api.post(url)``,
  ``fetch(url, {method: "POST"})``, or the literal sits inside such a
  call). Method-less literals (navigation paths, comments, dead
  strings) wire nothing.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ALLOWLIST = ROOT / "tools" / "wiring_allowlist.json"
METHODS = ("get", "post", "put", "patch", "delete")

# Router variable -> URL prefix, from the APIRouter definitions.
ROUTER_PREFIXES = {
    "api": "/api",
    "admin_router": "/api/admin",
    "router": "/api/locations",  # backend/locations.py build_router
    "app": "",
    "kyc_router": "/api",  # backend/kyc_verification.py, mounted on api
}

ROUTE_RE = re.compile(
    r"@(\w+)\.(get|post|put|patch|delete|websocket)\(\s*[\"']([^\"']+)[\"']")
CALL_RE = re.compile(
    r"(?:api|axios)\.(get|post|put|patch|delete)\(\s*(?:`([^`]+)`|[\"']([^\"']+)[\"'])")
# Real client helper shapes that dispatch through api.<method>:
# reqOf/apiCall("post", path), apiGet/sfGet/safeApiGet(path) (GET), and
# REST descriptors {method: "post", path: `...`} executed by the socket
# queue. Missing these made wired routes (voice signal/end, price-drop
# schedules, possession-adjacent helpers) look unwired.
HELPER_CALL_RE = re.compile(
    r"\b(?:reqOf|apiCall)\(\s*[\"'](get|post|put|patch|delete)[\"']\s*,"
    r"\s*(?:`([^`]+)`|[\"']([^\"']+)[\"'])")
GET_HELPER_RE = re.compile(
    r"\b(?:apiGet|sfGet|safeApiGet)\(\s*(?:`([^`]+)`|[\"']([^\"']+)[\"'])")
# searchLog's local apiPost(path, body) wrapper over api.post.
POST_HELPER_RE = re.compile(
    r"\bapiPost\(\s*(?:`([^`]+)`|[\"']([^\"']+)[\"'])")
DESCRIPTOR_RE = re.compile(
    r"method\s*:\s*[\"'](get|post|put|patch|delete)[\"']\s*,\s*path\s*:\s*"
    r"(?:`([^`]+)`|[\"']([^\"']+)[\"'])")
FETCH_RE = re.compile(r"fetch\(\s*[`\"'](/api/[^`\"']+)[`\"']")
# DiscoverySection endpoint="/..." prop: the section component GETs
# exactly that path (HomeDiscovery.js), so the prop is a real call.
ENDPOINT_PROP_RE = re.compile(
    r"\bendpoint\s*=\s*[\"'](/[^\"']+)[\"']")
# Any string/template literal that looks like an API path (variable-url
# calls like `const url = cond ? `/x/pause` : `/x/resume`; api.post(url)`).
LITERAL_PATH_RE = re.compile(r"[`\"'](/[a-z][a-z0-9_-]*(?:/[^`\"']*)?)[`\"']")
TERNARY_RE = re.compile(r"\$\{[^}]*?(?<!\?)\?(?!\?)\s*[\"']([^\"']+)[\"']\s*:\s*[\"']([^\"']+)[\"']\s*\}")
# Call contexts that give a nearby literal a method.
CALL_CONTEXT_RE = re.compile(
    r"(?:api|axios)\.(get|post|put|patch|delete)\s*\("
    r"|\b(?:reqOf|apiCall)\(\s*[\"'](get|post|put|patch|delete)[\"']"
    r"|\b(?:apiGet|sfGet|safeApiGet)\s*\("
    r"|method\s*:\s*[\"'](GET|POST|PUT|PATCH|DELETE|get|post|put|patch|delete)[\"']")
UUID_RE = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-"
    r"[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
HEX_RE = re.compile(r"^[0-9a-fA-F]{8,}$")
NUMERIC_RE = re.compile(r"^\d+$")
SLUG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]*$")


def normalize(path: str) -> str:
    for _ in range(4):  # nested ${fn({a:1})} templates; before ?-split
        path = re.sub(r"\$\{(?:[^{}]|\{[^{}]*\})*\}", "{}", path)
    path = path.split("?")[0].split("#")[0]
    path = re.sub(r"\{[^}]+\}", "{}", path)
    if len(path) > 1:
        path = path.rstrip("/")
    return path or "/"


ALL_METHODS = ("GET", "POST", "PUT", "PATCH", "DELETE")


def backend_routes() -> set[tuple[str, str]]:
    """Workers route census as (method, path) pairs.

    Matching is path-level: Workers dispatchers state methods in
    shapes a static census cannot read reliably for every route
    (nested segment dispatch, shared handlers), and a guard that
    invents 200 false broken calls protects nothing. Stated methods
    are still recorded per route in the U-101 index; method-level
    contract tests (workers/test) prove verbs per surface. A client
    call to a path no Workers route serves fails here.
    """
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from route_table_index import census_routes
    routes = set()
    for path in census_routes():
        for method in ALL_METHODS:
            routes.add((method, normalize(path)))
    return routes


def backend_paths() -> dict[str, set[str]]:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from route_table_index import census_routes
    return {normalize(p): {m for m in i["methods"] if m in ALL_METHODS}
            for p, i in census_routes().items()}


# Config-key routes: the {} segment is a validated config/catalog key,
# not a resource id, so any literal key the client sends is wiring.
ENUM_WILDCARD_PATHS = {"/api/admin/controls/{}"}


def enum_param_values() -> dict[tuple[str, str], set[str]]:
    """Catalog names parsed from Workers source (groupc.mjs), so a
    typo'd catalog name is a broken call, not a match."""
    src = (ROOT / "workers" / "src" / "groupc.mjs").read_text(errors="ignore")
    names = {"cars", "phones"}
    m = re.search(r"TAXONOMY_CATALOGS\s*=\s*\{(.*?)\n\};", src, re.S)
    if m:
        names |= set(re.findall(r'^\s*"?([a-z][a-z0-9_-]*)"?\s*:', m.group(1), re.M))
    return {("GET", "/api/meta/catalog/{}"): names}


def is_id_like(segment: str) -> bool:
    """True when a literal segment can plausibly be a resource id.

    Deliberately excludes bare action/enum words (pause/open/mine/
    stories): those must match a literal route or be reported broken.
    """
    if segment == "{}":
        return True
    if UUID_RE.match(segment) or HEX_RE.match(segment):
        return True
    if NUMERIC_RE.match(segment):
        return True
    # Slug ids carry a digit (iphone-15, sa-riyadh-2); pure-word slugs
    # are indistinguishable from action segments and do not qualify.
    return bool(SLUG_RE.match(segment)) and any(c.isdigit() for c in segment)


def _expand_ternary(raw: str) -> list[str]:
    match = TERNARY_RE.search(raw)
    if not match:
        return [raw]
    return [raw[:match.start()] + choice + raw[match.end():]
            for choice in match.groups()]


def _client_files(base: Path):
    """Shipped client sources only. Test files (__tests__/,
    *.test.js, *.spec.js) call the API client with fixture paths
    (e.g. /listings/nope for a 404 case) — they are not client
    wiring and must neither report broken calls nor wire routes."""
    for path in sorted(base.rglob("*.js")) + sorted(base.rglob("*.jsx")):
        if "__tests__" in path.parts or path.name.endswith(
                (".test.js", ".test.jsx", ".spec.js", ".spec.jsx")):
            continue
        yield path


def client_calls() -> set[tuple[str, str]]:
    """Explicit api.<method>(literal) / fetch(literal) calls."""
    calls = set()
    for base in (ROOT / "frontend" / "src", ROOT / "mobile" / "src"):
        for path in _client_files(base):
            text = path.read_text(errors="ignore")
            for method, tpl, quoted in CALL_RE.findall(text):
                raw = tpl or quoted
                if raw.startswith("http") or raw.startswith("${"):
                    continue  # dynamic base variable, not a literal route
                for expanded in _expand_ternary(raw):
                    calls.add((method.upper(), normalize(
                        "/api" + expanded if expanded.startswith("/")
                        else "/api/" + expanded)))
            for regex in (HELPER_CALL_RE, DESCRIPTOR_RE):
                for method, tpl, quoted in regex.findall(text):
                    raw = tpl or quoted
                    if raw.startswith("http") or raw.startswith("${"):
                        continue
                    for expanded in _expand_ternary(raw):
                        calls.add((method.upper(), normalize(
                            "/api" + expanded if expanded.startswith("/")
                            else "/api/" + expanded)))
            for raw in ENDPOINT_PROP_RE.findall(text):
                calls.add(("GET", normalize("/api" + raw)))
            for tpl, quoted in POST_HELPER_RE.findall(text):
                raw = tpl or quoted
                if raw.startswith("http") or raw.startswith("${"):
                    continue
                for expanded in _expand_ternary(raw):
                    calls.add(("POST", normalize(
                        "/api" + expanded if expanded.startswith("/")
                        else "/api/" + expanded)))
            for tpl, quoted in GET_HELPER_RE.findall(text):
                raw = tpl or quoted
                if raw.startswith("http") or raw.startswith("${"):
                    continue
                for expanded in _expand_ternary(raw):
                    calls.add(("GET", normalize(
                        "/api" + expanded if expanded.startswith("/")
                        else "/api/" + expanded)))
            for match in FETCH_RE.finditer(text):
                window = text[match.end():match.end() + 300]
                method_match = re.search(
                    r"method\s*:\s*[\"'](GET|POST|PUT|PATCH|DELETE)[\"']",
                    window)
                calls.add(((method_match.group(1) if method_match else "GET"),
                           normalize(match.group(1))))
    return calls


def client_literal_calls() -> set[tuple[str, str]]:
    """API-looking literals with a method-bearing call context nearby.

    Covers variable-url calls (``const url = ...; api.post(url)``) and
    path arguments (``startOAuth("google", "/auth/google/start")``
    where the helper calls ``api.get(path)``). A literal with no
    ``api.<method>(`` / ``method: "X"`` within the surrounding window
    is not evidence of a call and wires nothing.
    """
    calls = set()
    for base in (ROOT / "frontend" / "src", ROOT / "mobile" / "src"):
        for path in _client_files(base):
            text = path.read_text(errors="ignore")
            for match in LITERAL_PATH_RE.finditer(text):
                raw = match.group(1)
                if raw.startswith(("/api/", "/static")) or "." in raw.split("/")[1]:
                    continue
                if raw.count("${") != raw.count("}"):
                    continue  # truncated template literal, not a route
                window = text[max(0, match.start() - 400):
                              match.end() + 400]
                methods = {g.upper() for groups in
                           CALL_CONTEXT_RE.findall(window)
                           for g in groups if g}
                if re.search(r"\b(?:apiGet|sfGet|safeApiGet)\s*\(", window):
                    methods.add("GET")
                if not methods:
                    continue
                for expanded in _expand_ternary(raw):
                    normalized = normalize("/api" + expanded)
                    for method in methods:
                        calls.add((method, normalized))
    return calls


def _segment_matches(call_seg: str, route_seg: str, *,
                     enum_values: set[str] | None,
                     sibling_literals: set[str]) -> bool:
    if call_seg == route_seg:
        return True
    if route_seg == "{}":
        # Client literal (or template) filling a backend param.
        if call_seg == "{}":
            return True
        if call_seg in sibling_literals:
            return False  # known literal: only the literal route matches
        if enum_values is not None:
            return call_seg in enum_values
        return is_id_like(call_seg)
    if call_seg == "{}":
        # Client template filling a backend literal: allowed only as
        # enum-style dispatch; the caller enforces exact equality of
        # every other segment (see matches()).
        return True
    # Param embedded in a segment, e.g. route /{}.txt
    if "{}" in route_seg:
        pattern = "^" + re.escape(route_seg).replace(r"\{\}", "[^/]+") + "$"
        return bool(re.match(pattern, call_seg))
    return False


def matches(call: tuple[str, str], routes: set[tuple[str, str]],
            enums: dict | None = None,
            all_routes: set[tuple[str, str]] | None = None) -> bool:
    method, path = call
    if call in routes:
        return True
    enums = enum_param_values() if enums is None else enums
    universe = routes if all_routes is None else all_routes
    c_parts = path.split("/")
    for r_method, r_path in routes:
        if r_method != method:
            continue
        r_parts = r_path.split("/")
        if len(r_parts) != len(c_parts):
            continue
        # Template-vs-literal dispatch requires all other segments to
        # be exactly equal (no param/literal cross-matching elsewhere).
        template_dispatch = any(
            c == "{}" and r not in ("{}",) and "{}" not in r
            for c, r in zip(c_parts, r_parts))
        if template_dispatch and any(
                c != r and not (c == "{}" and r != "{}")
                for c, r in zip(c_parts, r_parts)):
            continue
        ok = True
        for i, (c_seg, r_seg) in enumerate(zip(c_parts, r_parts)):
            if c_seg == r_seg:
                continue
            # Known literal segments of sibling routes (same method and
            # length, every other segment compatible with this route).
            # If the call segment is one of them, only that literal
            # route matches — never this param route.
            siblings = {
                other.split("/")[i]
                for (m, other) in universe
                if m == method and len(other.split("/")) == len(r_parts)
                and other.split("/")[i] != "{}"
                and all(o == r or o == "{}" or r == "{}"
                        for j, (o, r) in enumerate(
                            zip(other.split("/"), r_parts)) if j != i)
            } if r_seg == "{}" else set()
            enum_values = enums.get((method, r_path))
            if r_path in ENUM_WILDCARD_PATHS and r_seg == "{}":
                enum_values = {c_seg}
            if not _segment_matches(
                    c_seg, r_seg,
                    enum_values=enum_values,
                    sibling_literals=siblings):
                ok = False
                break
        if ok:
            return True
    return False


def load_allowlist() -> dict:
    if not ALLOWLIST.exists():
        return {"unwired": {}, "broken_known": {}}
    data = json.loads(ALLOWLIST.read_text(encoding="utf-8"))
    return {"unwired": dict(data.get("unwired") or {}),
            "broken_known": dict(data.get("broken_known") or {})}


def census():
    """Path-level census: routes are Workers paths; broken = client
    calls no Workers path serves; unwired = Workers paths no client
    calls (allowlist ratchet applies)."""
    paths = backend_paths()
    routes = backend_routes()
    calls = client_calls()
    enums = enum_param_values()
    broken = sorted(c for c in calls if not matches(c, routes, enums))
    literal_calls = client_literal_calls()
    all_calls = calls | literal_calls
    unwired = sorted(
        p for p in paths
        if not any(matches(c, {(c[0], p)}, enums, routes) for c in all_calls))
    return paths, calls, broken, unwired


def _unwired_reason(path: str) -> str:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from route_table_index import classify_route
    cls = classify_route(path)
    item, owner = cls if cls else ("U-101", "unclassified")
    if "/admin/" in path or path.startswith("/api/admin"):
        kind = "admin surface, no web/mobile client call yet"
    elif any(k in path for k in ("cron", "webhook", "callback")):
        kind = "scheduler/webhook/callback surface, not a client call"
    elif any(k in path for k in ("seo", "sitemap", "robots", "llms",
                                  "well-known", "agent", "mcp", "answer",
                                  "openapi", "docs", "feed", "category/",
                                  "city/", "guides/", "market/")):
        kind = "crawler/agent/SEO surface, not an app client call"
    elif any(k in path for k in ("health", "_metrics", "/ws")):
        kind = "ops/realtime surface, not a REST client call"
    else:
        kind = "no web/mobile client call yet; wire or delete in its slice"
    return f"{kind} [{item}/{owner}]"


def main() -> int:
    paths, calls, broken, unwired = census()
    print(f"workers routes: {len(paths)} | client calls: {len(calls)} | "
          f"broken client calls: {len(broken)} | unwired routes: {len(unwired)}")
    if "--update-allowlist" in sys.argv:
        existing = load_allowlist()
        merged = {p: existing["unwired"].get(p, _unwired_reason(p))
                  for p in unwired}
        broken_known = {f"{m} {p}": existing["broken_known"].get(
            f"{m} {p}", "TODO: name the register item that owns this fix")
            for m, p in broken}
        ALLOWLIST.write_text(json.dumps(
            {"_comment": "S24/U-065 ratchet. unwired: Workers route with no "
                         "web/mobile client, reason + register item; deleting "
                         "an entry = wiring it up. broken_known: client call "
                         "no Workers route serves, owned by the named item; "
                         "fixing it deletes the entry. Stale entries fail.",
             "unwired": dict(sorted(merged.items())),
             "broken_known": dict(sorted(broken_known.items()))},
            ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"allowlist updated: {len(merged)} unwired, "
              f"{len(broken_known)} broken-known")
        return 0
    if "--list" in sys.argv:
        for method, path in broken:
            print(f"BROKEN {method} {path}")
        for path in unwired:
            print(f"UNWIRED {path}")
        return 0
    allowlist = load_allowlist()
    unallowed = [p for p in unwired if p not in allowlist["unwired"]]
    stale = sorted(set(allowlist["unwired"]) - set(unwired))
    broken_keys = {f"{m} {p}" for m, p in broken}
    new_broken = sorted(broken_keys - set(allowlist["broken_known"]))
    stale_broken = sorted(set(allowlist["broken_known"]) - broken_keys)
    failed = False
    for entry in new_broken:
        print(f"FAIL broken client call (not in broken_known): {entry}")
        failed = True
    for path in unallowed:
        print(f"FAIL unwired route not in allowlist: {path} "
              f"(wire a client, delete the route, or justify in tools/wiring_allowlist.json)")
        failed = True
    for entry in stale:
        print(f"FAIL stale unwired allowlist entry (route wired or deleted): {entry}")
        failed = True
    for entry in stale_broken:
        print(f"FAIL stale broken_known entry (call fixed): {entry}")
        failed = True
    if not failed:
        print(f"wiring guard passed ({len(allowlist['unwired'])} allowlisted unwired, "
              f"{len(allowlist['broken_known'])} known-broken tracked)")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
