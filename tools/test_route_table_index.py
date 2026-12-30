#!/usr/bin/env python3
"""U-101 index tests: no orphan route/table; new unclassified fails."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import route_table_index as rti


class ClassifyTest(unittest.TestCase):
    def test_new_route_without_owner_is_orphan(self):
        self.assertIsNone(rti.classify_route("/api/brand-new-surface/x"))
        self.assertIsNotNone(rti.classify_route("/api/listings/{}"))

    def test_new_table_without_owner_is_orphan(self):
        self.assertIsNone(rti.classify_table("zzz_unknown_thing"))
        cls = rti.classify_table("coins_ledger")
        self.assertEqual(cls[2], "ledger")  # earned coins retained

    def test_real_index_has_no_orphans(self):
        index, errors = rti.build_index()
        self.assertEqual(errors, [])
        self.assertGreater(index["counts"]["routes"], 500)
        self.assertGreater(index["counts"]["tables"], 100)
        for row in index["routes"]:
            self.assertTrue(row["item"].startswith("U-"), row)
            self.assertTrue(row["owner"], row)
        for row in index["tables"]:
            self.assertIn(row["retention"],
                          {"account", "content", "ledger", "audit",
                           "security", "operational", "reference"}, row)


if __name__ == "__main__":
    unittest.main()
