"""Malformed stored search_terms / registry rows must fail closed.

One corrupt doc must not 500 the admin keyword-evidence report, mint
a fake keyword/country/count, or crash normalization/PII checks.
"""
import keywords as k


def test_non_dict_docs_skipped_not_crash():
    rows = k.internal_search_evidence_rows(
        [{"q": "سيارة", "count": 3, "country_code": "EG"},
         "junk", None, 42, ["x"]])
    assert len(rows) == 1 and rows[0]["count"] == 3
    assert rows[0]["country"] == "EG"


def test_non_list_docs_and_fake_shapes():
    assert k.internal_search_evidence_rows("سيارة") == []
    assert k.internal_search_evidence_rows(None) == []
    assert k.internal_search_evidence_rows(
        [{"q": {"x": 1}, "count": 5}]) == []
    rows = k.internal_search_evidence_rows(
        [{"q": "سيارة", "count": 5, "country_code": ["EG"]}])
    assert rows[0]["country"] is None
    rows = k.internal_search_evidence_rows(
        [{"q": "سيارة", "count": 5, "country_code": "XX" * 50}])
    assert rows[0]["country"] is None


def test_bool_count_and_min_count():
    assert k.internal_search_evidence_rows(
        [{"q": "سيارة", "count": True}]) == []
    assert len(k.internal_search_evidence_rows(
        [{"q": "سيارة", "count": 5}], min_count="abc")) == 1
    assert k.internal_search_evidence_rows(
        [{"q": "سيارة", "count": 0}], min_count=float("nan")) == []


def test_bounds_and_huge_int():
    assert k.internal_search_evidence_rows(
        [{"q": "س" * 100000, "count": 5}]) == []
    rows = k.internal_search_evidence_rows(
        [{"q": "سيارة", "count": 5, "last_seen": "9" * 100000}])
    assert len(rows[0]["last_seen"]) <= 32
    assert k.normalize_keyword(10 ** 5000) == ""
    assert k.normalize_keyword({"x": 1}) == ""
    assert k.looks_like_pii(10 ** 5000) is True
    assert k.looks_like_pii("كامري 2020") is False


def test_registry_guards():
    problems, warnings = k.validate_registry("abc")
    assert problems and warnings == []
    summary = k.registry_summary(None)
    assert summary["rows"] == 0
    summary = k.registry_summary(
        [{"status": ["candidate"], "country": {"x": 1}}])
    assert summary["rows"] == 1
