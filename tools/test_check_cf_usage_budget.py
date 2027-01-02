#!/usr/bin/env python3
"""Tests for tools/check_cf_usage_budget.py (infra audit 2027-01-02)."""
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from check_cf_usage_budget import check, cron_per_day  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]


class CronPerDay(unittest.TestCase):
    def test_shapes(self):
        self.assertEqual(cron_per_day("* * * * *"), 1440)
        self.assertEqual(cron_per_day("*/5 * * * *"), 288)
        self.assertEqual(cron_per_day("0 * * * *"), 24)
        self.assertEqual(cron_per_day("0 3 * * *"), 1)

    def test_unpriced_shape_raises(self):
        with self.assertRaises(ValueError):
            cron_per_day("0 3 * * 1")


class RepoConfig(unittest.TestCase):
    def test_current_tree_within_budget(self):
        report = check(ROOT)
        self.assertEqual(report["failures"], [])
        self.assertEqual(report["cron_invocations_per_day"], 1465)
        self.assertEqual(report["staging_crons"], [])
        self.assertEqual(report["public_files_not_excluded"], [])

    def _copy_tree(self, tmp: Path) -> Path:
        (tmp / "workers").mkdir(parents=True)
        shutil.copy(ROOT / "workers" / "wrangler.toml",
                    tmp / "workers" / "wrangler.toml")
        shutil.copytree(ROOT / "frontend" / "public",
                        tmp / "frontend" / "public")
        return tmp

    def test_staging_cron_regression_fails(self):
        with tempfile.TemporaryDirectory() as td:
            root = self._copy_tree(Path(td))
            p = root / "workers" / "wrangler.toml"
            p.write_text(p.read_text().replace(
                "[env.staging.triggers]\ncrons = []",
                '[env.staging.triggers]\ncrons = ["* * * * *"]'))
            failures = check(root)["failures"]
            self.assertTrue(any(f.startswith("staging_cron_attached")
                                for f in failures), failures)

    def test_unexcluded_public_file_fails(self):
        with tempfile.TemporaryDirectory() as td:
            root = self._copy_tree(Path(td))
            (root / "frontend" / "public" / "new-banner.png").write_bytes(b"x")
            failures = check(root)["failures"]
            self.assertTrue(any(f.startswith("public_file_not_excluded")
                                for f in failures), failures)

    def test_extra_cron_regression_fails(self):
        # The daily 03:00 tick is required (day-scale tier); any
        # trigger beyond minute+hourly+daily breaks the floor.
        with tempfile.TemporaryDirectory() as td:
            root = self._copy_tree(Path(td))
            p = root / "workers" / "wrangler.toml"
            p.write_text(p.read_text().replace(
                'crons = ["* * * * *", "0 * * * *", "0 3 * * *"]',
                'crons = ["* * * * *", "0 * * * *", "0 3 * * *", "30 3 * * *"]'))
            report = check(root)
            self.assertEqual(report["cron_invocations_per_day"], 1466)
            self.assertTrue(any(f.startswith("cron_floor_over_budget")
                                for f in report["failures"]))

    def test_routes_json_shape(self):
        routes = json.loads((ROOT / "frontend" / "public" / "_routes.json")
                            .read_text())
        self.assertEqual(routes["include"], ["/*"])
        self.assertIn("/asset-manifest.json", routes["exclude"])
        self.assertNotIn("/index.html", routes["exclude"])


if __name__ == "__main__":
    unittest.main()
