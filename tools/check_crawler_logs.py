#!/usr/bin/env python3
"""S4 crawler-access evidence checker (owner-side log export).

Live access logs live with the hosting/CDN provider, so this tool
runs wherever the owner exports them: it reports which AI
retrieval/search crawlers (OAI-SearchBot, PerplexityBot,
Claude-SearchBot, ChatGPT-User, ...) actually reached the origin,
which never appeared (the WAF/robots misconfiguration signal), and
whether training crawlers were served content despite ai-train=no.

Usage:
    python3 tools/check_crawler_logs.py access.log [more.log ...]
    zcat access.log.gz | python3 tools/check_crawler_logs.py -
    python3 tools/check_crawler_logs.py --json access.log
    python3 tools/check_crawler_logs.py --strict access.log
        (exit 1 when a core retrieval bot has zero hits or a
         training bot was served 200s)

Also audits a robots.txt copy against the same policy:
    python3 tools/check_crawler_logs.py --robots robots.txt
"""
from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))
import seo_surfaces as seo  # noqa: E402

# Bots whose absence means the site is missing from that AI answer
# surface; --strict fails on these specifically.
CORE_RETRIEVAL = ("OAI-SearchBot", "PerplexityBot", "Claude-SearchBot",
                  "Googlebot", "Bingbot")


def _read_lines(paths):
    for path in paths:
        if path == "-":
            yield from sys.stdin
        else:
            with open(path, encoding="utf-8", errors="replace") as fh:
                yield from fh


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("logs", nargs="*", help="access log files (- = stdin)")
    parser.add_argument("--robots", help="robots.txt file to audit instead")
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args(argv)

    if args.robots:
        with open(args.robots, encoding="utf-8", errors="replace") as fh:
            report = seo.audit_robots_policy(fh.read())
        if args.json:
            print(json.dumps(report, ensure_ascii=False, indent=2))
        else:
            for bot, row in report["retrieval"].items():
                print(f"retrieval {bot}: public={row['public_allowed']} "
                      f"private={row['private_allowed']}")
            for bot, row in report["training"].items():
                print(f"training  {bot}: public={row['public_allowed']}")
            for problem in report["problems"]:
                print(f"PROBLEM: {problem}")
            print("robots policy OK" if report["ok"]
                  else "robots policy FAILED")
        return 0 if report["ok"] else 1

    if not args.logs:
        parser.error("give at least one log file (or - for stdin)")
    report = seo.summarize_crawler_logs(_read_lines(args.logs))
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2,
                         default=str))
    else:
        print(f"lines: {report['total_lines']} "
              f"(parsed {report['parsed_lines']})")
        for bot in sorted(report["bots"]):
            entry = report["bots"][bot]
            statuses = ", ".join(
                f"{code}x{n}" for code, n in
                sorted(entry["statuses"].items()))
            print(f"{entry['class']:9s} {bot}: {entry['hits']} hits, "
                  f"{entry['unique_paths']} paths, "
                  f"robots.txt x{entry['robots_hits']}, "
                  f"statuses [{statuses}], "
                  f"first {entry['first_seen'] or '-'} "
                  f"last {entry['last_seen'] or '-'}")
        print("retrieval seen: "
              + (", ".join(report["retrieval_seen"]) or "NONE"))
        print("retrieval missing (zero hits): "
              + (", ".join(report["retrieval_missing"]) or "none"))
        if report["training_served_200"]:
            print("WARNING training bots served 200 despite "
                  "ai-train=no: "
                  + json.dumps(report["training_served_200"]))
    if args.strict:
        missing_core = [bot for bot in CORE_RETRIEVAL
                        if bot in report["retrieval_missing"]]
        if missing_core or report["training_served_200"]:
            print(f"strict FAILED: missing core retrieval "
                  f"{missing_core}, training served "
                  f"{report['training_served_200']}", file=sys.stderr)
            return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
