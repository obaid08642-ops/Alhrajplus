#!/usr/bin/env python3
"""Wiring-guard tests: Workers-only routes are wired, absent routes fail.

Run: python3 -m unittest scripts.test_audit_api_parity
     (or python3 scripts/test_audit_api_parity.py)
"""
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import audit_api_parity as guard


def make_root(tmp, web_js, workers_ts, contract_paths=()):
    root = Path(tmp)
    (root / "frontend" / "src").mkdir(parents=True)
    (root / "mobile" / "src").mkdir(parents=True)
    (root / "workers" / "src").mkdir(parents=True)
    (root / "workers" / "contracts").mkdir(parents=True)
    (root / "frontend" / "src" / "app.js").write_text(web_js)
    (root / "workers" / "src" / "routes.ts").write_text(workers_ts)
    (root / "workers" / "contracts" / "backend-routes.json").write_text(
        json.dumps({"routes": [{"method": "GET", "path": p}
                               for p in contract_paths]}))
    return root


class WiringGuardTest(unittest.TestCase):
    def test_workers_only_route_is_wired(self):
        # The original false positive: exists in Workers, not in the
        # retired Python inventory.
        with tempfile.TemporaryDirectory() as tmp:
            root = make_root(
                tmp,
                "api.get(`/chat/search?q=${encodeURIComponent(q)}`);"
                "api.post(`/auth/request-account-deletion`);",
                "if (pathname === '/api/chat/search') return search();"
                "const R = ['POST /api/auth/request-account-deletion'];",
            )
            r = guard.audit(root)
            self.assertEqual(r["web_missing"], [])

    def test_absent_route_is_missing_and_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_root(
                tmp,
                "api.get(`/no-such-thing/${encodeURIComponent(id)}`);",
                "if (pathname === '/api/chat/search') return search();",
            )
            r = guard.audit(root)
            self.assertEqual(r["web_missing"], ["/api/no-such-thing/{id}"])
            self.assertEqual(guard.main(["--root", str(root)]), 1)
            self.assertEqual(
                guard.main(["--root", str(root), "--report-only"]), 0)

    def test_contract_and_segment_action_routes_are_wired(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_root(
                tmp,
                "api.get(`/chat/conversations/${id}/pinned`);"
                "api.get(`/listings`);",
                "const fields = ['muted', 'pinned'];",
                contract_paths=["/api/chat/conversations/{convo_id}",
                                "/api/listings"],
            )
            r = guard.audit(root)
            self.assertEqual(r["web_missing"], [])

    def test_relative_regex_and_child_route_are_wired(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_root(
                tmp,
                "api.post(`/admin/users/${id}/erase`);"
                "api.get(`/voice/calls/${id}`);",
                "const m = p.match(/^users\\/([^/]+)\\/erase$/);",
                contract_paths=["/api/voice/calls/{call_id}/signals"],
            )
            r = guard.audit(root)
            self.assertEqual(r["web_missing"], [])

    def test_relative_equality_dispatch_is_wired(self):
        # phase5-admin strips /api/admin/ into p, then dispatches by
        # equality on the multi-segment tail.
        with tempfile.TemporaryDirectory() as tmp:
            root = make_root(
                tmp,
                "api.get(`/admin/fraud/link-reviews`);"
                "api.get(`/admin/ghost/route`);",
                "if (p === 'fraud/link-reviews') return list();"
                "if (mime === 'image/png') return img();",
            )
            r = guard.audit(root)
            self.assertEqual(r["web_missing"], ["/api/admin/ghost/route"])

    def test_comment_literal_does_not_wire_a_route(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_root(
                tmp,
                "api.get(`/ghost/route`);",
                "// planned: '/api/ghost/route'\nconst x = 1;",
            )
            r = guard.audit(root)
            self.assertEqual(r["web_missing"], ["/api/ghost/route"])


if __name__ == "__main__":
    unittest.main()
