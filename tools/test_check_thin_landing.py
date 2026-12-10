#!/usr/bin/env python3
"""Tests for the S6 thin-landing pruning audit.

Run: python3 tools/test_check_thin_landing.py
Mutation cases must fail: an audit that cannot fail is decoration.
"""
import os
import sys
import unittest
from datetime import date

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import check_thin_landing as tl  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read(*parts):
    with open(os.path.join(ROOT, *parts), encoding="utf-8") as fh:
        return fh.read()


class RealTreeTest(unittest.TestCase):
    def test_real_tree_passes(self):
        report = tl.run_audit(as_of=date(2026, 12, 10))
        self.assertEqual(report["problems"], [])
        self.assertEqual(len(report["surfaces"]), 15)
        by_type = {row["page_type"]: row for row in report["surfaces"]}
        self.assertEqual(by_type["city-category"]["thresholds"], (8, 3))
        self.assertEqual(
            by_type["market-report-model"]["thresholds"], (20, 5))
        self.assertIsNone(by_type["answer-cheapest"]["sitemap"])
        self.assertEqual(len(report["guides"]), 5)


class SurfaceMutationTest(unittest.TestCase):
    def setUp(self):
        self.server = read("backend", "server.py")
        self.app = read("frontend", "src", "App.js")

    def test_missing_server_route_fails(self):
        broken = self.server.replace(
            '@app.get("/jobs/{sector_key}"', '@app.get("/gone"', 1)
        _, problems, _ = tl.audit_surfaces(broken, self.app, {})
        self.assertTrue(any("jobs-segment" in p for p in problems))

    def test_missing_frontend_route_fails(self):
        broken = self.app.replace(
            'path="/answer/:kind/:slug/:categoryKey"',
            'path="/gone"', 1)
        _, problems, _ = tl.audit_surfaces(self.server, broken, {})
        self.assertTrue(any("answer" in p for p in problems))

    def test_lowered_env_gate_fails_raised_warns(self):
        _, problems, _ = tl.audit_surfaces(
            self.server, self.app, {"SEO_LANDING_MIN_CITY_CATEGORY": "3"})
        self.assertTrue(any("lowers" in p for p in problems))
        _, problems, warnings = tl.audit_surfaces(
            self.server, self.app, {"SEO_LANDING_MIN_CITY_CATEGORY": "12"})
        self.assertEqual(problems, [])
        self.assertTrue(any("raises" in w for w in warnings))
        _, problems, _ = tl.audit_surfaces(
            self.server, self.app, {"SEO_REPORT_MIN_PRICED": "5"})
        self.assertTrue(any("report gate" in p for p in problems))


class SitemapConsistencyTest(unittest.TestCase):
    def setUp(self):
        self.server = read("backend", "server.py")

    def test_real_server_consistent(self):
        problems, _ = tl.audit_sitemap_consistency(self.server)
        self.assertEqual(problems, [])

    def test_ungated_hub_rows_fail(self):
        broken = self.server.replace("_seo.hub_sitemap_rows(",
                                     "_seo.ungated_rows(", 1)
        problems, _ = tl.audit_sitemap_consistency(broken)
        self.assertTrue(any("hub rows" in p for p in problems))

    def test_answer_in_sitemap_fails(self):
        marker = "def _build_static_sitemap_xml"
        broken = self.server.replace(
            marker, marker + "\n    _seo.answer_path('best', 'x', 'cars')",
            1)
        problems, _ = tl.audit_sitemap_consistency(broken)
        self.assertTrue(any("answer" in p for p in problems))


class EditorialTest(unittest.TestCase):
    def test_thin_and_stale_guide_fail(self):
        guides = [{"slug": "thin", "updated": "2020-01-01",
                   "sections": [{"paragraphs": ["قصير"]}],
                   "faqs": []}]
        _, problems, _ = tl.audit_editorial(
            date(2026, 12, 10), guides=guides,
            comparison_updated="2026-12-10")
        self.assertTrue(any("thin editorial" in p for p in problems))
        self.assertTrue(any("still in sitemap" in p for p in problems))


class KeywordTargetTest(unittest.TestCase):
    def test_published_orphan_fails_candidate_planned_warns(self):
        rows = [
            {"status": "published", "keyword_ar": "x",
             "target_page": "/nowhere/at/all", "page_type": "guide"},
            {"status": "candidate", "keyword_ar": "y",
             "target_page": "/category/cars?country_code=SA",
             "page_type": "price-band"},
        ]
        problems, warnings = tl.audit_keyword_targets(rows)
        self.assertTrue(any("keyword orphan" in p for p in problems))
        self.assertTrue(any("planned-page-type" in w for w in warnings))

    def test_target_surface_mapping(self):
        self.assertEqual(tl.target_surface(
            "/city/sa-ruh/model/cars/toyota/camry"), "city-make-model")
        self.assertEqual(tl.target_surface(
            "/city/sa-ruh/jobs/health"), "jobs-city")
        self.assertEqual(tl.target_surface(
            "/category/cars?country_code=SA&sub=x"), "country-category")
        self.assertIsNone(tl.target_surface("/listing/abc"))


class InventoryTest(unittest.TestCase):
    def test_prune_orphan_missing_winner(self):
        inventory = [
            # advertised below gate -> prune
            {"path": "/city/sa-ruh/cars", "page_type": "city-category",
             "count": 3, "sellers": 3, "in_sitemap": True,
             "indexable_claimed": True},
            # gate-clearing, indexable, absent from sitemap -> orphan
            {"path": "/city/sa-jed/cars", "page_type": "city-category",
             "count": 30, "sellers": 9, "in_sitemap": False,
             "indexable_claimed": True},
            # answer page, no sitemap home, no parent -> orphan
            {"path": "/answer/best/sa-ruh/cars",
             "page_type": "answer-best", "count": 20, "sellers": 6,
             "in_sitemap": False, "indexable_claimed": True,
             "has_parent_link": False},
            # thin but correctly held noindex -> no problem
            {"path": "/city/sa-dmm/cars", "page_type": "city-category",
             "count": 2, "sellers": 1, "in_sitemap": False,
             "indexable_claimed": False},
            # winner: >=3x count, >=2x sellers, properly advertised
            {"path": "/category/cars?country_code=SA",
             "page_type": "country-category", "count": 90,
             "sellers": 30, "in_sitemap": True,
             "indexable_claimed": True},
        ]
        summary, problems, _ = tl.classify_inventory(inventory, {})
        self.assertEqual(summary["prune"], ["/city/sa-ruh/cars"])
        self.assertIn("/city/sa-jed/cars",
                      summary["missing_from_sitemap"])
        self.assertEqual(summary["orphans"],
                         ["/answer/best/sa-ruh/cars"])
        self.assertEqual(summary["thin_correctly_held"],
                         ["/city/sa-dmm/cars"])
        self.assertEqual([w["path"] for w in summary["winners"]],
                         ["/category/cars?country_code=SA"])
        self.assertEqual(len(problems), 3)

    def test_unknown_page_type_fails(self):
        summary, problems, _ = tl.classify_inventory(
            [{"path": "/x", "page_type": "district-category",
              "count": 99, "sellers": 9, "in_sitemap": True,
              "indexable_claimed": True}], {})
        self.assertTrue(any("unregistered surface" in p
                            for p in problems))


if __name__ == "__main__":
    unittest.main()


class ClosureAdversarialTest(unittest.TestCase):
    def test_future_editorial_fails(self):
        guides = [{"slug": "g", "updated": "2099-01-01",
                   "sections": [{"paragraphs": ["w " * 300]}] * 3,
                   "faqs": [1, 2]}]
        _, problems, _ = tl.audit_editorial(
            date(2026, 12, 10), guides=guides,
            comparison_updated="2099-01-01")
        self.assertTrue(any("future" in p for p in problems))

    def test_malformed_inventory_fails_named_not_crash(self):
        for inventory in ({"a": 1}, ["x"],
                          [{"path": "/city/x", "page_type": "city",
                            "count": "abc", "sellers": 3}],
                          [{"path": "/city/x", "page_type": "city",
                            "count": 10.9, "sellers": True}]):
            _, problems, _ = tl.classify_inventory(inventory, {})
            self.assertTrue(problems, inventory)

    def test_market_and_answer_targets_resolve(self):
        self.assertEqual(tl.target_surface(
            "/market/cars/toyota/camry"), "market-report-model")
        self.assertEqual(tl.target_surface(
            "/answer/cheapest/sa-ruh/cars"), "answer-cheapest")

    def test_invalid_env_gate_value_fails(self):
        server = read("backend", "server.py")
        app = read("frontend", "src", "App.js")
        _, problems, _ = tl.audit_surfaces(
            server, app, {"SEO_LANDING_MIN_CITY": "0"})
        self.assertTrue(any("not a positive integer" in p
                            for p in problems))
