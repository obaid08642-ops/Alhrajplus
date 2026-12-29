#!/usr/bin/env python3
"""Tests for check_migration_numbers (stdlib only)."""
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from check_migration_numbers import check


def make(directory: Path, *names: str) -> Path:
    for name in names:
        (directory / name).write_text("-- test\n", encoding="utf-8")
    return directory


class MigrationGuardTest(unittest.TestCase):
    def test_unique_numbers_pass_and_report_next(self):
        with tempfile.TemporaryDirectory() as tmp:
            errors, next_free = check(make(Path(tmp), "0001_a.sql", "0002_b.sql"))
            self.assertEqual(errors, [])
            self.assertEqual(next_free, 3)

    def test_frozen_historical_pair_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            errors, next_free = check(make(
                Path(tmp),
                "0050_call_busy_per_user.sql",
                "0050_retention_sweep_indexes.sql",
            ))
            self.assertEqual(errors, [])
            self.assertEqual(next_free, 51)

    def test_new_duplicate_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            errors, _ = check(make(Path(tmp), "0051_a.sql", "0051_b.sql"))
            self.assertEqual(len(errors), 1)
            self.assertIn("0051", errors[0])

    def test_third_file_on_frozen_prefix_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            errors, _ = check(make(
                Path(tmp),
                "0050_call_busy_per_user.sql",
                "0050_retention_sweep_indexes.sql",
                "0050_sneaky.sql",
            ))
            self.assertEqual(len(errors), 1)

    def test_malformed_name_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            errors, _ = check(make(Path(tmp), "51_bad.sql", "0052-Other.sql"))
            self.assertEqual(len(errors), 2)


if __name__ == "__main__":
    unittest.main()
