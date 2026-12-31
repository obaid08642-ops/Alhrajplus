#!/usr/bin/env python3
"""U-101: generated route->item/owner and table->item/owner/retention index.

Workers/D1 is the single source of truth (S24). This tool censuses, from
source only:

* every route path literal / route regex / segment-dispatch action in
  ``workers/src/*.ts`` (the production backend), and
* every table created by ``workers/migrations/*.sql`` (net of DROP TABLE),

then classifies each one to a register item (U-xxx), an owning module and,
for tables, a retention class. Anything unclassified FAILS the check, so a
new route or table cannot land without an owner/item decision in the same
change. The generated index is committed at
``docs/backend-truth/route-table-index.json`` (+ a human .md summary);
``--check`` regenerates in memory and fails on drift or orphans.

Usage:
    python3 tools/route_table_index.py            # check (default)
    python3 tools/route_table_index.py --write    # regenerate committed index
    python3 tools/route_table_index.py --list     # print census counts
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
INDEX_JSON = ROOT / "docs" / "backend-truth" / "route-table-index.json"
INDEX_MD = ROOT / "docs" / "backend-truth" / "route-table-index.md"

# ---------------------------------------------------------------- routes
# Prefix -> (register item, domain owner). Longest prefix wins. A route
# whose path matches no prefix is an ORPHAN and fails the check: adding a
# new top-level surface requires a deliberate entry here (item + owner).
ROUTE_OWNERS: list[tuple[str, str, str]] = [
    ("/api/admin", "U-014", "admin"),
    ("/api/auth", "U-022", "auth"),
    ("/api/coins", "U-012", "earned-coins"),
    ("/api/referral", "U-012", "earned-coins"),
    ("/api/economy", "U-012", "earned-coins"),
    ("/api/wallet", "U-012", "no-payments-gate"),
    ("/api/payments", "U-012", "no-payments-gate"),
    ("/api/showcase", "U-012", "no-payments-gate"),
    ("/api/affiliate", "U-012", "no-payments-gate"),
    ("/api/listings", "U-037", "listings"),
    ("/api/listing-", "U-037", "listings"),
    ("/api/drafts", "U-037", "listings"),
    ("/api/search", "U-032", "search"),
    ("/api/discovery", "U-032", "search"),
    ("/api/home", "U-032", "search"),
    ("/api/feed", "U-035", "discovery-feed"),
    ("/api/reels", "U-044", "reels-map"),
    ("/api/map", "U-044", "reels-map"),
    ("/api/chat", "U-024", "chat"),
    ("/api/conversations", "U-024", "chat"),
    ("/api/messages", "U-024", "chat"),
    ("/api/inbox", "U-024", "chat"),
    ("/api/calls", "U-027", "calls"),
    ("/api/call", "U-027", "calls"),
    ("/api/notifications", "U-029", "notifications"),
    ("/api/push", "U-029", "notifications"),
    ("/api/support", "U-029", "support"),
    ("/api/auctions", "U-007", "auctions"),
    ("/api/offers", "U-039", "offers"),
    ("/api/seller-offers", "U-039", "offers"),
    ("/api/buy-requests", "U-039", "offers"),
    ("/api/barter", "U-039", "offers"),
    ("/api/bundle", "U-039", "offers"),
    ("/api/reservations", "U-039", "offers"),
    ("/api/rental", "U-039", "offers"),
    ("/api/viewings", "U-039", "offers"),
    ("/api/sellers", "U-005", "seller-profile"),
    ("/api/seller", "U-046", "seller-dashboard"),
    ("/api/stores", "U-005", "seller-profile"),
    ("/api/favorites", "U-035", "favorites-compare"),
    ("/api/compare", "U-035", "favorites-compare"),
    ("/api/follow", "U-035", "follow"),
    ("/api/collections", "U-035", "collections"),
    ("/api/users", "U-022", "account"),
    ("/api/account", "U-022", "account"),
    ("/api/profile", "U-022", "account"),
    ("/api/trust", "U-019", "trust"),
    ("/api/kyc", "U-019", "trust"),
    ("/api/verify", "U-019", "trust"),
    ("/api/reports", "U-016", "moderation"),
    ("/api/blocks", "U-016", "moderation"),
    ("/api/ai/buying-agent", "U-084", "buying-agent"),
    ("/api/ai", "U-035", "ai-assist"),
    ("/api/media", "U-037", "media"),
    ("/api/upload", "U-037", "media"),
    ("/api/meta", "U-009", "taxonomy-meta"),
    ("/api/locations", "U-009", "locations"),
    ("/api/cars", "U-042", "cars"),
    ("/api/jobs", "U-043", "jobs"),
    ("/api/services", "U-043", "services"),
    ("/api/stories", "U-035", "stories"),
    ("/api/analytics", "U-092", "analytics"),
    ("/api/seo", "U-075", "seo"),
    ("/api/robots.txt", "U-075", "seo"),
    ("/api/agent", "U-103", "agent-api"),
    ("/api/mcp", "U-103", "agent-api"),
    ("/api/cron", "U-102", "cron-jobs"),
    ("/api/health", "U-064", "ops"),
    ("/api/_metrics", "U-064", "ops"),
    ("/api/site", "U-060", "site-config"),
    ("/api/shares", "U-035", "sharing"),
    ("/api/price", "U-032", "search"),
    ("/api/deals", "U-035", "deals"),
    ("/api/keywords", "U-032", "search"),
    ("/api/demand", "U-046", "seller-dashboard"),
    ("/api/leads", "U-046", "seller-dashboard"),
    ("/api/team", "U-046", "seller-dashboard"),
    ("/.well-known", "U-070", "app-links"),
    ("/sitemap", "U-075", "seo"),
    ("/robots", "U-075", "seo"),
    ("/llms", "U-103", "agent-api"),
    ("/openapi", "U-103", "agent-api"),
    ("/docs", "U-103", "agent-api"),
    ("/answer", "U-075", "seo"),
    ("/listing", "U-075", "seo"),
    ("/auth.md", "U-103", "agent-api"),
    ("/health", "U-064", "ops"),
    ("/api/cloudinary", "U-037", "media"),
    ("/api/contact", "U-029", "support"),
    ("/api/deal", "U-039", "offers"),
    ("/api/employers", "U-043", "jobs"),
    ("/api/entities", "U-075", "seo"),
    ("/api/following", "U-035", "follow"),
    ("/api/geo", "U-009", "locations"),
    ("/api/hidden-listings", "U-035", "engagement"),
    ("/api/inspections", "U-039", "offers"),
    ("/api/job-applications", "U-043", "jobs"),
    ("/api/market", "U-046", "market-insights"),
    ("/api/notification-mutes", "U-029", "notifications"),
    ("/api/real-estate", "U-042", "real-estate"),
    ("/api/sold-prices", "U-046", "market-insights"),
    ("/api/static-pages", "U-060", "site-config"),
    ("/api/telegram", "U-022", "auth"),
    ("/api/tools", "U-042", "tools-calculators"),
    ("/api/valuation", "U-042", "cars"),
    ("/api/voice", "U-027", "calls"),
    ("/api/waitlist", "U-079", "waitlist"),
    ("/api/seller-entities", "U-082", "free-entities"),
    ("/api/free-section", "U-083", "free-section"),
    ("/api/listings/{}/giveaway", "U-083", "free-section"),
    ("/api/listings/{}/meetup-checklist", "U-083", "meetup-checklist"),
    ("/api/giveaway", "U-083", "free-section"),
    ("/api/viewings/meeting-points", "U-083", "meetup-checklist"),
    ("/api/watches", "U-032", "search"),
    ("/api/ws", "U-024", "realtime"),
    ("/category", "U-075", "seo"),
    ("/city", "U-075", "seo"),
    ("/guides", "U-075", "seo"),
    ("/jobs", "U-075", "seo"),
    ("/listings", "U-075", "seo"),
    ("/market", "U-075", "seo"),
    ("/llms.txt", "U-103", "agent-api"),
    ("/openapi.json", "U-103", "agent-api"),
    ("/robots.txt", "U-075", "seo"),
]

ROOT_PATHS = {"/", "/api/", "/api"}

LITERAL_RE = re.compile(r"""['"`](/(?:api|health|auth\.md|\.well-known|sitemap|robots|llms|openapi|docs|answer|listing)[^'"`\s]*)['"`]""")
REGEX_ROUTE_RE = re.compile(r"\^((?:\\/[A-Za-z0-9._~-]+)+)((?:\\/(?:\([^)]*\)|[^/$]+))*)\$")
TEMPLATE_REGEXP_RE = re.compile(r"new RegExp\(`\^(/api/(?:[^`$]|\$\{[^}]*\})+)\$`\)")
METHOD_NEAR_RE = re.compile(
    r"method\s*(?:===|!==)\s*'(GET|POST|PUT|PATCH|DELETE|HEAD)'"
    r"|methodNotAllowed\(\[([^\]]+)\]\)"
    r"|\['(GET|POST|PUT|PATCH|DELETE|HEAD)'(?:\s*,\s*'(GET|POST|PUT|PATCH|DELETE|HEAD)')*\]\.includes\(method\)"
)


def strip_comments(src: str) -> str:
    """Remove // and /* */ comments, respecting string/template literals."""
    out, i, n = [], 0, len(src)
    while i < n:
        c = src[i]
        if c in "'\"`":
            j = i + 1
            while j < n:
                if src[j] == "\\":
                    j += 2
                    continue
                if src[j] == c:
                    break
                j += 1
            out.append(src[i:j + 1])
            i = j + 1
        elif src.startswith("//", i):
            j = src.find("\n", i)
            i = n if j < 0 else j
        elif src.startswith("/*", i):
            j = src.find("*/", i)
            i = n if j < 0 else j + 2
        else:
            out.append(c)
            i += 1
    return "".join(out)


def expand_regex_path(raw: str) -> list[str]:
    """Convert a route regex body like /api/x/([^/]+)/(a|b) to paths."""
    path = raw.replace("\\/", "/").replace("\\.", ".")
    opt = re.search(r"\((/[a-z0-9/_-]+)\)\?", path)
    if opt:
        return (expand_regex_path(path[:opt.start()] + opt.group(1) + path[opt.end():])
                + expand_regex_path(path[:opt.start()] + path[opt.end():]))
    opt2 = re.search(r"\(/\(([a-z0-9_-]+(?:\|[a-z0-9_-]+)+)\)\)\?", path)
    if opt2:
        out = expand_regex_path(path[:opt2.start()] + path[opt2.end():])
        for alt in opt2.group(1).split("|"):
            out += expand_regex_path(path[:opt2.start()] + "/" + alt + path[opt2.end():])
        return out
    # Alternation groups (a|b|c) of literals expand; other groups -> {}
    m = re.search(r"\(\?:([a-z0-9/_-]+(?:\|[a-z0-9/_-]+)+)\)", path) or re.search(r"\(([a-z0-9/_-]+(?:\|[a-z0-9/_-]+)+)\)", path)
    if m:
        results = []
        for alt in m.group(1).split("|"):
            results += expand_regex_path(path[:m.start()] + alt + path[m.end():])
        return results
    path = re.sub(r"\([^)]*\)\??", "{}", path)
    path = re.sub(r"\[[^\]]*\][+*]?", "{}", path)
    path = path.replace("(?:", "(")
    if any(ch in path for ch in "()[]+*?^$|\\"):
        return []  # not a plain route shape; counted separately by caller
    return [path]


def census_routes(root: Path = ROOT) -> dict[str, dict]:
    """path -> {methods:set, sources:set(file)} from workers/src/*.ts."""
    routes: dict[str, dict] = {}

    def add(path: str, source: str, methods: set[str]) -> None:
        path = path.split("?")[0].split("#")[0]
        if len(path) > 1 and path.endswith("/"):
            return  # dispatch prefix, not a route
        if "${" in path:
            path = re.sub(r"\$\{[^}]*\}", "{}", path)
        if not re.fullmatch(r"/[A-Za-z0-9._~{}/-]*", path):
            return
        if re.search(r"[A-Za-z0-9_-]\{\}|\{\}[A-Za-z0-9_-]", path):
            return  # template artifact like /api/listing-${kind}s, not a route
        entry = routes.setdefault(path, {"methods": set(), "sources": set()})
        entry["methods"] |= methods
        entry["sources"].add(source)

    def methods_near(src: str, pos: int) -> set[str]:
        window = src[pos:pos + 500]
        m = METHOD_NEAR_RE.search(window)
        if not m:
            return set()
        # Group 2 is the raw methodNotAllowed([...]) list text; only
        # its parsed members count (the raw "'GET'" string used to
        # leak into the index as a bogus method).
        found = {g for g in (m.group(1), m.group(3), m.group(4)) if g}
        if m.group(2):
            found |= set(re.findall(r"'([A-Z]+)'", m.group(2)))
        return found

    # social-auth.mjs is the one .mjs module that owns dispatch itself
    # (GET|POST /api/auth/{google,apple,snapchat,x}/{start,callback},
    # called from phase1-routes.ts); every other .mjs is a core whose
    # routes are declared in the .ts wrapper that dispatches it.
    # Omitting it made the census report the snapchat/x callback POSTs
    # as broken client calls although they are served.
    census_files = sorted((root / "workers" / "src").glob("*.ts"))
    census_files.append(root / "workers" / "src" / "social-auth.mjs")
    for f in census_files:
        src = strip_comments(f.read_text(encoding="utf-8", errors="replace"))
        for m in LITERAL_RE.finditer(src):
            # Only dispatch/contract contexts declare a route. A path
            # literal used as a prefix gate (startsWith), an actor
            # scope label (requireActor(..., '/api/chat')), a sample
            # payload (renew_via/path:) or an owned-prefix list is not
            # itself a served route.
            before = src[max(0, m.start() - 160):m.start()]
            if not re.search(
                    r"(===|!==|\bcase\s|\broute\(|\.has\(|\bSet\(\[|"
                    r"OWNED_EXACT|DISCOVERY_PATHS|\.includes\(|"
                    r"pathname\s*=|path\s*===|\[\s*$|,\s*$)",
                    before):
                continue
            if re.search(r"(startsWith\(|requireActor\(|actorFor\(|"
                         r"renew_via:|MODERATOR_PREFIXES|OWNED_PREFIXES)",
                         before):
                continue
            add(m.group(1), f.name, methods_near(src, m.end()))
        for m in REGEX_ROUTE_RE.finditer(src):
            for path in expand_regex_path(m.group(1) + m.group(2)):
                add(path, f.name, methods_near(src, m.end()))
        for m in re.finditer(r"/\^((?:\\.|\[\^/\]|[^/\\]){3,300}?)\$/", src):
            body = re.sub(r"\s+", "", m.group(1))
            if "\\/api\\/" in body:
                for path in expand_regex_path(body):
                    add(path, f.name, set())
        for m in TEMPLATE_REGEXP_RE.finditer(src):
            add(re.sub(r"\$\{[^}]*\}", "{}", m.group(1)), f.name, set())
        for m in re.finditer(r"'(?:GET|POST|PUT|PATCH|DELETE) (/api/[^']+)'", src):
            add(re.sub(r"\{[^}]+\}", "{}", m.group(1)), f.name, set())
        # Prefix-loop dispatch: for (const [prefix, table] of [['/api/x',..]])
        prefixes = re.findall(r"\['(/api/[a-z0-9/-]+)',", src)
        if prefixes:
            suffixes = set(re.findall(r"`\$\{prefix\}(/[a-z0-9/-]+)`", src))
            suffixes |= {"/{}/" + a for a in re.findall(
                r"RegExp\(`\^\$\{prefix\}/\(\[\^/\]\+\)/([a-z0-9-]+)\$`\)", src)}
            if re.search(r"RegExp\(`\^\$\{prefix\}/\(\[\^/\]\+\)\$`\)", src):
                suffixes.add("/{}")
            for prefix in prefixes:
                for suffix in suffixes:
                    add(prefix + suffix, f.name, set())
        if f.name == "phase5-admin.ts":
            for m in re.finditer(r"p\.match\(/\^([a-z0-9(][^$]*)\$/\)", src):
                for path in expand_regex_path("/api/admin/" + m.group(1).replace("\\/", "/")):
                    add(path, f.name, set())
            for m in re.finditer(r"\[((?:'[a-z0-9][a-z0-9/_-]*',?\s*)+)\]\.includes\(p\)", src):
                for lit in re.findall(r"'([a-z0-9][a-z0-9/_-]*)'", m.group(1)):
                    add("/api/admin/" + lit, f.name, set())
            for m in re.finditer(r"'([a-z][a-z0-9-]*(?:/[a-z][a-z0-9-]*)?)': \{ key:", src):
                add("/api/admin/" + m.group(1), f.name, set())
        if f.name == "chat-routes.ts":
            for fn, prefix in (("handleMessageAction", "/api/chat/messages/{}"),
                               ("handleVoice", "/api/voice/calls/{}")):
                start = src.find("function " + fn)
                if start < 0:
                    continue
                nxt = src.find("\nasync function ", start + 10)
                body = src[start:nxt if nxt > 0 else len(src)]
                for action in set(re.findall(r"action === '([a-z0-9-]+)'", body)):
                    add(prefix + "/" + action, f.name, set())
        # Admin segment dispatch: p === 'overview' under /api/admin/
        if f.name == "phase5-admin.ts":
            for m in re.finditer(r"\bp === '([a-z0-9][a-z0-9/_-]*)'", src):
                if "/" in m.group(1) or m.group(1) not in ("string", "number", "object"):
                    add("/api/admin/" + m.group(1), f.name, methods_near(src, m.end()))
        # Segment dispatch (chat/trade/notifications/admin): nested
        # if (seg[1] === 'x') { if (seg[3] === 'y') ... } conditions.
        # Track brace-depth context so inner actions combine with the
        # enclosing resource segment. Admin parts[] is relative to
        # /api/admin/; elsewhere seg[0]/parts[0] is 'api'.
        admin = f.name == "phase5-admin.ts"
        base = ["api", "admin"] if admin else ["api"]
        offset = 0 if admin else 1  # seg index -> path segment index-? 
        stack: list[tuple[int, dict[int, str], int | None]] = []
        depth = 0
        i = 0
        token_re = re.compile(
            r"if\s*\(([^)]*(?:\([^)]*\)[^)]*)*)\)\s*(\{)?|const\s+\w+\s*=\s*([^;]*(?:seg|parts|rest)\[\d+\][^;]*);|[{}]")
        for m in token_re.finditer(src):
            tok = m.group(0)
            if tok == "{":
                depth += 1
                continue
            if tok == "}":
                depth -= 1
                stack = [e for e in stack if e[0] < depth]
                continue
            cond = m.group(1) or m.group(3) or ""
            cons: dict[int, str] = {}
            for idx, lit in re.findall(
                    r"(?:seg|parts)\[(\d+)\] === '([a-z0-9][a-z0-9-]*)'", cond):
                cons[int(idx)] = lit
            # rest = parts.slice(2) dispatch (chat/auctions/voice)
            for idx, lit in re.findall(
                    r"rest\[(\d+)\] === '([a-z0-9][a-z0-9-]*)'", cond):
                cons[int(idx) + 2] = lit
            rest_len_m = re.search(r"rest\.length === (\d+)", cond)
            includes_variants: list[tuple[int, list[str]]] = []
            for lst, idx in re.findall(
                    r"\[((?:'[a-z0-9-]+',?\s*)+)\]\.includes\((?:seg|parts)\[(\d+)\]",
                    cond):
                includes_variants.append(
                    (int(idx), re.findall(r"'([a-z0-9-]+)'", lst)))
            if re.search(r"\bid === '([a-z0-9][a-z0-9-]*)'", cond):
                cons[2] = re.search(r"\bid === '([a-z0-9][a-z0-9-]*)'", cond).group(1)
            length_m = re.search(r"(?:seg|parts)\.length === (\d+)", cond)
            length = int(length_m.group(1)) if length_m else (
                int(rest_len_m.group(1)) + 2 if rest_len_m else None)
            if cons or length:
                merged: dict[int, str] = {}
                merged_len = None
                for _, c, ln in stack:
                    merged.update(c)
                    merged_len = ln or merged_len
                merged.update(cons)
                merged_len = length or merged_len
                first = 0 if admin else 1
                if first in merged:
                    top = max(merged)
                    if merged_len:
                        top = max(top, merged_len - 1)
                    segs = list(base)
                    for idx in range(first, top + 1):
                        segs.append(merged.get(idx, "{}"))
                    # A bare resource gate (seg[1] === 'chat' with no
                    # length/action constraint) is a dispatcher
                    # prefix, not a route: /api/chat itself 404s.
                    if merged_len or top > first:
                        add("/" + "/".join(segs), f.name, set())
                    for vidx, values in includes_variants:
                        for value in values:
                            vsegs = list(segs)
                            pos = vidx - first + len(base)
                            while len(vsegs) <= pos:
                                vsegs.append("{}")
                            vsegs[pos] = value
                            add("/" + "/".join(vsegs), f.name, set())
            if m.group(2) == "{" and m.group(3) is None:
                if cons or length:
                    stack.append((depth, cons, length))
                depth += 1
        # Admin kind dispatch: p.startsWith('analytics/') + includes([...])
        if admin:
            for m in re.finditer(r"parts\[0\] === '([a-z0-9-]+)'(?:\s*&&\s*parts\.length === (\d+))?", src):
                if m.group(2):
                    add(f"/api/admin/{m.group(1)}" + "/{}" * (int(m.group(2)) - 1), f.name, set())
                else:
                    add(f"/api/admin/{m.group(1)}", f.name, set())
                    add(f"/api/admin/{m.group(1)}/{{}}", f.name, set())
            for m in re.finditer(r"p\.startsWith\('([a-z0-9/-]+)/'\)", src):
                window = src[m.end():m.end() + 400]
                inc = re.search(r"\[((?:'[a-z0-9-]+',?\s*)+)\]\.includes", window)
                if inc:
                    for kind in re.findall(r"'([a-z0-9-]+)'", inc.group(1)):
                        add(f"/api/admin/{m.group(1)}/{kind}", f.name, set())
                else:
                    add(f"/api/admin/{m.group(1)}/{{}}", f.name, set())
    for p in ROOT_PATHS:
        routes.setdefault(p, {"methods": {"GET", "HEAD"}, "sources": {"index.ts"}})
    # Segment-dispatch phantoms: the generic {} shape the heuristic
    # emits for a length-constrained gate whose last segment is in
    # fact an enumerated action literal in the dispatcher (verified
    # per route, 2026-12-31 final-routes census). The literal sibling
    # routes are censused separately; the generic shape 404s.
    for phantom in (
        "/api/barter/{}",            # only listings|matches|swap-chains
        "/api/buy-requests/{}/{}",   # respond|matches|responses|alerts|close
        "/api/chat/messages",        # gate; messages/{} sync + actions
        "/api/chat/messages/{}/{}",  # delete-for-me|star|pin|report|react
        "/api/chat/{}/{}/typing",    # real: conversations/{}/typing
        "/api/auctions/{}/room/{}",  # room/live|messages|presence
        "/api/voice/calls/{}/{}",    # signals|signal|respond|end
    ):
        routes.pop(phantom, None)
    return routes


def classify_route(path: str) -> tuple[str, str] | None:
    if path in ROOT_PATHS:
        return ("U-064", "ops")
    best = None
    for prefix, item, owner in ROUTE_OWNERS:
        if path == prefix or path.startswith(prefix + "/") or path.startswith(prefix):
            if best is None or len(prefix) > len(best[0]):
                best = (prefix, item, owner)
    return (best[1], best[2]) if best else None


# ---------------------------------------------------------------- tables
# (keyword regex, item, owner, retention class). First match wins; order
# matters (specific before generic). No match = orphan = check failure.
# Retention classes (durations finalized in S25/U-066; class is binding):
#   account   - lives with the account, erased on account deletion
#   content   - user content, erased with account/listing lifecycle
#   ledger    - append-only financial/coin ledger, retained for audit
#   audit     - moderation/admin audit trail, retained, access-restricted
#   security  - sessions/tokens/OTP, short-lived, swept on expiry
#   operational - counters/caches/queues, swept <=90d
#   reference - seed/taxonomy/location reference data, versioned by migration
TABLE_OWNERS: list[tuple[str, str, str, str]] = [
    (r"giveaway", "U-083", "free-section", "content"),
    (r"seller_entity_audit", "U-082", "free-entities", "audit"),
    (r"seller_entit", "U-082", "free-entities", "account"),
    (r"coin|referral|boost|economy", "U-012", "earned-coins", "ledger"),
    (r"audit|moderation|report|appeal|ban|fraud|flag|banned", "U-016", "moderation", "audit"),
    (r"session|token|otp|auth|password|mfa|identity|social|telegram|device|push_sub|web_push", "U-022", "auth", "security"),
    (r"user|account|profile|deletion|erasure|consent|privacy", "U-022", "account", "account"),
    (r"kyc|trust|badge|verification|licence|license|phone_verif", "U-019", "trust", "account"),
    (r"chat|message|conversation|inbox|block", "U-024", "chat", "content"),
    (r"call|turn", "U-027", "calls", "operational"),
    (r"notification|push|digest|support|ticket|contact_message", "U-029", "notifications-support", "content"),
    (r"auction|bid", "U-007", "auctions", "content"),
    (r"offer|barter|bundle|reservation|rental|viewing|buy_request|deal", "U-039", "offers", "content"),
    (r"listing|draft|media|image|photo|story|stories|reel", "U-037", "listings", "content"),
    (r"search|saved_search|keyword|demand|price_alert|recent", "U-032", "search", "operational"),
    (r"favorite|favourite|compare|follow|collection|share", "U-035", "engagement", "account"),
    (r"seller|store|lead|team|employer|job", "U-046", "seller", "account"),
    (r"rating|review", "U-021", "ratings", "content"),
    (r"categor|taxonomy|location|countr|cit|region|district|meta|site_control|feature_flag|theme|banner|config", "U-009", "reference-config", "reference"),
    (r"car|vehicle", "U-042", "cars", "reference"),
    (r"ai_|_ai|usage|quota", "U-035", "ai-assist", "operational"),
    (r"seo|index|sitemap|landing|guide", "U-075", "seo", "operational"),
    (r"analytic|event|counter|metric|log|rate|cache|queue|job_|cron|sweep|dedupe|idempot|guest|view", "U-092", "ops-analytics", "operational"),
    (r"admin|staff|role|permission", "U-014", "admin", "audit"),
    (r"fts|_vocab|_data|_idx|_content|_docsize", "U-037", "search-index", "operational"),
    (r"^ads$|ad_", "U-014", "admin-ads", "operational"),
    (r"apple|replay", "U-022", "auth", "security"),
    (r"integrity|monitoring|snapshot|outbox|scheduled|renew", "U-092", "ops", "operational"),
    (r"dialect|haggle|mission|moving|trade_in|price_|inspection|safe_meeting|waitlist|watch", "U-039", "offers-tools", "operational"),
    (r"^identities$", "U-022", "auth", "account"),
]

CREATE_RE = re.compile(
    r"CREATE\s+(?:VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[\"'`]?([a-zA-Z_][a-zA-Z0-9_]*)",
    re.I)
DROP_RE = re.compile(
    r"DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?[\"'`]?([a-zA-Z_][a-zA-Z0-9_]*)", re.I)
RENAME_RE = re.compile(
    r"ALTER\s+TABLE\s+[\"'`]?([a-zA-Z_][a-zA-Z0-9_]*)[\"'`]?\s+RENAME\s+TO\s+[\"'`]?([a-zA-Z_][a-zA-Z0-9_]*)",
    re.I)


def census_tables(root: Path = ROOT) -> dict[str, str]:
    """table -> first migration that created it (net of drops/renames)."""
    tables: dict[str, str] = {}
    for f in sorted((root / "workers" / "migrations").glob("*.sql")):
        sql = re.sub(r"--[^\n]*", "", f.read_text(encoding="utf-8", errors="replace"))
        events: list[tuple[int, str, tuple]] = []
        for m in CREATE_RE.finditer(sql):
            events.append((m.start(), "create", (m.group(1),)))
        for m in DROP_RE.finditer(sql):
            events.append((m.start(), "drop", (m.group(1),)))
        for m in RENAME_RE.finditer(sql):
            events.append((m.start(), "rename", (m.group(1), m.group(2))))
        for _, kind, args in sorted(events):
            if kind == "create":
                tables.setdefault(args[0], f.name)
            elif kind == "drop":
                tables.pop(args[0], None)
            else:
                src = tables.pop(args[0], f.name)
                tables.setdefault(args[1], src)
    return tables


def classify_table(name: str) -> tuple[str, str, str] | None:
    for pattern, item, owner, retention in TABLE_OWNERS:
        if re.search(pattern, name):
            return (item, owner, retention)
    return None


# ---------------------------------------------------------------- index
def build_index(root: Path = ROOT) -> tuple[dict, list[str]]:
    errors: list[str] = []
    routes = census_routes(root)
    route_rows = []
    for path in sorted(routes):
        cls = classify_route(path)
        if cls is None:
            errors.append(f"orphan route (no item/owner): {path}")
            continue
        route_rows.append({
            "path": path,
            "methods": sorted(routes[path]["methods"]),
            "item": cls[0],
            "owner": cls[1],
            "sources": sorted(routes[path]["sources"]),
        })
    tables = census_tables(root)
    table_rows = []
    for name in sorted(tables):
        cls = classify_table(name)
        if cls is None:
            errors.append(f"orphan table (no item/owner/retention): {name}")
            continue
        table_rows.append({
            "table": name,
            "item": cls[0],
            "owner": cls[1],
            "retention": cls[2],
            "created_in": tables[name],
        })
    index = {
        "generated_by": "tools/route_table_index.py (S24/U-101)",
        "source_of_truth": "Cloudflare Workers + D1 (workers/src, workers/migrations)",
        "counts": {"routes": len(route_rows), "tables": len(table_rows),
                   "orphans": len(errors)},
        "routes": route_rows,
        "tables": table_rows,
    }
    return index, errors


def render_md(index: dict) -> str:
    lines = [
        "# فهرس المسارات والجداول (U-101) — مولّد آليًا، لا يُحرَّر يدويًا",
        "",
        f"المسارات: {index['counts']['routes']} | الجداول: {index['counts']['tables']} "
        f"| يتيم بلا تصنيف: {index['counts']['orphans']}",
        "",
        "التوليد والفحص: `python3 tools/route_table_index.py --write|--check`.",
        "مسار أو جدول جديد بلا بند/مالك (وجدول بلا فئة احتفاظ) يُفشل الفحص.",
        "فئات الاحتفاظ ملزمة كتصنيف؛ المدد النهائية تُحسم في S25/U-066.",
        "",
        "## المسارات حسب المالك",
        "",
        "| المالك | البند | عدد المسارات |",
        "|---|---|---|",
    ]
    by_owner: dict[tuple[str, str], int] = {}
    for r in index["routes"]:
        by_owner[(r["owner"], r["item"])] = by_owner.get((r["owner"], r["item"]), 0) + 1
    for (owner, item), n in sorted(by_owner.items()):
        lines.append(f"| {owner} | {item} | {n} |")
    lines += ["", "## الجداول حسب المالك وفئة الاحتفاظ", "",
              "| المالك | البند | الاحتفاظ | عدد الجداول |", "|---|---|---|---|"]
    by_table: dict[tuple[str, str, str], int] = {}
    for t in index["tables"]:
        k = (t["owner"], t["item"], t["retention"])
        by_table[k] = by_table.get(k, 0) + 1
    for (owner, item, retention), n in sorted(by_table.items()):
        lines.append(f"| {owner} | {item} | {retention} | {n} |")
    lines += ["", "التفاصيل الكاملة (كل مسار وجدول بمصدره) في "
              "`route-table-index.json` بجانب هذا الملف.", ""]
    return "\n".join(lines)


def main(argv: list[str]) -> int:
    index, errors = build_index()
    if "--list" in argv:
        print(f"routes={index['counts']['routes']} tables={index['counts']['tables']} "
              f"orphans={len(errors)}")
        for e in errors:
            print("ORPHAN", e)
        return 1 if errors else 0
    if "--write" in argv:
        if errors:
            for e in errors:
                print("FAIL", e)
            return 1
        INDEX_JSON.parent.mkdir(parents=True, exist_ok=True)
        INDEX_JSON.write_text(json.dumps(index, ensure_ascii=False, indent=1) + "\n",
                              encoding="utf-8")
        INDEX_MD.write_text(render_md(index), encoding="utf-8")
        print(f"wrote {INDEX_JSON.relative_to(ROOT)} routes={index['counts']['routes']} "
              f"tables={index['counts']['tables']}")
        return 0
    # --check (default)
    if errors:
        for e in errors:
            print("FAIL", e)
        return 1
    if not INDEX_JSON.exists():
        print("FAIL committed index missing; run --write")
        return 1
    committed = json.loads(INDEX_JSON.read_text(encoding="utf-8"))
    if committed != index:
        print("FAIL index drift: committed route-table-index.json != generated; "
              "run python3 tools/route_table_index.py --write and review the diff")
        return 1
    print(f"OK route-table index routes={index['counts']['routes']} "
          f"tables={index['counts']['tables']} orphans=0")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
