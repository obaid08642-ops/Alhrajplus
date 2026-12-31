#!/usr/bin/env python3
"""API wiring guard: every client-called path must have a backend route.

History: this guard read only the retired Python backend (backend/*.py
decorators) from a hardcoded /home/ubuntu checkout, so routes that
exist only in the production Cloudflare Workers backend (e.g.
GET /api/chat/search, the account-erasure routes) were reported
broken, and it never failed the process either way.

Now the backend evidence is the union of:
  1. workers/src route evidence -- 'METHOD /api/...' constants,
     pathname equality / startsWith dispatch, relative segment
     equality dispatch (p === 'fraud/link-reviews' after the
     /api/admin/ prefix is stripped), anchored regex dispatch, and
     /api/... string literals (segment dispatch keeps
     the full path in a literal or an OWNED set), comments stripped;
  2. workers/contracts/backend-routes.json -- the inventoried route
     list (Python-derived, drift-guarded by check-route-map.mjs),
     which covers segment-dispatched handlers whose full path never
     appears as one literal.
A client path whose parent is a known route and whose final segment
is a quoted action literal in workers/src (segment dispatch, e.g.
.../conversations/{id}/pinned) also counts as wired.
Nothing the old guard accepted is rejected now (the contract list is
the old Python inventory), and Workers-only routes stop being false
positives. A path in neither source is reported AND exits 1.

Usage: python3 scripts/audit_api_parity.py [--root DIR] [--report-only]
"""
import argparse
import json
import re
import sys
from pathlib import Path


def _replace_templates(raw):
    """Replace ${...} (brace-balanced) with {id}."""
    out, i = [], 0
    while i < len(raw):
        if raw.startswith("${", i):
            depth, j = 0, i
            while j < len(raw):
                if raw[j] == "{":
                    depth += 1
                elif raw[j] == "}":
                    depth -= 1
                    if depth == 0:
                        break
                j += 1
            out.append("{id}")
            i = j + 1
        else:
            out.append(raw[i])
            i += 1
    return "".join(out)


def canon(x):
    x = _replace_templates(x)
    x = re.sub(r"\?.*$", "", x)
    x = re.sub(r"/\{[^}]+\}", "/{id}", x)
    x = re.sub(r"/:[^/]+", "/{id}", x)
    return x.rstrip("/") or "/"


def collect_client(path):
    out = set()
    if not path.is_dir():
        return out
    for f in path.rglob("*"):
        if f.suffix not in {".js", ".jsx", ".ts", ".tsx"}:
            continue
        if "__tests__" in f.parts or ".test." in f.name:
            continue
        text = f.read_text(errors="ignore")
        for m in re.finditer(
                r"(?:api\.(?:get|post|put|patch|delete)|fetch)\s*\(\s*[`\"']([^`\"']+)",
                text):
            raw = m.group(1)
            if raw.startswith("http") or not raw.startswith("/"):
                continue
            raw = canon(raw)
            if "${" in raw:  # unbalanced template fragment, not a path
                continue
            if not raw.startswith("/api/"):
                raw = "/api" + raw
            out.add(raw)
    return out


def collect_workers(path):
    """Return (exact, prefixes, action literals, relative patterns)."""
    exact, prefixes, actions, relative = set(), set(), set(), set()
    if not path.is_dir():
        return exact, prefixes, actions, relative
    for f in sorted(list(path.glob("*.ts")) + list(path.glob("*.mjs"))):
        text = re.sub(r"//[^\n]*", "", f.read_text(errors="ignore"))
        for m in re.finditer(r"['\"`](/api/[^'\"`\s]+)['\"`]", text):
            exact.add(canon(m.group(1)))
            if m.group(1).endswith("/"):
                prefixes.add(m.group(1))
        for m in re.finditer(
                r"['\"](?:GET|POST|PUT|PATCH|DELETE|HEAD) (/api/[^'\"]+)['\"]",
                text):
            exact.add(canon(m.group(1)))
        for m in re.finditer(r"\.match\(/\^(.+?)\$/\)", text):
            pat = m.group(1).replace("\\/", "/")
            pat = re.sub(r"\(\[\^/\]\+\)", "{id}", pat)
            pat = re.sub(r"\([^)]*\)\?", "", pat)
            pat = re.sub(r"\[[^]]*\][+*]?", "{id}", pat)
            if "(" in pat or "[" in pat:
                continue
            if pat.startswith("/api/"):
                exact.add(canon(pat))
            elif "/" in pat.strip("/") and not pat.startswith("/"):
                # Relative dispatch: matched against the path after a
                # fixed prefix (e.g. p = pathname after '/api/admin/',
                # then /^users\/([^/]+)\/erase$/).
                relative.add(canon("/" + pat))
        for m in re.finditer(r"['\"]([a-z][a-z0-9-]{1,40})['\"]", text):
            actions.add(m.group(1))
        # Relative equality dispatch on the stripped segment path:
        # p === 'fraud/link-reviews' (multi-segment only, so typeof
        # checks like p === 'string' and MIME literals never count;
        # the variable must be the segment variable p).
        for m in re.finditer(
                r"\bp\s*===\s*['\"]([a-z][a-z0-9_-]*"
                r"(?:/[a-z0-9_-]+)+)['\"]", text):
            relative.add(canon("/" + m.group(1)))
    # Bare dispatch roots prove nothing about a specific route.
    prefixes.discard("/api/")
    prefixes.discard("/api/admin/")
    return exact, prefixes, actions, relative


def collect_contracts(path):
    exact = set()
    try:
        doc = json.loads(path.read_text())
    except Exception:
        return exact
    for r in doc.get("routes", []):
        p = canon(str(r.get("path", "")))
        if p.startswith("/api/"):
            exact.add(p)
    return exact


def _matches(route, path):
    a, b = route.split("/"), path.split("/")
    return len(a) == len(b) and all(
        x == y or x == "{id}" or y == "{id}" for x, y in zip(a, b))


def is_wired(path, exact, prefixes, actions, relative=()):
    if path in exact:
        return True
    if any(_matches(r, path) for r in exact):
        return True
    if any(path.startswith(p) for p in prefixes):
        return True
    # Relative regex dispatch matches the tail of the client path.
    if any(len(path.split("/")) > len(r.split("/")) and
           _matches(r, "/" + "/".join(
               path.split("/")[-(len(r.split("/")) - 1):]))
           for r in relative):
        return True
    # /parent/{id} where a known child route /parent/{id}/... exists
    # (segment dispatch on parts.length, e.g. /api/voice/calls/{id}).
    if path.endswith("/{id}") and any(
            r.startswith(path + "/") for r in exact):
        return True
    # Segment dispatch: known parent route + quoted action literal.
    parent, _, last = path.rpartition("/")
    if parent and last in actions and (
            parent in exact or any(_matches(r, parent) for r in exact)):
        return True
    return False


def audit(root):
    web = collect_client(root / "frontend" / "src")
    mobile = collect_client(root / "mobile" / "src")
    exact, prefixes, actions, relative = collect_workers(
        root / "workers" / "src")
    contract = collect_contracts(
        root / "workers" / "contracts" / "backend-routes.json")
    exact |= contract
    result = {
        "web_paths": len(web),
        "mobile_paths": len(mobile),
        "backend_routes": len(exact),
        "web_missing": sorted(
            x for x in web
            if not is_wired(x, exact, prefixes, actions, relative)
            and not x.startswith("/api/auth/callback")),
        "mobile_missing": sorted(
            x for x in mobile
            if not is_wired(x, exact, prefixes, actions, relative)
            and not x.startswith("/api/auth/callback")),
    }
    result["web_only"] = sorted(web - mobile)
    result["mobile_only"] = sorted(mobile - web)
    return result


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=str(Path(__file__).resolve().parent.parent))
    ap.add_argument("--report-only", action="store_true",
                    help="print the report but always exit 0")
    args = ap.parse_args(argv)
    r = audit(Path(args.root))
    print("API_PARITY_REPORT")
    print("web_paths", r["web_paths"])
    print("mobile_paths", r["mobile_paths"])
    print("backend_routes", r["backend_routes"])
    for label in ("web_missing", "mobile_missing", "web_only", "mobile_only"):
        print(label, len(r[label]))
        for x in r[label]:
            print(" ", x)
    missing = len(r["web_missing"]) + len(r["mobile_missing"])
    if missing and not args.report_only:
        print(f"FAIL: {missing} client path(s) with no backend route")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
