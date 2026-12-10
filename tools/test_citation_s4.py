"""SEO S4-B tests: citation question set, measurement harness, llms audit."""
import csv
import io
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import check_llms_txt as llms_check  # noqa: E402
import citation_measure as cm  # noqa: E402
import gen_citation_questions as gen  # noqa: E402


def test_question_set_coverage_and_validity():
    questions = gen.build_questions()
    assert gen.validate(questions) == []
    census = gen.census(questions)
    assert census["total"] == 124
    assert census["by_category"] == {"cars": 31, "jobs": 31, "phones": 31,
                                     "realestate": 31}
    assert census["by_country"]["SA"] == 36
    assert census["by_country"]["EG"] == 36
    assert all(census["by_country"][cc] >= 8
               for cc in ("AE", "KW", "QA", "BH", "OM"))
    assert census["by_language"]["en"] >= 24
    assert census["by_tier"]["core"] == 68
    # Deterministic: regenerating yields byte-identical questions.
    assert gen.build_questions() == questions


def test_questions_reference_real_cities_models_and_surfaces():
    for q in gen.build_questions():
        assert q["expected_surface"]["path"].startswith(
            ("/city/", "/jobs/", "/model/"))
        assert q["tracking"]["level"] == "listing"
        if q["category"] in ("cars", "phones"):
            assert q["specs"]["make"] and q["specs"]["model"]
        if q["subcategory"] == "land":
            assert q["specs"]["rooms_min"] is None


def test_committed_question_files_match_generator():
    with open(gen.JSON_PATH, encoding="utf-8") as fh:
        payload = json.load(fh)
    assert payload["questions"] == gen.build_questions()
    with open(gen.CSV_PATH, encoding="utf-8", newline="") as fh:
        rows = list(csv.DictReader(fh))
    assert len(rows) == len(payload["questions"]) == 124
    assert rows[0]["id"] == payload["questions"][0]["id"]


def _filled(rows, **over):
    out = []
    for row in rows:
        row = dict(row)
        row.update({"surface_present": "yes", "cited": "no",
                    "citation_level": "none", "specs_match_answer": ""})
        row.update(over)
        out.append(row)
    return out


def test_template_shape_and_unfilled_rows_rejected():
    questions = gen.build_questions()
    rows = cm.template_rows(questions, "2027-01-15", tier="core")
    assert len(rows) == 68 * len(cm.ENGINES)
    assert {r["engine"] for r in rows} == set(cm.ENGINES)
    problems = cm.validate_rows(rows, {q["id"] for q in questions})
    assert problems  # blank scoring columns must not score as zeroes


def test_scoring_math_and_brand_slice_excluded():
    questions = gen.build_questions()
    rows = _filled(cm.template_rows(questions, "2027-01-15",
                                    engines=("chatgpt",), tier="all"))
    headline = [r for r in rows if r["intent"] != "navigational_brand"]
    # First 10 headline rows: 6 listing, 2 landing, 2 brand-only.
    for row in headline[:6]:
        row.update(cited="yes", citation_level="listing",
                   cited_urls="https://x.test/listing/abc",
                   first_cited_position="2", listing_slug="abc",
                   specs_match_answer="yes")
    for row in headline[6:8]:
        row.update(cited="yes", citation_level="landing",
                   cited_urls="https://x.test/city/sa-ruh/cars",
                   first_cited_position="4")
    for row in headline[8:10]:
        # Brand-only mention: no link, so cited=no (closure semantics).
        row.update(cited="no", citation_level="brand")
    headline[10].update(surface_present="no")  # not a citation failure
    assert cm.validate_rows(rows, {q["id"] for q in questions}) == []
    report = cm.score(rows)
    h = report["headline"]
    assert h["asked_with_surface"] == len(headline) - 1
    assert h["no_surface"] == 1
    assert h["cited"] == 8  # brand-only excluded
    assert h["by_level"]["listing"] == 6
    assert h["brand_only"] == 2
    assert h["mean_first_position"] == (6 * 2 + 2 * 4) / 8
    assert report["by_engine"]["chatgpt"]["cited"] == 8
    md = cm.render_markdown(report, ["2027-01-15"])
    assert "Listing-level" in md and "chatgpt" in md


def test_validation_catches_inconsistent_rows():
    questions = gen.build_questions()
    rows = _filled(cm.template_rows(questions, "2027-01-15",
                                    engines=("gemini",), tier="core"))
    rows[0].update(cited="yes", citation_level="listing",
                   first_cited_position="1",
                   cited_urls="https://x.test/listing/abc")  # no slug
    rows[1].update(cited="no", citation_level="landing")
    rows[2].update(engine="bogus")
    rows.append(dict(rows[3]))  # duplicate
    problems = cm.validate_rows(rows, {q["id"] for q in questions})
    text = "\n".join(problems)
    assert "listing_slug" in text and "cited=no" in text
    assert "bad engine" in text and "duplicate" in text


def test_llms_audit_route_matching_and_structure():
    patterns = llms_check.route_patterns()
    assert llms_check._matches("/category/cars", patterns)
    assert llms_check._matches("/city/sa-ruh/cars", patterns)
    assert llms_check._matches("/llms-full.txt", patterns)
    assert not llms_check._matches("/no-such-route-xyz", patterns)
    categories = llms_check._categories()
    assert len(categories) == 20
    # A spec-shaped sample passes, and (S4 closure) the real builders
    # pass the same audit: markdown links, concrete category hubs,
    # every advertised path a real route (incl. /api/agent/search
    # under the APIRouter prefix).
    links = "\n".join(
        f"- [{c['name_en']}](https://example.invalid/category/{c['key']}"
        f"?country_code=SA): hub" for c in categories)
    countries = ", ".join(f"X ({cc}, x)" for cc in
                          ("SA", "AE", "KW", "QA", "BH", "OM", "EG"))
    languages = ", ".join(f"X ({code})" for code in
                          ("ar", "en", "ur", "hi", "bn", "fr"))
    sample = (f"# Site\n\n> Summary.\n\n## Markets\n\n- {countries}\n"
              f"- {languages}\n\n## Categories\n\n{links}\n\n"
              "## Policy\n\n- [Sitemap](https://example.invalid/sitemap.xml)"
              ": index. ai-train=no, no escrow.\n")
    problems, _notes = llms_check.audit("sample", sample, categories,
                                        patterns)
    assert problems == [], problems
    assert llms_check._matches("/api/agent/search", patterns)
    for name, text in (("llms.txt", llms_check.seo.llms_txt(
            llms_check.SITE, categories)),
                       ("llms-full.txt", llms_check.seo.llms_full_txt(
            llms_check.SITE, categories))):
        problems, notes = llms_check.audit(name, text, categories,
                                           patterns)
        assert problems == [], (name, problems)
        assert "0 bare concrete" in notes[0] or name == "llms-full.txt"


def test_closure_validation_registry_and_levels():
    questions = gen.build_questions()
    rows = _filled(cm.template_rows(questions, "2027-01-15",
                                    engines=("chatgpt",), tier="core"))
    assert cm.validate_rows([dict(r) for r in rows], questions) == []
    # Relabelled intent / edited question: registry cross-check fails.
    bad = [dict(r) for r in rows]
    bad[0]["intent"] = "navigational_brand"
    assert any("registry" in p for p in cm.validate_rows(bad, questions))
    # Brand mention counted as cited, listing URL/slug mismatch,
    # position beyond total, mixed run dates, empty sheet.
    bad = [dict(r) for r in rows]
    bad[0].update(cited="yes", citation_level="brand",
                  first_cited_position="1",
                  cited_urls="https://x.test/")
    bad[1].update(cited="yes", citation_level="listing",
                  first_cited_position="9", total_citations="3",
                  cited_urls="https://x.test/listing/other",
                  listing_slug="abc")
    bad[2]["run_date"] = "2027-02-15"
    text = "\n".join(cm.validate_rows(bad, questions))
    assert "brand is a mention" in text
    assert "/listing/abc" in text and "total_citations" in text
    assert "mixes run_dates" in text
    assert cm.validate_rows([], questions)
