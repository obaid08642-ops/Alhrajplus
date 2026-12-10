#!/usr/bin/env python3
"""SEO S4-B: AI-citation measurement harness (manual / semi-auto, honest).

There is no sanctioned bulk API for "what does ChatGPT / Perplexity / Gemini /
Google AI Overviews answer to this buy question", and scraping those surfaces
would breach their terms. So this harness does the two parts that *can* be
automated without violating anything:

1. ``template`` — emit a dated run sheet (CSV): one row per question x
   engine, with the exact question text and blank scoring columns. A human
   (or an agent driving a real browser session the operator owns) asks each
   question in a fresh chat / search, then records what was cited.
2. ``score`` — validate a filled run sheet and compute the metrics: cited %,
   listing-level vs landing vs brand-only citations, mean first-cited
   position, per engine / category / country / language. Brand-only is
   reported separately and never counted as a listing win.

Baseline status (2026-12-10): NOT RUN. The canonical domain/name (S0) is
undecided and the current domain is expired, so there is no live, indexable
inventory for an answer engine to cite; a baseline taken now would measure
the domain problem, not citation performance. The first run is due in the
first month after S0+S1 are live and indexed (see docs/SEO-S4-CITATION-AR.md).

Scoring vocabulary (enforced by ``score``):
* surface_present: yes/no — did the engine show an answer surface at all
  (e.g. AI Overviews may not trigger; that is not a citation failure).
* cited: yes/no — our domain appears among the answer's sources/links.
* citation_level: none | brand | homepage | landing | listing
  (brand = named in text with no link to us; listing = a /listing/<slug>
  URL — the level this programme exists to move).
* first_cited_position: 1-based position of our first cited source among
  the answer's cited sources, blank if not cited.
* specs_match_answer: yes/no/partial — did the cited listing/landing
  actually match the question's specs (city, budget, model...)?

Usage:
    python3 tools/citation_measure.py template --date 2027-01-15 \
        --tier core --out data/seo/citation_runs/2027-01-15.csv
    python3 tools/citation_measure.py score \
        data/seo/citation_runs/2027-01-15.csv [--out report.md]
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import sys
from collections import defaultdict
from datetime import date

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
QUESTIONS_PATH = os.path.join(ROOT, "data", "seo", "citation_questions.json")
ENGINES = ("chatgpt", "perplexity", "gemini", "ai_overviews")
LEVELS = ("none", "brand", "homepage", "landing", "listing")
YES_NO = ("yes", "no")

FIELDS = [
    "run_date", "question_id", "category", "country", "language", "intent",
    "engine", "model_or_surface", "locale_setting", "asked_at",
    "question", "surface_present", "cited", "citation_level", "cited_urls",
    "first_cited_position", "total_citations", "listing_slug",
    "competitors_cited", "specs_match_answer", "answer_ref", "operator",
    "notes",
]


def load_questions(path=QUESTIONS_PATH):
    with open(path, encoding="utf-8") as fh:
        payload = json.load(fh)
    return payload["questions"]


def template_rows(questions, run_date, engines=ENGINES, tier="all"):
    rows = []
    for q in questions:
        if tier != "all" and q["tier"] != tier:
            continue
        for engine in engines:
            row = {field: "" for field in FIELDS}
            row.update({
                "run_date": run_date, "question_id": q["id"],
                "category": q["category"], "country": q["country"],
                "language": q["language"], "intent": q["intent"],
                "engine": engine, "question": q["question"],
            })
            rows.append(row)
    return rows


def _registry(question_ids):
    """Accept a set of ids or the question dicts themselves.

    With dicts, row metadata (category/country/language/intent/
    question text) is cross-checked against the registry: relabelling
    a navigational_brand row as headline, or editing the question
    after asking, must not silently change the measured rates
    (S4 closure defect)."""
    if not question_ids:
        return {}, None
    if isinstance(question_ids, (set, frozenset)):
        return {}, set(question_ids)
    by_id = {q["id"]: q for q in question_ids}
    return by_id, set(by_id)


def validate_rows(rows, question_ids=None):
    problems = []
    if not rows:
        return ["empty run sheet: no rows to score"]
    registry, known_ids = _registry(question_ids)
    seen = set()
    run_dates = set()
    for i, row in enumerate(rows, start=2):  # CSV line number (header = 1)
        # Manual sheets: tolerate case/whitespace in enum fields.
        for field in ("engine", "surface_present", "cited",
                      "citation_level", "specs_match_answer"):
            if isinstance(row.get(field), str):
                row[field] = row[field].strip().lower()
        run_dates.add((row.get("run_date") or "").strip())
        question = registry.get(row.get("question_id"))
        if question is not None:
            for field in ("category", "country", "language", "intent",
                          "question"):
                if (row.get(field) or "") != str(question[field]):
                    problems.append(
                        f"line {i}: {field} does not match the "
                        f"question registry for "
                        f"{row.get('question_id')!r}")
        key = (row.get("run_date"), row.get("question_id"), row.get("engine"))
        if key in seen:
            problems.append(f"line {i}: duplicate {key}")
        seen.add(key)
        if known_ids is not None and row.get("question_id") not in known_ids:
            problems.append(f"line {i}: unknown question_id "
                            f"{row.get('question_id')!r}")
        if row.get("engine") not in ENGINES:
            problems.append(f"line {i}: bad engine {row.get('engine')!r}")
        for field in ("surface_present", "cited"):
            if row.get(field) not in YES_NO:
                problems.append(f"line {i}: {field} must be yes/no, got "
                                f"{row.get(field)!r} (unfilled row?)")
        level = row.get("citation_level")
        if level not in LEVELS:
            problems.append(f"line {i}: bad citation_level {level!r}")
        if row.get("cited") == "yes" and level == "none":
            problems.append(f"line {i}: cited=yes but citation_level=none")
        if row.get("cited") == "no" and level not in ("none", "brand"):
            problems.append(f"line {i}: cited=no but citation_level={level}")
        if level == "brand" and row.get("cited") == "yes":
            # Brand = named with no link to us; cited=yes means our
            # domain is among the sources. Counting brand mentions in
            # cited% inflated the headline rate (S4 closure defect).
            problems.append(
                f"line {i}: citation_level=brand is a mention without "
                f"a link, so cited must be no")
        if row.get("surface_present") == "no" and (
                row.get("cited") == "yes" or level != "none"):
            problems.append(
                f"line {i}: citation recorded with no answer surface")
        pos = (row.get("first_cited_position") or "").strip()
        urls = (row.get("cited_urls") or "").strip()
        slug = (row.get("listing_slug") or "").strip()
        if row.get("cited") == "yes":
            if not pos.isdigit() or int(pos) < 1:
                problems.append(f"line {i}: cited row needs "
                                "first_cited_position >= 1")
            if not urls:
                problems.append(f"line {i}: cited row needs cited_urls")
            total = (row.get("total_citations") or "").strip()
            if total and (not total.isdigit()
                          or (pos.isdigit() and int(pos) > int(total))):
                problems.append(
                    f"line {i}: first_cited_position exceeds "
                    f"total_citations")
            # The cited URL must match the claimed level, or a
            # competitor/homepage URL scores as a listing win.
            paths = [u.split("?", 1)[0].rstrip("/") for u in
                     urls.replace(",", " ").split()]
            if level == "listing" and slug and not any(
                    path.endswith(f"/listing/{slug}") for path in paths):
                problems.append(
                    f"line {i}: listing citation URL does not contain "
                    f"/listing/{slug}")
            if level == "homepage" and paths and not any(
                    path.count("/") <= 2 for path in paths):
                problems.append(
                    f"line {i}: homepage citation URL is not the root")
            if level == "landing" and paths and all(
                    "/listing/" in path or path.count("/") <= 2
                    for path in paths):
                problems.append(
                    f"line {i}: landing citation URL looks like a "
                    f"listing/homepage URL")
        elif pos or urls or slug:
            problems.append(
                f"line {i}: position/urls/slug set but cited=no")
        if level == "listing" and not slug:
            problems.append(f"line {i}: listing-level citation needs "
                            "listing_slug (that is the point of the tracking)")
        specs = row.get("specs_match_answer")
        if specs and specs not in ("yes", "no", "partial"):
            problems.append(f"line {i}: bad specs_match_answer {specs!r}")
    if len(run_dates) != 1:
        problems.append(
            f"run sheet mixes run_dates {sorted(run_dates)}: one "
            f"dated run per sheet, or rates double-count")
    else:
        try:
            date.fromisoformat(next(iter(run_dates)))
        except ValueError:
            problems.append(
                f"bad run_date {next(iter(run_dates))!r} (want ISO date)")
    return problems


def _summarise(rows):
    """Metrics for one slice. Denominator = rows with an answer surface;
    navigational_brand rows are excluded by the caller for headline rates."""
    asked = [r for r in rows if r["surface_present"] == "yes"]
    # Brand-only mentions are reported separately, never in cited%
    # or mean position (they have no source link/position).
    cited = [r for r in asked if r["cited"] == "yes"
             and r["citation_level"] != "brand"]
    positions = [int(r["first_cited_position"]) for r in cited
                 if (r.get("first_cited_position") or "").strip().isdigit()]
    by_level = {level: sum(r["citation_level"] == level for r in asked)
                for level in LEVELS}
    n = len(asked)
    return {
        "asked_with_surface": n,
        "no_surface": len(rows) - n,
        "cited": len(cited),
        "cited_pct": round(100 * len(cited) / n, 1) if n else None,
        "listing_pct": round(100 * by_level["listing"] / n, 1) if n else None,
        "landing_pct": round(100 * by_level["landing"] / n, 1) if n else None,
        "brand_only": by_level["brand"],
        "mean_first_position": (round(sum(positions) / len(positions), 2)
                                if positions else None),
        "by_level": by_level,
    }


def score(rows):
    headline = [r for r in rows if r["intent"] != "navigational_brand"]
    brand = [r for r in rows if r["intent"] == "navigational_brand"]
    report = {"rows": len(rows), "headline": _summarise(headline),
              "navigational_brand_slice": _summarise(brand)}
    for key in ("engine", "category", "country", "language"):
        groups = defaultdict(list)
        for row in headline:
            groups[row[key]].append(row)
        report[f"by_{key}"] = {name: _summarise(groups[name])
                               for name in sorted(groups)}
    return report


def render_markdown(report, run_dates):
    h = report["headline"]
    lines = [f"# AI citation run — {', '.join(run_dates)}", "",
             f"Rows scored: {report['rows']} (headline excludes the "
             "navigational-brand slice).", "",
             f"- Cited: {h['cited']}/{h['asked_with_surface']} "
             f"({h['cited_pct']}%) of questions with an answer surface; "
             f"{h['no_surface']} had no surface (not a citation failure).",
             f"- Listing-level: {h['listing_pct']}% · landing-level: "
             f"{h['landing_pct']}% · brand-only mentions: {h['brand_only']}",
             f"- Mean first-cited position: {h['mean_first_position']}", ""]
    for key in ("by_engine", "by_category", "by_country", "by_language"):
        lines += [f"## {key[3:]}", "",
                  "| slice | asked | cited % | listing % | landing % | "
                  "brand-only | mean pos |",
                  "|---|---|---|---|---|---|---|"]
        for name, s in report[key].items():
            lines.append(f"| {name} | {s['asked_with_surface']} | "
                         f"{s['cited_pct']} | {s['listing_pct']} | "
                         f"{s['landing_pct']} | {s['brand_only']} | "
                         f"{s['mean_first_position']} |")
        lines.append("")
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)
    tpl = sub.add_parser("template", help="emit a dated blank run sheet")
    tpl.add_argument("--date", default=date.today().isoformat())
    tpl.add_argument("--tier", choices=("core", "extended", "all"),
                     default="core",
                     help="core = monthly set (68 q), all = quarterly (124 q)")
    tpl.add_argument("--engines", default=",".join(ENGINES))
    tpl.add_argument("--out", required=True)
    sco = sub.add_parser("score", help="validate + score a filled run sheet")
    sco.add_argument("sheet")
    sco.add_argument("--out", help="also write a markdown report here")
    args = parser.parse_args()

    questions = load_questions()
    if args.cmd == "template":
        engines = tuple(dict.fromkeys(
            e.strip().lower() for e in args.engines.split(",")
            if e.strip()))
        bad = [e for e in engines if e not in ENGINES]
        if bad or not engines:
            print(f"FAIL unknown engines {bad}; choose from {ENGINES}")
            return 1
        try:
            date.fromisoformat(args.date)
        except ValueError:
            print(f"FAIL bad --date {args.date!r} (want ISO date)")
            return 1
        rows = template_rows(questions, args.date, engines, args.tier)
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        with open(args.out, "w", encoding="utf-8", newline="") as fh:
            writer = csv.DictWriter(fh, fieldnames=FIELDS)
            writer.writeheader()
            writer.writerows(rows)
        print(f"wrote {args.out}: {len(rows)} rows "
              f"({len(rows) // len(engines)} questions x {len(engines)} "
              f"engines, tier={args.tier}, date={args.date})")
        return 0

    with open(args.sheet, encoding="utf-8", newline="") as fh:
        rows = list(csv.DictReader(fh))
    problems = validate_rows(rows, questions)
    if problems:
        for problem in problems[:50]:
            print(f"FAIL {problem}")
        if len(problems) > 50:
            print(f"... and {len(problems) - 50} more")
        return 1
    report = score(rows)
    print(json.dumps(report, ensure_ascii=False, indent=1))
    if args.out:
        dates = sorted({r["run_date"] for r in rows})
        with open(args.out, "w", encoding="utf-8") as fh:
            fh.write(render_markdown(report, dates))
        print(f"wrote {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
