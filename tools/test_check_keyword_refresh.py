#!/usr/bin/env python3
"""Tests for the S6 keyword/cluster refresh checker.

Run: python3 tools/test_check_keyword_refresh.py
"""
import os
import sys
import unittest
from datetime import date

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import check_keyword_refresh as kr  # noqa: E402


def row(**overrides):
    base = {"keyword_ar": "سيارات للبيع", "keyword_en": None,
            "country": "SA", "category_key": "cars",
            "subcategory_key": None, "city": None,
            "intent": "transactional",
            "evidence_class": "autocomplete",
            "evidence_source": "test", "evidence_date": "2026-12-10",
            "target_page": "/category/cars?country_code=SA",
            "status": "candidate", "dialect_of": None,
            "page_type": "country-category", "dialect": None}
    base.update(overrides)
    return base


def no_validate(rows):
    return [], []


class RefreshTest(unittest.TestCase):
    def test_real_registry_passes_at_baseline(self):
        import keywords as kw
        report = kr.refresh_report(kw.load_registry(),
                                   date(2026, 12, 10))
        self.assertEqual(report["problems"], [])
        self.assertEqual(report["generated_pending"]["count"], 2418)
        self.assertEqual(report["cannibalization_queue"]["warnings"], 15)
        self.assertEqual(report["evidence"]["dated_rows"], 202)
        self.assertTrue(any("no approved/published" in w
                            for w in report["warnings"]))

    def test_stale_candidate_warns_stale_published_fails(self):
        rows = [row(evidence_date="2025-01-01"),
                row(keyword_ar="أخرى", status="published",
                    evidence_date="2025-01-01")]
        report = kr.refresh_report(rows, date(2026, 12, 10),
                                   validate=no_validate)
        self.assertTrue(any("stale evidence refresh queue" in w
                            for w in report["warnings"]))
        self.assertTrue(any("stale published evidence" in p
                            for p in report["problems"]))
        self.assertEqual(report["evidence"]["stale_rows"], 2)
        self.assertEqual(report["clusters"]["cars"]["stale"], 2)

    def test_future_evidence_fails(self):
        report = kr.refresh_report(
            [row(evidence_date="2999-01-01")], date(2026, 12, 10),
            validate=no_validate)
        self.assertTrue(any("future evidence_date" in p
                            for p in report["problems"]))

    def test_generated_pending_ratchet_and_ageing(self):
        rows = [row(evidence_class="generated-pending",
                    evidence_date=None, evidence_source="seed")
                for _ in range(3)]
        report = kr.refresh_report(
            rows, date(2027, 6, 1), validate=no_validate,
            max_generated_pending=2)
        self.assertTrue(any("backlog grew" in p
                            for p in report["problems"]))
        self.assertTrue(any("ageing" in w for w in report["warnings"]))
        strict = kr.refresh_report(
            rows, date(2027, 6, 1), validate=no_validate,
            max_generated_pending=10, strict_ageing=True)
        self.assertTrue(any("ageing" in p for p in strict["problems"]))

    def test_cannibalization_queue_ratchet(self):
        def validate(rows):
            return [], ["collision"] * 35
        report = kr.refresh_report([row()], date(2026, 12, 10),
                                   validate=validate)
        self.assertTrue(any("queue grew" in p
                            for p in report["problems"]))

    def test_registry_problems_surface(self):
        def validate(rows):
            return ["cannibalization among published"], []
        report = kr.refresh_report([row()], date(2026, 12, 10),
                                   validate=validate)
        self.assertTrue(any("registry:" in p
                            for p in report["problems"]))


if __name__ == "__main__":
    unittest.main()


class ClosureAdversarialTest(unittest.TestCase):
    def test_ratchet_raise_by_flag_fails(self):
        report = kr.refresh_report(
            [row()], date(2026, 12, 10), validate=no_validate,
            max_generated_pending=10 ** 9,
            max_cannibalization=10 ** 9, stale_days=9999)
        self.assertTrue(any("ratchet" in p
                            for p in report["problems"]))

    def test_garbage_date_suffix_not_dated_evidence(self):
        report = kr.refresh_report(
            [row(evidence_date="2026-12-10garbage")],
            date(2026, 12, 10), validate=no_validate)
        self.assertTrue(any("unparseable" in p
                            for p in report["problems"]))
        self.assertEqual(report["evidence"]["dated_rows"], 0)

    def test_none_status_row_does_not_crash(self):
        report = kr.refresh_report(
            [row(status=None, evidence_class=None,
                 category_key=None), row()],
            date(2026, 12, 10), validate=no_validate)
        self.assertEqual(report["rows"], 2)
