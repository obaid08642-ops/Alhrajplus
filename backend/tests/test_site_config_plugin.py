"""Final sweep C: single domain plug-in (SITE_URL) proof.

Switching one env var to a test domain must move EVERY surface:
canonical, sitemap, robots, llms.txt, IndexNow, schema, OG,
store/deep links, CORS, mailboxes, and the static files the sync
tool regenerates. The old domain may survive only as documented
fallback / legacy transition allowance.
"""
import importlib.util
import json
import os
import re
from pathlib import Path

import seo_surfaces as seo
import site_config as cfg

ROOT = Path(__file__).resolve().parents[2]
TEST_ENV = {"SITE_URL": "https://www.souqtest.example",
            "APP_STORE_URL": "https://apps.apple.com/app/id000",
            "GOOGLE_PLAY_URL": "https://play.google.com/store/apps/details?id=x"}
SITE = "https://www.souqtest.example"


def _load_sync_tool():
    spec = importlib.util.spec_from_file_location(
        "sync_site_domain", ROOT / "tools" / "sync_site_domain.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_one_env_var_moves_every_surface():
    s = cfg.surfaces(TEST_ENV)
    assert s["site_url"] == SITE
    for key in ("canonical_home", "canonical_listing_example", "og_url",
                "og_image", "schema_organization_id", "schema_website_id",
                "sitemap", "robots", "llms_txt", "llms_full_txt",
                "indexnow_key_location_example", "privacy_url",
                "terms_url", "support_url"):
        assert s[key].startswith(SITE), (key, s[key])
        assert "shaary.net" not in s[key]
    assert s["indexnow_host"] == "www.souqtest.example"
    assert s["support_email"] == "support@souqtest.example"
    assert s["contact_email"] == "contact@souqtest.example"
    assert s["deep_link_prefixes"][0] == SITE
    assert "applinks:www.souqtest.example" in s["associated_domains"]
    assert s["android_intent_hosts"][0] == "www.souqtest.example"
    assert SITE in s["cors_origins"]
    assert s["store_urls"]["app_store"].startswith("https://apps.apple.com")
    assert s["store_urls"]["google_play"].startswith("https://play.google.com")


def test_seo_builders_follow_the_plug_in():
    site = cfg.site_url(TEST_ENV)
    robots = seo.default_robots_txt(site)
    assert f"Sitemap: {SITE}/sitemap.xml" in robots
    assert "shaary.net" not in robots
    llms = seo.llms_txt(site, [])
    assert SITE in llms and "shaary.net" not in llms
    schema = json.dumps(seo.site_schema(site))
    assert f"{SITE}/#organization" in schema
    assert "shaary.net" not in schema


def test_static_sync_tool_moves_static_surfaces():
    tool = _load_sync_tool()
    index = tool.render_index_html(
        (ROOT / "frontend/public/index.html").read_text(encoding="utf-8"),
        TEST_ENV)
    assert f'<link rel="canonical" href="{SITE}/"' in index
    assert f'property="og:url" content="{SITE}/"' in index
    assert f'property="og:image" content="{SITE}/og-image.png"' in index
    assert f'"{SITE}/#organization"' in index
    assert "shaary.net" not in index
    app = json.loads(tool.render_app_json(
        (ROOT / "mobile/app.json").read_text(encoding="utf-8"), TEST_ENV))
    assert app["expo"]["extra"]["siteUrl"] == SITE
    assert "applinks:www.souqtest.example" in app["expo"]["ios"]["associatedDomains"]
    hosts = {e.get("host") for f in app["expo"]["android"]["intentFilters"]
             for e in f.get("data", []) if e.get("scheme") == "https"}
    assert "www.souqtest.example" in hosts and "souqtest.example" in hosts
    render = tool.render_render_yaml(
        (ROOT / "render.yaml").read_text(encoding="utf-8"), TEST_ENV)
    assert f"value: {SITE}" in render and "noreply@souqtest.example" in render
    cloud = tool.render_cloudbuild_yaml(
        (ROOT / "cloudbuild.yaml").read_text(encoding="utf-8"), TEST_ENV)
    assert f"SITE_URL={SITE}" in cloud and "shaary.net" not in cloud
    # Idempotent: rendering the rendered output changes nothing.
    assert tool.render_index_html(index, TEST_ENV) == index
    assert tool.render_app_json(json.dumps(app), TEST_ENV) == \
        tool.render_app_json(tool.render_app_json(json.dumps(app), TEST_ENV), TEST_ENV)


def test_legacy_alias_and_fallback_are_documented_behaviour():
    assert cfg.site_url({}) == cfg.FALLBACK_SITE_URL
    assert cfg.site_url({"FRONTEND_URL": "https://shaary.net"}) == \
        "https://www.shaary.net"  # legacy apex redirects to www
    assert cfg.site_url({"SITE_URL": "souqtest.example"}) == \
        "https://souqtest.example"  # apex kept as configured
    assert cfg.site_url({"SITE_URL": "not a url!!"}) == cfg.FALLBACK_SITE_URL
    # SITE_URL wins over the legacy alias.
    assert cfg.site_url({"SITE_URL": SITE,
                         "FRONTEND_URL": "https://www.shaary.net"}) == SITE
    # Unconfigured OAuth/email callbacks keep the request host.
    assert cfg.site_url_or("https://api.example", {}) == "https://api.example"
    assert cfg.site_url_or("https://api.example", TEST_ENV) == SITE


def test_production_env_check_fails_closed():
    assert cfg.env_errors({}, production=True)  # unset -> error
    assert cfg.env_errors({"SITE_URL": cfg.FALLBACK_SITE_URL},
                          production=True)  # placeholder -> error
    assert cfg.env_errors({"SITE_URL": "http://www.souqtest.example"},
                          production=True)  # not https
    assert cfg.env_errors(TEST_ENV, production=True) == []
    assert cfg.env_errors(
        {**TEST_ENV, "CORS_ORIGINS": "https://other.example"},
        production=True)  # CORS must include the site origin
    assert cfg.env_errors({}, production=False) == []  # dev stays usable
    # Credentialed CORS wildcard fails closed in production, even
    # mixed into a list; a "*" substring must not skip the check.
    for cors in ("*", f"{SITE},*", f"*,{SITE}"):
        assert cfg.env_errors({**TEST_ENV, "CORS_ORIGINS": cors},
                              production=True), cors
    assert cfg.env_errors(
        {**TEST_ENV, "CORS_ORIGINS": "https://*.example.com"},
        production=True)  # substring "*" no longer skips site check
    assert cfg.env_errors({**TEST_ENV, "CORS_ORIGINS": SITE},
                          production=True) == []
    assert cfg.env_errors({**TEST_ENV, "CORS_ORIGINS": "*"},
                          production=False) == []  # dev wildcard usable


# Files allowed to name the placeholder: the plug-in definitions
# themselves (fallback + legacy transition hosts), seeded legal
# bodies rewritten at runtime, i18n keys, and tests.
ALLOWLIST = {
    "backend/site_config.py", "frontend/src/lib/siteConfig.js",
    "mobile/src/siteConfig.js", "backend/push_service.py",
    "tools/sync_site_domain.py", "frontend/src/pages/StaticPages.js",
    "mobile/src/api.js",  # documented api.shaary.net fallback origin
    "backend/seo_s5.py",  # prose: association files verify on shaary.net
    "frontend/src/lib/oauthStart.js",  # prose: callback host explanation
    "tools/check_speed_budget.py",  # documented production endpoints
    "tools/generate_brand_assets.py",  # brand text drawn on assets
}


def test_no_hardcoded_domain_outside_documented_fallbacks():
    offenders = []
    roots = ["backend", "frontend/src", "mobile/src", "mobile/App.js",
             "tools"]
    for root in roots:
        base = ROOT / root
        files = [base] if base.is_file() else [
            p for p in base.rglob("*")
            if p.suffix in (".py", ".js") and "tests" not in p.parts
            and not p.name.startswith("test_")
            and "__pycache__" not in p.parts
            and ".test." not in p.name
            and p.name != "auto_translations.json"]
        for path in files:
            rel = str(path.relative_to(ROOT))
            if rel in ALLOWLIST:
                continue
            text = path.read_text(encoding="utf-8", errors="ignore")
            for i, line in enumerate(text.splitlines(), 1):
                if "shaary.net" not in line:
                    continue
                # Seeded STATIC_PAGES bodies in server.py are rewritten
                # to the configured apex host at import (see plug-in
                # post-process); sync_static_pages.py generates them.
                if rel in ("backend/server.py",
                           "tools/sync_static_pages.py") and (
                        "'body" in line or "contact@" in line
                        or "support@" in line or "الموقع" in line
                        or "Website:" in line or "CONTACT_AR" in line
                        or '"shaary.net"' in line):
                    continue
                if rel == "tools/smoke_local.py":
                    continue  # test harness Origin header
                offenders.append(f"{rel}:{i}: {line.strip()[:100]}")
    assert offenders == [], "\n".join(offenders)


def test_server_reads_the_plug_in(monkeypatch):
    import server
    monkeypatch.setenv("SITE_URL", SITE)
    assert server._public_site_url() == SITE
    assert server._listing_canonical_url(
        {"id": "l1", "slug": "camry"}) == f"{SITE}/listing/camry"
    monkeypatch.delenv("SITE_URL", raising=False)
    monkeypatch.delenv("FRONTEND_URL", raising=False)
    assert server._public_site_url() == cfg.FALLBACK_SITE_URL
