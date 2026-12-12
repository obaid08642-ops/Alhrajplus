"""Phase 4 slice 4J-1 — jobs taxonomy rebuild.

- subcategories are 22 professional sectors (incl. trades/crafts);
  intent is post_type offer/seeker with field variants per intent
- dedupes: nationality_required merged, remote single source
  (workplace_type), negotiable removed from jobs, industry derived
  from sector
- new fields: vacancies, employer_type, expected salary, notice/
  available-from, licenses, skills tags, kafala transfer, salary
  currency/period/mode
- migration: legacy job_offer/job_seeker -> sector via industry +
  intent preserved, idempotent
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import taxonomy as tax
import taxonomy_validation as tv
import migrate_taxonomy as mig

JOBS = tax.get_category("jobs")
SECTORS = [s["key"] for s in JOBS["subcategories"]]
FIELDS = {f["key"]: f for f in JOBS["fields"]}
BASE = {"job_title": "محاسب", "experience": "3_5",
        "employment_type": "full_time", "workplace_type": "on_site"}


def test_sectors_replace_intent_subcategories():
    assert len(SECTORS) == 22
    assert "job_offer" not in SECTORS and "job_seeker" not in SECTORS
    for sector in ("technicians_crafts", "drivers_logistics",
                   "medical_healthcare", "accounting_finance",
                   "it_software", "security_guards", "domestic_care",
                   "general_jobs"):
        assert sector in SECTORS
    # every sector maps to a legacy industry and back-ish (migration)
    assert set(tax.JOB_SECTOR_TO_INDUSTRY) == set(SECTORS)
    assert tax.validate_taxonomy() == []


def test_intent_variants():
    offer_only = {"company_name", "company_size", "vacancies",
                  "application_deadline", "cv_required", "benefits",
                  "employer_type", "salary_min", "salary_max",
                  "salary_mode", "salary_includes", "urgent_hiring",
                  "start_date", "gender_preference",
                  "nationality_preference", "saudization"}
    seeker_only = {"expected_salary_min", "expected_salary_max",
                   "notice_period", "available_from", "portfolio_url"}
    for key in offer_only:
        assert FIELDS[key]["visible_when"] == {
            "field": "post_type", "in": ["offer"]}, key
    for key in seeker_only:
        assert FIELDS[key]["visible_when"] == {
            "field": "post_type", "in": ["seeker"]}, key
    # create rejects wrong-intent fields; edit strips them
    out, errors = tv.validate_custom_fields(
        "jobs", "accounting_finance",
        {**BASE, "post_type": "seeker", "company_name": "شركة",
         "application_deadline": "2027-01-01", "cv_required": True},
        enforce_required=True, country="SA")
    assert len(errors) == 3 and "company_name" not in out
    out, errors = tv.validate_custom_fields(
        "jobs", "accounting_finance",
        {**BASE, "post_type": "offer", "salary_min": 5000,
         "expected_salary_min": 5000,
         "notice_period": "one_month"},
        enforce_required=True, country="SA")
    assert len(errors) == 2
    out, errors = tv.validate_custom_fields(
        "jobs", "accounting_finance",
        {**BASE, "post_type": "seeker", "company_name": "شركة"},
        edit=True, country="SA")
    assert errors == [] and "company_name" not in out
    # right-intent payloads pass with required enforcement
    out, errors = tv.validate_custom_fields(
        "jobs", "accounting_finance",
        {**BASE, "post_type": "offer", "company_name": "شركة",
         "salary_min": 5000,
         "vacancies": 2, "employer_type": "company"},
        enforce_required=True, country="SA")
    assert errors == [] and out["vacancies"] == 2
    out, errors = tv.validate_custom_fields(
        "jobs", "accounting_finance",
        {**BASE, "post_type": "seeker", "expected_salary_min": 6000,
         "notice_period": "immediate", "available_from": "2027-01-01"},
        enforce_required=True, country="EG")
    assert errors == [] and out["expected_salary_min"] == 6000


def test_dedupes_and_new_fields():
    assert "negotiable" not in FIELDS
    assert "nationality_required" not in FIELDS
    assert "remote_allowed" not in FIELDS
    assert "visa_status" not in FIELDS
    employment = {o["key"] for o in FIELDS["employment_type"]["options"]}
    assert "remote" not in employment and "temporary" in employment
    workplace = {o["key"] for o in FIELDS["workplace_type"]["options"]}
    assert workplace == {"on_site", "remote", "hybrid", "field_based"}
    assert FIELDS["workplace_type"]["required"]
    for key in ("vacancies", "employer_type", "expected_salary_min",
                "notice_period", "licenses", "transferable_iqama",
                "salary_currency", "salary_mode", "salary_includes",
                "skills", "skills_other", "english_level"):
        assert key in FIELDS, key
    assert FIELDS["transferable_iqama"]["countries"] == tax.GULF_COUNTRIES
    assert FIELDS["skills"]["type"] == "multi"
    assert FIELDS["skills"]["filterable"]
    assert len(FIELDS["skills"]["options"]) >= 50
    periods = {o["key"] for o in FIELDS["salary_period"]["options"]}
    assert {"monthly", "annual", "weekly", "daily", "hourly"} <= periods
    currencies = {o["key"] for o in FIELDS["salary_currency"]["options"]}
    assert {"SAR", "AED", "KWD", "QAR", "BHD", "OMR", "EGP"} <= currencies
    modes = {o["key"] for o in FIELDS["salary_mode"]["options"]}
    assert modes == {"disclosed", "after_interview", "negotiable"}


def test_industry_derived_from_sector():
    out, errors = tv.validate_custom_fields(
        "jobs", "medical_healthcare",
        {**BASE, "post_type": "offer", "salary_min": 5000,
         "industry": "it"},
        enforce_required=True, country="SA")
    assert errors == [] and out["industry"] == "healthcare"
    assert FIELDS["industry"]["derive_from"] == "subcategory"


def test_salary_disclosure_wins_over_after_interview():
    out, errors = tv.validate_custom_fields(
        "jobs", "sales_retail",
        {**BASE, "post_type": "offer", "salary_mode": "after_interview",
         "salary_min": 5000, "salary_max": 7000},
        enforce_required=True, country="EG")
    # No-fee rule: disclosed salary is mandatory for offers;
    # numbers are kept and the mode normalizes to disclosed.
    assert errors == []
    assert out["salary_min"] == 5000 and out["salary_max"] == 7000
    assert out["salary_mode"] == "disclosed"
    _out, errors = tv.validate_custom_fields(
        "jobs", "sales_retail",
        {**BASE, "post_type": "offer",
         "salary_mode": "after_interview"},
        enforce_required=True, country="EG")
    assert any("salary_min" in e for e in errors)


def test_skills_tags_normalized_and_capped():
    out, errors = tv.validate_custom_fields(
        "jobs", "it_software",
        {**BASE, "post_type": "seeker",
         "skills": "Excel, برمجة، مهارة خاصة, Excel"},
        enforce_required=True, country="EG")
    assert errors == []
    assert out["skills"] == ["excel", "programming"]
    assert out["skills_other"] == "مهارة خاصة"
    many = ", ".join(f"مهارة{i}" for i in range(9))
    _out, errors = tv.validate_custom_fields(
        "jobs", "it_software",
        {**BASE, "post_type": "seeker", "skills": many},
        enforce_required=True, country="EG")
    assert any("8" in e for e in errors)


def test_legacy_payloads_still_validate():
    # Old clients: intent subcategory + old field keys/values.
    out, errors = tv.validate_custom_fields(
        "jobs", "job_offer",
        {**BASE, "post_type": "offer", "remote_allowed": "yes",
         "visa_status": "transfer", "negotiable": True,
         "nationality_required": "مصري", "industry": "healthcare"},
        country="SA")
    assert errors == []
    assert out["workplace_type"] == "on_site"  # explicit value wins
    assert out["transferable_iqama"] == "transferable"
    assert out["nationality_preference"] == "مصري"
    assert "negotiable" not in out and "remote_allowed" not in out
    # employment_type=remote becomes workplace, employment re-asked
    out, errors = tv.validate_custom_fields(
        "jobs", "drivers_logistics",
        {**BASE, "post_type": "offer", "employment_type": "remote",
         "workplace_type": None},
        country="SA")
    assert out["workplace_type"] == "remote"
    assert "employment_type" not in out


def test_migration_sector_via_industry_and_intent():
    doc = {"category": "jobs", "subcategory": "job_seeker",
           "custom_fields": {"industry": "تقنية المعلومات",
                             "salary_min": 7000,
                             "skills": "Excel, تواصل, مهارة خاصة",
                             "remote_allowed": "yes",
                             "visa_status": "transfer", "negotiable": True,
                             "nationality_required": "مصري"}}
    new, changed = mig.transform_listing(doc)
    assert changed
    assert new["subcategory"] == "it_software"
    cf = new["custom_fields"]
    assert cf["post_type"] == "seeker"
    assert cf["expected_salary_min"] == 7000 and "salary_min" not in cf
    assert cf["skills"] == ["excel", "communication"]
    assert cf["skills_other"] == "مهارة خاصة"
    assert cf["workplace_type"] == "remote"
    assert cf["transferable_iqama"] == "transferable"
    assert cf["nationality_preference"] == "مصري"
    assert "negotiable" not in cf
    assert new["custom_fields_legacy"] == doc["custom_fields"]
    # idempotent
    again, changed_again = mig.transform_listing(new)
    assert not changed_again and again == new
    # no industry -> general sector, intent preserved
    new, _ = mig.transform_listing(
        {"category": "jobs", "subcategory": "job_offer",
         "custom_fields": {"job_title": "سائق"}})
    assert new["subcategory"] == "general_jobs"
    assert new["custom_fields"]["post_type"] == "offer"
    # saved search
    new, _ = mig.transform_saved_search(
        {"category": "jobs", "subcategory": "job_offer",
         "custom_fields": {"industry": "healthcare"}})
    assert new["subcategory"] == "medical_healthcare"
    assert new["custom_fields"]["post_type"] == "offer"
    # dual-read: legacy subs resolve, general matches legacy stored values
    assert tax.resolve_subcategory("jobs", "job_offer") == (
        "jobs", "general_jobs", {"post_type": "offer"})
    assert set(tv.subcategory_match_values("jobs", "general_jobs")) >= {
        "general_jobs", "job_offer", "job_seeker"}


def test_labels_six_languages_and_dialect():
    for s in JOBS["subcategories"]:
        assert set(s["labels"]) == set(tax.LANGS)
        assert all(s["labels"].values())
    for f in JOBS["fields"]:
        assert set(f["labels"]) == set(tax.LANGS), f["key"]
        for o in f.get("options") or []:
            assert set(o["labels"]) == set(tax.LANGS), (f["key"], o["key"])
            assert all(o["labels"].values()), (f["key"], o["key"])
    # dialect: EG مرتب / صنايعية, Gulf generic راتب
    salary_min = FIELDS["salary_min"]
    assert tax.ar_label(salary_min, "EG") == "المرتب من"
    assert tax.ar_label(salary_min, "SA") == "الراتب من"
    crafts = next(s for s in JOBS["subcategories"]
                  if s["key"] == "technicians_crafts")
    assert tax.ar_label(crafts, "EG") == "صنايعية وفنيين وصيانة"
    assert "سواق" in tax.search_synonym_terms(
        "jobs", "drivers_logistics", {})
