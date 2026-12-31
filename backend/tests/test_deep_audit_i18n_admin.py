import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from dialect_ar import dialectize
from market_gap import score_gaps

def test_egypt_no_gulf_leakage():
    assert dialectize("رقم الجوال", "EG") == "رقم الموبايل"
    assert dialectize("على السوم", "EG") == "قابل للتفاوض"
    assert dialectize("الممشى (كم)", "EG") == "العداد (كم)"
    assert dialectize("مشكلة في القير", "EG") == "مشكلة في الفتيس"
    assert dialectize("سياكل ودبابات ووانيت", "EG") == "دراجات (عجل) وموتوسيكلات وبيك أب / ربع نقل"
    assert "جوال" not in dialectize("جوالات وجوالك والجوال", "EG")

def test_gulf_no_egyptian_leakage():
    assert dialectize("بيانات الموبايل", "SA") == "بيانات الجوال"
    assert dialectize("فابريكا وكاوتش وفتيس", "KW") == "وكالة وكفرات وقير"
    assert dialectize("دلوقتي عايز كده", "AE") == "الحين أبغي كذا"  # عايز is first person
    assert "موبايل" not in dialectize("موبايلات", "QA")

def test_per_country_gulf_words_and_punctuation():
    # Owner 2026-12-31: each Gulf market its own words; AE keeps
    # موبايل locally, KW/QA/BH/OM say هاتف, OM says تو for now.
    assert dialectize("هل تريد جوال الآن،", "SA") == "تبغى جوال الحين،"
    assert dialectize("هل تريد جوال الآن،", "AE") == "تبغي موبايل الحين،"
    assert dialectize("هل تريد جوال الآن،", "KW") == "تبي هاتف الحين،"
    assert dialectize("هل تريد جوال الآن،", "OM") == "تريد هاتف تو،"
    assert dialectize("ابحث عن سيارة الآن،", "EG") == "دوّر على عربية دلوقتي،"
    assert dialectize("اللغة العربية", "EG") == "اللغة العربية"

def test_brand_and_substrings_and_unknown_country():
    assert dialectize("شاري — رقم الجوال", "EG") == "شاري — رقم الموبايل"
    assert dialectize("رسوم التأكيد", "EG") == "رسوم التأكيد"  # سوم inside رسوم never converts
    assert dialectize("رقم الجوال", "XX") == "رقم الجوال"    # never guess
    assert dialectize("رقم الجوال", "") == "رقم الجوال"
    assert dialectize(None, "EG") is None

def test_market_gap_ranking_suppression_actions():
    demand = [
        {"country_code": "EG", "category": "cars", "city": "القاهرة",
         "zero_searches": 40, "buy_requests": 10},
        {"country_code": "SA", "category": "phones", "city": "الرياض",
         "zero_searches": 90, "buy_requests": 0},
        {"country_code": "SA", "category": "kids", "city": "",
         "zero_searches": 2, "buy_requests": 0},          # suppressed
        {"country_code": "EG", "category": "cars", "city": "الجيزة",
         "zero_searches": "bad", "buy_requests": True},    # junk -> 0
    ]
    supply = [{"country_code": "SA", "category": "phones",
               "city": "الرياض", "active_listings": 500}]
    rows = score_gaps(demand, supply)
    assert [r["category"] for r in rows] == ["cars", "phones"]
    assert rows[0]["action"] == "seed_supply" and rows[0]["demand"] == 70
    assert rows[1]["action"] == "fix_synonyms"
    assert score_gaps([], []) == []
