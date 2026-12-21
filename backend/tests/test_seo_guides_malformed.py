"""Malformed seo_guides inputs must fail closed, not crash or
mint guide paths / word counts from non-string shapes."""
import math
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import seo_guides as g  # noqa: E402

BAD_KEYS = [None, True, False, 123, 1.5, math.nan, math.inf,
            {"slug": "car-inspection"}, ["car-inspection"],
            b"car-inspection", 10 ** 5000]


def test_non_string_slug_category_path_fail_closed():
    for bad in BAD_KEYS:
        assert g.guide_by_slug(bad) is None
        assert g.guides_for_category(bad) == []
        assert g.guide_path(bad) == "/guides/"


def test_healthy_lookup_unchanged():
    assert g.guide_by_slug(" CAR-INSPECTION ")["slug"] == "car-inspection"
    assert g.guide_by_slug("nope") is None
    assert [x["slug"] for x in g.guides_for_category("Cars")] == [
        "car-inspection", "car-ownership-transfer"]
    assert g.guides_for_category("") == []
    assert g.guide_path("car-inspection") == "/guides/car-inspection"
    assert g.guide_path("") == "/guides/"


def test_word_count_non_dict_and_missing_keys():
    for bad in [None, True, 123, 1.5, math.nan, "x", ["x"]]:
        assert g.guide_word_count(bad) == 0
    assert g.guide_word_count({}) == 0


def test_word_count_malformed_fields_not_counted_or_crash():
    guide = {
        "title_ar": 123, "description_ar": None,
        "sections": [
            "not-a-dict",
            {"heading": True, "paragraphs": "two words",
             "bullets": "a b"},
            {"heading": "one two", "paragraphs": ["three", 4, None],
             "bullets": ("four five",)},
        ],
        "steps": ["ab", ("six", "seven eight"), ("nine", 10),
                  ("a", "b", "c")],
        "faqs": None,
    }
    # one two + three + four five + six + seven eight + nine = 9
    assert g.guide_word_count(guide) == 9
    assert g.guide_word_count({"sections": "abc", "steps": "ab",
                               "faqs": ["ab"]}) == 0


def test_healthy_word_counts_unchanged():
    assert {x["slug"]: g.guide_word_count(x) for x in g.GUIDES} == {
        "car-inspection": 929,
        "car-ownership-transfer": 847,
        "renting-safely": 585,
        "phone-buying-safety": 692,
        "job-safety": 580,
    }
