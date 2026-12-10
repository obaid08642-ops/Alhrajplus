#!/usr/bin/env python3
"""Unit tests for the wiring guard matching rules (Phase 7 closure).

Run: python3 -m unittest tools.test_check_wiring
     python3 tools/test_check_wiring.py

The deliberately-broken-call cases are the point: each one passed the
first version of the guard (any segment filled a {} param, literal
census ignored HTTP method) and must now be reported broken/unwired.
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_wiring as cw

ROUTES = {
    ("GET", "/api/listings/{}"),
    ("GET", "/api/listings/stories"),
    ("GET", "/api/listings/by-slug/{}"),
    ("POST", "/api/listings/{}offers"),
    ("POST", "/api/shares/{}/open"),
    ("GET", "/api/auth/google/start"),
    ("GET", "/api/auth/x/start"),
    ("GET", "/api/meta/catalog/{}"),
    ("GET", "/api/users/me/verification"),
}
ENUMS = {("GET", "/api/meta/catalog/{}"): {"cars", "phones"}}


class BrokenCallTest(unittest.TestCase):
    def assertBroken(self, call):
        self.assertFalse(cw.matches(call, ROUTES, ENUMS),
                         f"{call} must be reported broken")

    def assertWired(self, call):
        self.assertTrue(cw.matches(call, ROUTES, ENUMS),
                        f"{call} must match a route")

    def test_literal_action_segment_does_not_fill_param(self):
        # POST /shares/open: "open" is an action word, not a share id.
        self.assertBroken(("POST", "/api/shares/open"))
        self.assertBroken(("POST", "/api/shares/open/open"))
        self.assertBroken(("GET", "/api/listings/pause"))

    def test_known_literal_does_not_wire_param_sibling(self):
        # /listings/stories is its own route; it must not also count
        # as wiring GET /listings/{}.
        self.assertWired(("GET", "/api/listings/stories"))
        self.assertFalse(cw.matches(
            ("GET", "/api/listings/stories"),
            {("GET", "/api/listings/{}")}, ENUMS, ROUTES))
        self.assertFalse(cw.matches(
            ("GET", "/api/listings/stories"),
            {("GET", "/api/listings/{}")}, ENUMS, ROUTES))

    def test_id_like_segments_fill_param(self):
        self.assertWired(("GET", "/api/listings/123456"))
        self.assertWired(
            ("GET", "/api/listings/9f2c1a4b-1234-4abc-9def-0123456789ab"))
        self.assertWired(("GET", "/api/listings/iphone-15-pro"))
        self.assertWired(("POST", "/api/shares/{}/open"))
        self.assertWired(("GET", "/api/listings/{}"))

    def test_pure_word_slug_is_not_id_like(self):
        self.assertFalse(cw.is_id_like("stories"))
        self.assertFalse(cw.is_id_like("mine"))
        self.assertTrue(cw.is_id_like("sa-riyadh-2"))
        self.assertTrue(cw.is_id_like("42"))

    def test_enum_param_values(self):
        self.assertWired(("GET", "/api/meta/catalog/cars"))
        self.assertBroken(("GET", "/api/meta/catalog/carz"))
        self.assertWired(("GET", "/api/meta/catalog/{}"))

    def test_template_dispatch_requires_exact_other_segments(self):
        # OAuth provider dispatch wires the literal start routes.
        self.assertWired(("GET", "/api/auth/{}/start"))
        # But a template elsewhere must not mask by-slug.
        self.assertFalse(cw.matches(
            ("GET", "/api/listings/{}offers"),
            {("GET", "/api/listings/by-slug/{}")}, ENUMS, ROUTES))
        self.assertFalse(cw.matches(
            ("POST", "/api/listings/{}offers"),
            {("GET", "/api/listings/by-slug/{}")}, ENUMS, ROUTES))

    def test_method_must_match(self):
        self.assertBroken(("DELETE", "/api/users/me/verification"))
        self.assertWired(("GET", "/api/users/me/verification"))


class CensusTest(unittest.TestCase):
    def test_real_census_has_no_broken_calls(self):
        routes, calls, broken, unwired = cw.census()
        self.assertEqual(broken, [])
        self.assertGreater(len(routes), 300)
        # The two routes wired in Phase 7 closure stay wired.
        self.assertNotIn(("GET", "/api/users/me/verification"), unwired)
        self.assertNotIn(("POST", "/api/shares/{}/open"), unwired)


if __name__ == "__main__":
    unittest.main()
