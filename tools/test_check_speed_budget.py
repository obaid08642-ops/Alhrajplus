#!/usr/bin/env python3
"""Fixture tests for the speed-budget ratchet guard (SEO S1 slice D).

Run: python3 -m unittest tools.test_check_speed_budget
     python3 tools/test_check_speed_budget.py

Each test builds a minimal fake repo in a temp dir; the
deliberately-broken cases must fail with the named check, because a
ratchet that cannot fail is decoration.
"""
import copy
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_speed_budget as sb

INDEX_HTML = """<!doctype html><html><head>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link rel="preconnect" href="https://res.cloudinary.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=Alexandria:wght@600;700;800&family=Tajawal:wght@400;500;700;800&family=Outfit:wght@600;700;800&family=Inter:wght@400;600;700&display=swap" rel="stylesheet" />
<script defer src="/config.js"></script>
<script src="https://assets.example.com/main.js"></script>
</head><body></body></html>
"""

APP_JS = """
export const a = <img src="a.jpg" loading="lazy" width={10} height={10} decoding="async" />;
export const b = <img src="b.jpg" loading={"lazy"} width={10} height={10} decoding="async" />;
export const c = <img src="c.jpg" loading="lazy" width={10} height={10} decoding="async" srcSet="c2.jpg 2x" />;
export const d = <img src="d.jpg" loading="eager" fetchPriority="high" width={10} height={10} decoding="async" />;
"""

VERCEL = '{"headers":[{"source":"/static/(.*)","headers":' \
         '[{"key":"Cache-Control","value":"public, max-age=31536000, immutable"}]}]}'
FIREBASE = '{"hosting":{"headers":[' \
           '{"source":"/index.html","headers":[{"key":"Cache-Control","value":"no-cache"}]},' \
           '{"source":"/sitemap.xml","headers":[{"key":"Cache-Control","value":"public, max-age=3600"}]}]}}'
SERVER = (
    '_SITEMAP_HEADERS = {"Cache-Control": "public, max-age=3600"}\n'
    '@app.api_route("/llms.txt")\n'
    'def llms(): return PlainTextResponse(x, headers={"Cache-Control": "public, max-age=900"})\n'
    'H = {"Cache-Control": "public, s-maxage=120, stale-while-revalidate=300"}\n'
)


def make_root(tmp: str, *, index=INDEX_HTML, app=APP_JS, vercel=VERCEL,
              firebase=FIREBASE, server=SERVER, build=True,
              entry_js_bytes=2000, entry_css_bytes=500) -> Path:
    root = Path(tmp)
    (root / "frontend" / "public").mkdir(parents=True)
    (root / "frontend" / "src").mkdir(parents=True)
    (root / "backend").mkdir()
    (root / "frontend" / "public" / "index.html").write_text(index)
    (root / "frontend" / "src" / "App.js").write_text(app)
    (root / "vercel.json").write_text(vercel)
    (root / "firebase.json").write_text(firebase)
    (root / "backend" / "server.py").write_text(server)
    if build:
        js = root / "frontend" / "build" / "static" / "js"
        css = root / "frontend" / "build" / "static" / "css"
        js.mkdir(parents=True)
        css.mkdir(parents=True)
        # Incompressible payload (hash chain) so gzip size tracks raw size.
        import hashlib
        payload, block = b"", b"seed"
        while len(payload) < entry_js_bytes:
            block = hashlib.sha256(block).digest()
            payload += block
        (js / "main.abc123.js").write_bytes(payload[:entry_js_bytes])
        (css / "main.abc123.css").write_bytes(b"a{color:red}" * (entry_css_bytes // 12 + 1))
        (js / "123.chunk.js").write_bytes(b"x" * 100)
    return root


def budgets(**overrides):
    base = copy.deepcopy(sb.BUDGETS)
    base.update({
        "entry_js_gzip_kb_max": 100.0,
        "entry_css_gzip_kb_max": 100.0,
        "total_js_gzip_kb_max": 100.0,
    })
    base.update(overrides)
    return base


def failure_names(report):
    return [f["check"] for f in report["failures"]]


class SpeedBudgetTest(unittest.TestCase):
    def evaluate(self, root, **kw):
        return sb.evaluate(root, budgets=budgets(**kw.pop("budget_overrides", {})),
                           **kw)

    def test_healthy_fixture_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            report = self.evaluate(make_root(tmp))
            self.assertTrue(report["ok"], report["failures"])
            self.assertEqual(report["measured"]["images"]["img_lazy_pct"], 75.0)
            self.assertEqual(report["measured"]["head"]["font_weight_count"], 13)
            self.assertEqual(report["measured"]["head"]["render_blocking"], 2)

    def test_entry_js_over_budget_fails_named(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_root(tmp, entry_js_bytes=60_000)
            report = self.evaluate(root, budget_overrides={"entry_js_gzip_kb_max": 1.0})
            self.assertIn("entry_js_gzip_over_budget", failure_names(report))

    def test_missing_build_skipped_unless_required(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_root(tmp, build=False)
            self.assertTrue(self.evaluate(root)["ok"])
            report = self.evaluate(root, require_build=True)
            self.assertIn("build_missing", failure_names(report))

    def test_lazy_below_floor_fails_named(self):
        app = '<img src="a.jpg" />\n<img src="b.jpg" />\n' \
              '<img src="c.jpg" loading="lazy" width={1} height={1} />'
        with tempfile.TemporaryDirectory() as tmp:
            report = self.evaluate(make_root(tmp, app=app))
            self.assertIn("img_lazy_below_floor", failure_names(report))
            self.assertIn("img_dimensions_below_floor", failure_names(report))

    def test_extra_font_family_and_weight_fail_named(self):
        index = INDEX_HTML.replace(
            "family=Inter:wght@400;600;700",
            "family=Inter:wght@400;600;700&family=Cairo:wght@400;700")
        with tempfile.TemporaryDirectory() as tmp:
            report = self.evaluate(make_root(tmp, index=index))
            self.assertIn("font_families_over_budget", failure_names(report))
            self.assertIn("font_weights_over_budget", failure_names(report))

    def test_extra_sync_script_fails_named_but_async_does_not(self):
        index = INDEX_HTML.replace(
            "</head>", '<script src="https://x.example/a.js"></script></head>')
        with tempfile.TemporaryDirectory() as tmp:
            report = self.evaluate(make_root(tmp, index=index))
            self.assertIn("render_blocking_over_budget", failure_names(report))
        index_async = INDEX_HTML.replace(
            "</head>", '<script async src="https://x.example/a.js"></script></head>')
        with tempfile.TemporaryDirectory() as tmp:
            self.assertTrue(self.evaluate(make_root(tmp, index=index_async))["ok"])

    def test_missing_preconnect_fails_named(self):
        index = INDEX_HTML.replace(
            '<link rel="preconnect" href="https://res.cloudinary.com" crossorigin />\n', "")
        with tempfile.TemporaryDirectory() as tmp:
            report = self.evaluate(make_root(tmp, index=index))
            self.assertIn("preconnect_missing", failure_names(report))

    def test_missing_cache_rule_fails_named(self):
        with tempfile.TemporaryDirectory() as tmp:
            report = self.evaluate(make_root(tmp, vercel="{}"))
            self.assertIn("cache_header_missing", failure_names(report))

    def test_real_repo_source_checks_pass(self):
        # The guard must pass on the tree it ships with (bundle checks
        # skip when no build exists, so this is safe in a fresh clone).
        report = sb.evaluate(sb.ROOT)
        self.assertTrue(report["ok"], report["failures"])


if __name__ == "__main__":
    unittest.main()
