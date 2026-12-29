#!/usr/bin/env python3
"""Rewrite STATIC domain surfaces from the single SITE_URL plug-in.

Runtime surfaces read env directly (backend/site_config.py,
frontend/src/lib/siteConfig.js, mobile/src/siteConfig.js). These
files cannot, so this tool regenerates them deterministically:

  frontend/public/index.html  canonical / OG / Twitter / schema @id
  mobile/app.json             extra.siteUrl, iOS associatedDomains,
                              Android intent-filter hosts
  render.yaml                 SITE_URL value + sender mailbox host
  cloudbuild.yaml             SITE_URL env var + sender mailbox host
  vercel.json                 every rewrite destination origin
                              (BACKEND_ORIGIN, default: current Render)
  frontend/agent-markdown-proxy.ts  BACKEND_ORIGIN constant

Usage:
  SITE_URL=https://www.example.com python3 tools/sync_site_domain.py
  SITE_URL=https://www.example.com python3 tools/sync_site_domain.py --apply
  BACKEND_ORIGIN=https://api.example.com \\
      python3 tools/sync_site_domain.py --apply   # backend migration
  python3 tools/sync_site_domain.py --check   # vs SITE_URL or fallback

Default is a dry-run diff summary; --apply writes. --check exits 1
when any static surface disagrees with the configured origin.
Legacy hosts stay in mobile deep-link config during migration.
"""
import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend"))
import site_config as cfg  # noqa: E402

# Current canonical host + pre-rename hosts: all are "own" hosts the
# sync tool must recognise/replace, and legacy ones stay claimed in
# mobile deep-link config during the transition.
LEGACY_HOSTS = ["shaary.net", "www.shaary.net",
                "alhraj.online", "www.alhraj.online", "alhrajplus.com"]


def _hosts(env):
    out = []
    for h in cfg.host_variants(env) + LEGACY_HOSTS:
        if h not in out:
            out.append(h)
    return out


def render_index_html(text, env):
    site = cfg.site_url(env)
    # Replace any previously-synced origin (placeholder or a prior
    # domain) in canonical/OG/Twitter/schema positions: every
    # absolute URL whose host is a known own/legacy host, plus the
    # placeholder comment line.
    own = "|".join(re.escape(h) for h in _hosts(env))
    text = re.sub(rf"https://(?:{own})(?=[/\"#])", site, text)
    # Switching AWAY from a previously synced non-legacy domain:
    # canonical/OG/Twitter/schema positions always name our origin.
    text = re.sub(r'(<link rel="canonical" href=")https://[^"/]+',
                  rf"\g<1>{site}", text)
    text = re.sub(r'((?:og:url|og:image|twitter:url|twitter:image)" '
                  r'content=")https://[^"/]+', rf"\g<1>{site}", text)
    text = re.sub(r'("(?:@id|url|logo)": ")https://[^"/]+(?=/(?:#|logo-)|")',
                  rf"\g<1>{site}", text)
    text = re.sub(r'("publisher": \{ "@id": ")https://[^"/]+',
                  rf"\g<1>{site}", text)
    # Apex-derived service subdomains in resource hints
    # (api./media. preconnect + dns-prefetch) move with the apex;
    # leaving them pinned the old domain in every synced page.
    text = re.sub(r'(rel="(?:preconnect|dns-prefetch)" '
                  r'href="https://(?:api|media)\.)[^"/]+',
                  rf"\g<1>{cfg.apex_host(env)}", text)
    text = re.sub(r"Domain/name undecided \(S0\): [^ ]+ kept as placeholder\.",
                  f"Origin synced from SITE_URL by tools/sync_site_domain.py ({site}).",
                  text)
    text = re.sub(r"Origin synced from SITE_URL by tools/sync_site_domain\.py \(https://[^)]+\)\.",
                  f"Origin synced from SITE_URL by tools/sync_site_domain.py ({site}).",
                  text)
    return text


def render_app_json(text, env):
    data = json.loads(text)
    expo = data["expo"]
    expo.setdefault("extra", {})["siteUrl"] = cfg.site_url(env)
    expo["ios"]["associatedDomains"] = [f"applinks:{h}" for h in _hosts(env)]
    for filt in expo["android"].get("intentFilters", []):
        entries = filt.get("data") or []
        https_entries = [e for e in entries if e.get("scheme") == "https"]
        if not https_entries:
            continue
        paths = []
        for e in https_entries:
            if e.get("pathPrefix") not in paths:
                paths.append(e.get("pathPrefix"))
        rebuilt = []
        for host in _hosts(env):
            for p in paths:
                entry = {"scheme": "https", "host": host}
                if p:
                    entry["pathPrefix"] = p
                rebuilt.append(entry)
        filt["data"] = [e for e in entries if e.get("scheme") != "https"] + rebuilt
    return json.dumps(data, ensure_ascii=False, indent=2) + "\n"


def render_render_yaml(text, env):
    site, apex = cfg.site_url(env), cfg.apex_host(env)
    text = re.sub(r"(?m)^(\s*- key: (?:FRONTEND_URL|SITE_URL)\n\s*value: ).*$",
                  rf"\g<1>{site}", text)
    text = text.replace("- key: FRONTEND_URL", "- key: SITE_URL")
    text = re.sub(r"noreply@[a-z0-9.-]+", f"noreply@{apex}", text)
    text = re.sub(r"admin@[a-z0-9.-]+", f"admin@{apex}", text)
    return text


def render_cloudbuild_yaml(text, env):
    site, apex = cfg.site_url(env), cfg.apex_host(env)
    text = re.sub(r"(?:FRONTEND_URL|SITE_URL)=https://[a-z0-9.-]+",
                  f"SITE_URL={site}", text)
    text = re.sub(r"noreply@[a-z0-9.-]+", f"noreply@{apex}", text)
    text = re.sub(r"ADMIN_EMAIL=[^,\s]+", f"ADMIN_EMAIL=admin@{apex}", text)
    return text


# Reaudit 2026-12-12 defect 1: vercel.json rewrites + the agent
# markdown proxy pinned the backend origin outside this tool, so a
# backend migration was manual and unguarded. BACKEND_ORIGIN is its
# own plug (the API origin may differ from SITE_URL); unset keeps the
# current Render origin, so --check stays green today and a migration
# is one env var + --apply.
DEFAULT_BACKEND_ORIGIN = "https://alhrajplus.onrender.com"


def backend_origin(env):
    raw = str(env.get("BACKEND_ORIGIN")
              or env.get("BACKEND_PUBLIC_URL") or "").strip()
    if raw:
        try:
            return cfg.normalize_origin(raw)
        except ValueError:
            pass
    return DEFAULT_BACKEND_ORIGIN


def render_vercel_json(text, env):
    # Text-level rewrite: re-dumping the JSON would reformat the whole
    # hand-maintained file and bury the origin change in noise. Only
    # absolute rewrite destinations are backend-bound; relative ones
    # are SPA fallbacks and stay untouched.
    origin = backend_origin(env)
    return re.sub(r'("destination":\s*")https://[^"/]+',
                  rf"\g<1>{origin}", text)


def render_agent_proxy(text, env):
    origin = backend_origin(env)
    return re.sub(r'(const BACKEND_ORIGIN = ")https://[^"]+(";)',
                  rf"\g<1>{origin}\g<2>", text)


TARGETS = [
    ("frontend/public/index.html", render_index_html),
    ("mobile/app.json", render_app_json),
    ("render.yaml", render_render_yaml),
    ("cloudbuild.yaml", render_cloudbuild_yaml),
    ("vercel.json", render_vercel_json),
    ("frontend/agent-markdown-proxy.ts", render_agent_proxy),
]


def main(argv):
    apply = "--apply" in argv
    check = "--check" in argv
    env = dict(os.environ)
    drift = []
    for rel, render in TARGETS:
        path = ROOT / rel
        before = path.read_text(encoding="utf-8")
        after = render(before, env)
        if after != before:
            drift.append(rel)
            if apply:
                path.write_text(after, encoding="utf-8")
                print(f"synced {rel} -> {cfg.site_url(env)}")
            else:
                print(f"would sync {rel} -> {cfg.site_url(env)}")
        else:
            print(f"ok {rel} ({cfg.site_url(env)})")
    if check and drift:
        print(f"DRIFT: {', '.join(drift)} — run with --apply", file=sys.stderr)
        return 1
    if drift and not apply and not check:
        print("dry-run only; re-run with --apply to write")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
