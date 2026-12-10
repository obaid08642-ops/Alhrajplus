#!/usr/bin/env python3
"""Keyword-map checker: cannibalization + evidence honesty (SEO S2 B).

Fails (exit 1) when:
* a row breaks the registry schema (unknown country/category/sub,
  bad intent/status/evidence_class/date, unknown fields, exact dup);
* an approved/published row lacks publishable evidence
  (``generated-pending``, or missing evidence_source/evidence_date);
* a target_page matches no public route pattern, breaks country
  isolation, or disagrees with the row's category/sub/city;
* the same normalized keyword+country+intent maps to >1 target page
  among approved/published rows (cannibalization).

Candidate-level cannibalization is printed as warnings (the evidence
phase resolution queue); ``--strict-candidates`` makes it fail too.

Usage:
    python3 tools/check_keyword_map.py [--list] [--strict-candidates]
                                       [--evidence PATH]
"""
from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                "..", "backend"))

import keywords as kw  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--list", action="store_true",
                        help="print census + warnings, never fail")
    parser.add_argument("--strict-candidates", action="store_true",
                        help="candidate cannibalization also fails")
    parser.add_argument("--evidence", default=kw.EVIDENCE_PATH,
                        help="evidence rows JSON (default backend/data/)")
    args = parser.parse_args()

    rows = kw.load_registry(args.evidence)
    problems, warnings = kw.validate_registry(
        rows, strict_candidates=args.strict_candidates)
    print("keyword registry census:")
    print(json.dumps(kw.registry_summary(rows), ensure_ascii=False, indent=1))
    for warning in warnings:
        print(f"WARN {warning}")
    for problem in problems:
        print(f"FAIL {problem}")
    if problems and not args.list:
        print(f"keyword map check FAILED: {len(problems)} problem(s), "
              f"{len(warnings)} candidate warning(s)")
        return 1
    print(f"keyword map check passed: {len(rows)} rows, "
          f"{len(warnings)} candidate warning(s) in resolution queue")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
