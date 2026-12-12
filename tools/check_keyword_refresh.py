#!/usr/bin/env python3
"""Keyword/cluster refresh checker (SEO S6 slice B).

Monthly S6 companion to tools/check_keyword_map.py (which proves
schema + cannibalization among publishable rows). This checker
proves the registry is not silently rotting:

* Stale evidence: evidence_date older than --stale-days (default
  180) is a refresh-queue warning; an approved/published row older
  than --fail-days (default 365) FAILs — publishing on year-old
  demand evidence is how clusters drift. Future dates FAIL.
* generated-pending ageing: taxonomy-seed rows carry no date, so
  their age is measured from the S2 registry baseline
  (2026-12-10, docs/SEO-S2-CLOSURE-AR.md). The backlog count is a
  ratchet (--max-generated-pending, default 2410 after the
  2026-12-10 ownership resolutions suppressed 20 non-owner seeds
  and the post-#99 audit ratcheted down 8 more suppressed seeds):
  growth FAILs, because new generated rows without evidence are
  accumulation, not coverage. Age past --pending-age-days (90)
  warns; --strict-ageing makes it fail.
* Cannibalization queue status: candidate-level warnings from
  validate_registry are the resolution queue. Count is a ratchet
  (--max-cannibalization-warnings, default 8: the human-
  decision queue left after ownership resolutions, was 34);
  growth FAILs. Publishable cannibalization already FAILs in
  check_keyword_map and is re-reported here as a problem.
* Cluster refresh queue: per category cluster, evidence-backed vs
  generated-pending vs approved/published counts, oldest evidence,
  and stale count — the input for "expand winners / refresh
  clusters". Zero approved/published overall warns honestly: there
  are no winners to expand until human approval happens.

Usage:
    python3 tools/check_keyword_refresh.py [--json] [--list]
        [--as-of YYYY-MM-DD] [--stale-days N] [--fail-days N]
        [--pending-age-days N] [--strict-ageing]
        [--max-generated-pending N]
        [--max-cannibalization-warnings N] [--evidence PATH]
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from collections import Counter, defaultdict
from datetime import date

sys.path.insert(0, os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "backend"))

import keywords as kw  # noqa: E402

REGISTRY_BASELINE_DATE = date(2026, 12, 10)  # S2 closure census
BASELINE_GENERATED_PENDING = 2410            # 2438 - 20 - 8 suppressed seeds
BASELINE_CANNIBALIZATION_WARNINGS = 8        # human queue (was 34, then 15)
DEFAULT_STALE_DAYS = 180
DEFAULT_FAIL_DAYS = 365
DEFAULT_PENDING_AGE_DAYS = 90


_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _parse_date(value):
    # Strict full-string date: "2026-12-10garbage" used to parse via
    # [:10] truncation and count as dated evidence (closure defect).
    text = str(value or "").strip()
    if not _DATE_RE.match(text):
        return None
    try:
        return date.fromisoformat(text)
    except ValueError:
        return None


def refresh_report(rows, as_of, *, stale_days=DEFAULT_STALE_DAYS,
                   fail_days=DEFAULT_FAIL_DAYS,
                   pending_age_days=DEFAULT_PENDING_AGE_DAYS,
                   strict_ageing=False,
                   max_generated_pending=BASELINE_GENERATED_PENDING,
                   max_cannibalization=BASELINE_CANNIBALIZATION_WARNINGS,
                   validate=None):
    problems, warnings = [], []
    # Ratchets/thresholds may only tighten. Raising one via CLI flag
    # used to green-light backlog growth with no documented decision;
    # a real raise edits the baseline constant in a reviewed PR.
    if max_generated_pending > BASELINE_GENERATED_PENDING:
        problems.append(
            f"max_generated_pending {max_generated_pending} above "
            f"baseline ratchet {BASELINE_GENERATED_PENDING} — raising "
            "the ratchet needs a documented decision, not a flag")
    if max_cannibalization > BASELINE_CANNIBALIZATION_WARNINGS:
        problems.append(
            f"max_cannibalization {max_cannibalization} above "
            f"baseline ratchet {BASELINE_CANNIBALIZATION_WARNINGS}")
    for label, value, ceiling in (
            ("stale_days", stale_days, DEFAULT_STALE_DAYS),
            ("fail_days", fail_days, DEFAULT_FAIL_DAYS),
            ("pending_age_days", pending_age_days,
             DEFAULT_PENDING_AGE_DAYS)):
        if not isinstance(value, int) or isinstance(value, bool) \
                or not 1 <= value <= ceiling:
            problems.append(
                f"{label} {value!r} outside 1..{ceiling} — loosening "
                "it disables the refresh gate")
    if validate is None:
        validate = kw.validate_registry
    registry_problems, cannibalization_warnings = validate(rows)
    problems.extend(f"registry: {p}" for p in registry_problems)

    stale, future, dated = [], [], []
    generated_pending = []
    clusters = defaultdict(lambda: {
        "rows": 0, "evidence_backed": 0, "generated_pending": 0,
        "approved_published": 0, "stale": 0, "oldest_evidence": None})
    by_class_age = defaultdict(list)
    clean_rows = []
    for row in rows or []:
        if not isinstance(row, dict):
            problems.append(f"registry row not an object: {row!r}")
            continue
        clean_rows.append(row)
    rows = clean_rows
    for row in rows:
        cluster = clusters[str(row.get("category_key") or "unknown")]
        cluster["rows"] += 1
        if row.get("status") in ("approved", "published"):
            cluster["approved_published"] += 1
        evidence_date = _parse_date(row.get("evidence_date"))
        if row.get("evidence_class") == "generated-pending":
            generated_pending.append(row)
            cluster["generated_pending"] += 1
        elif evidence_date is not None:
            cluster["evidence_backed"] += 1
        if row.get("evidence_date") and evidence_date is None:
            problems.append(
                f"unparseable evidence_date {row.get('evidence_date')!r} "
                f"for {row.get('keyword_ar')!r}")
            continue
        if evidence_date is None:
            continue
        age = (as_of - evidence_date).days
        dated.append((age, row))
        by_class_age[str(row.get("evidence_class"))].append(age)
        if cluster["oldest_evidence"] is None or \
                evidence_date.isoformat() < cluster["oldest_evidence"]:
            cluster["oldest_evidence"] = evidence_date.isoformat()
        if age < 0:
            future.append(row)
            problems.append(
                f"future evidence_date {evidence_date} for "
                f"{row.get('keyword_ar')!r} (as of {as_of})")
        elif age > stale_days:
            stale.append((age, row))
            cluster["stale"] += 1
            if row.get("status") in ("approved", "published") and \
                    age > fail_days:
                problems.append(
                    f"stale published evidence: {row.get('keyword_ar')!r} "
                    f"({row.get('country')}) evidence {evidence_date} "
                    f"is {age}d old (> {fail_days}d) — refresh or "
                    f"demote before it keeps publishing")

    if stale:
        warnings.append(
            f"stale evidence refresh queue: {len(stale)} row(s) "
            f"> {stale_days}d old (oldest "
            f"{max(age for age, _ in stale)}d)")
    pending_count = len(generated_pending)
    pending_age = (as_of - REGISTRY_BASELINE_DATE).days
    if pending_count > max_generated_pending:
        problems.append(
            f"generated-pending backlog grew: {pending_count} > "
            f"ratchet {max_generated_pending} — new generated rows "
            f"without evidence are accumulation; evidence them or "
            f"raise the ratchet with a documented decision")
    if pending_count and pending_age > pending_age_days:
        message = (
            f"generated-pending ageing: {pending_count} undated "
            f"seed rows are {pending_age}d past the "
            f"{REGISTRY_BASELINE_DATE} baseline "
            f"(> {pending_age_days}d) with no evidence pass")
        (problems if strict_ageing else warnings).append(message)
    queue = len(cannibalization_warnings)
    if queue > max_cannibalization:
        problems.append(
            f"cannibalization resolution queue grew: {queue} > "
            f"ratchet {max_cannibalization} — resolve ownership "
            f"before adding colliding candidates")
    elif queue:
        warnings.append(
            f"cannibalization resolution queue: {queue} candidate "
            f"collision(s) awaiting human ownership decision "
            f"(ratchet {max_cannibalization})")
    approved = sum(1 for row in rows or []
                   if row.get("status") in ("approved", "published"))
    if approved == 0:
        warnings.append(
            "no approved/published keywords: no winners to expand "
            "yet — human approval of evidence-backed candidates is "
            "the S6 prerequisite, not more generation")

    stale_queue = [
        {"keyword_ar": row.get("keyword_ar"),
         "country": row.get("country"),
         "category_key": row.get("category_key"),
         "status": row.get("status"),
         "evidence_class": row.get("evidence_class"),
         "evidence_date": row.get("evidence_date"),
         "age_days": age}
        for age, row in sorted(stale, key=lambda item: -item[0])[:20]]
    return {
        "as_of": as_of.isoformat(),
        "rows": len(rows or []),
        "by_status": dict(sorted(Counter(
            str(row.get("status")) for row in rows or []).items())),
        "evidence": {
            "dated_rows": len(dated),
            "oldest": min((row.get("evidence_date")
                           for _, row in dated), default=None),
            "newest": max((row.get("evidence_date")
                           for _, row in dated), default=None),
            "stale_rows": len(stale),
            "future_rows": len(future),
            "max_age_days_by_class": {
                cls: max(ages) for cls, ages in
                sorted(by_class_age.items())},
        },
        "generated_pending": {
            "count": pending_count,
            "ratchet": max_generated_pending,
            "baseline_date": REGISTRY_BASELINE_DATE.isoformat(),
            "age_days": pending_age,
        },
        "cannibalization_queue": {
            "warnings": queue,
            "ratchet": max_cannibalization,
            "sample": cannibalization_warnings[:5],
        },
        "clusters": {name: clusters[name] for name in sorted(clusters)},
        "stale_queue_top": stale_queue,
        "problems": problems,
        "warnings": warnings,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--list", action="store_true",
                        help="print report, never fail")
    parser.add_argument("--as-of", default=None)
    parser.add_argument("--stale-days", type=int,
                        default=DEFAULT_STALE_DAYS)
    parser.add_argument("--fail-days", type=int,
                        default=DEFAULT_FAIL_DAYS)
    parser.add_argument("--pending-age-days", type=int,
                        default=DEFAULT_PENDING_AGE_DAYS)
    parser.add_argument("--strict-ageing", action="store_true")
    parser.add_argument("--max-generated-pending", type=int,
                        default=BASELINE_GENERATED_PENDING)
    parser.add_argument("--max-cannibalization-warnings", type=int,
                        default=BASELINE_CANNIBALIZATION_WARNINGS)
    parser.add_argument("--evidence", default=kw.EVIDENCE_PATH)
    args = parser.parse_args()
    as_of = _parse_date(args.as_of) if args.as_of else date.today()
    if as_of is None:
        parser.error("--as-of must be YYYY-MM-DD")
    if as_of > date.today():
        parser.error("--as-of cannot be in the future")
    rows = kw.load_registry(args.evidence)
    report = refresh_report(
        rows, as_of, stale_days=args.stale_days,
        fail_days=args.fail_days,
        pending_age_days=args.pending_age_days,
        strict_ageing=args.strict_ageing,
        max_generated_pending=args.max_generated_pending,
        max_cannibalization=args.max_cannibalization_warnings)
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=1))
    else:
        print(f"keyword refresh as of {report['as_of']}: "
              f"{report['rows']} rows {report['by_status']}")
        print(f"evidence: {report['evidence']}")
        print(f"generated-pending: {report['generated_pending']}")
        print(f"cannibalization queue: "
              f"{report['cannibalization_queue']['warnings']}/"
              f"{report['cannibalization_queue']['ratchet']}")
        for name, cluster in report["clusters"].items():
            print(f"  cluster {name:<16} {cluster}")
        for warning in report["warnings"]:
            print(f"WARN {warning}")
        for problem in report["problems"]:
            print(f"FAIL {problem}")
    if report["problems"] and not args.list:
        if not args.json:
            print(f"keyword refresh FAILED: {len(report['problems'])} "
                  f"problem(s), {len(report['warnings'])} warning(s)")
        return 1
    if not args.json:
        print(f"keyword refresh passed: {len(report['warnings'])} "
              f"warning(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
