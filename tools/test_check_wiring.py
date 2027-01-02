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


class HelperShapeTest(unittest.TestCase):
    # final-routes: real helper shapes dispatching through api.*
    def test_helper_call_regexes(self):
        self.assertEqual(
            cw.HELPER_CALL_RE.findall('reqOf("post", `/voice/calls/${id}/signal`)'),
            [("post", "/voice/calls/${id}/signal", "")])
        self.assertEqual(
            cw.HELPER_CALL_RE.findall('apiCall("delete", "/x")'),
            [("delete", "", "/x")])
        self.assertEqual(
            cw.GET_HELPER_RE.findall('apiGet("/users/me/price-drop-schedules")'),
            [("", "/users/me/price-drop-schedules")])
        self.assertEqual(
            cw.DESCRIPTOR_RE.findall('{method: "post", path: `/chat/x`}'),
            [("post", "/chat/x", "")])
        self.assertEqual(
            cw.ENDPOINT_PROP_RE.findall(
                '<DiscoverySection endpoint="/discovery/listings" />'),
            ["/discovery/listings"])


class CensusTest(unittest.TestCase):
    def test_real_census_workers_only_known_broken(self):
        # S24/U-065: census is Workers (production), not Python.
        paths, calls, broken, unwired = cw.census()
        self.assertGreater(len(paths), 500)
        self.assertGreater(len(calls), 400)
        # Zero broken client calls: the snapchat/x callback POSTs are
        # served by social-auth.mjs (in the census since the .mjs
        # dispatch fix); anything breaking must fail here and in the
        # guard.
        self.assertEqual(broken, [])
        self.assertNotIn("/api/debug/db-check", paths)  # S24 removed
        self.assertNotIn("/api/debug/listings-raw", paths)
        # final-routes: census must not invent gate/prefix/actor-label
        # or generic-action routes; literal siblings stay.
        for phantom in ("/api/chat", "/api/auctions", "/api/voice",
                        "/api/admin/controls", "/api/admin/kyc",
                        "/api/admin/listing-questions", "/api/ws",
                        "/api/ws/auctions", "/api/barter/{}",
                        "/api/chat/messages",
                        "/api/auctions/{}/room/{}",
                        "/api/voice/calls/{}/{}"):
            self.assertNotIn(phantom, paths, phantom)
        for real in ("/api/ws/chat", "/api/ws/auctions/{}",
                     "/api/admin/controls/{}",
                     "/api/admin/banned-words",
                     "/api/admin/banned-words/{}",
                     "/api/discovery/listings"):
            self.assertIn(real, paths, real)
        # Every unwired route is allowlisted with a non-generic reason.
        # 68 since post-#747: /api/notifications/unread-count (kept for
        # already-shipped clients) and /api/seo/public-settings
        # (Pages middleware consumer) joined the 66.
        self.assertEqual(len(unwired), 68)


if __name__ == "__main__":
    unittest.main()
