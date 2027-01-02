#!/usr/bin/env python3
"""Cloudflare free-tier usage budget guard (infra audit 2027-01-02).

Usage:
    python3 tools/check_cf_usage_budget.py [--json] [--root PATH]

This guard does not read live Cloudflare analytics (no token in CI);
it pins the CONFIGURATION-side consumption floor so a config change
cannot silently raise the fixed daily burn against the free caps:

  cron_floor_over_budget     prod cron invocations/day ceiling
  staging_cron_attached      staging must declare zero cron triggers
                             (a staging copy of the prod triggers
                             would double the fixed floor)
  queue_retries_over_budget  max_retries ceiling (poison-message
                             consumer invocations + queue ops)
  queue_concurrency_missing  consumer max_concurrency must stay set
                             (unset autoscales to ~250 against D1)
  public_file_not_excluded   every frontend/public file (plus the
                             build-generated asset-manifest.json)
                             must be in _routes.json exclude, or be
                             the named index.html exception -- an
                             unexcluded static file costs one Pages
                             Function invocation per request
  routes_include_widened     _routes include must stay ["/*"] with
                             the exclude list doing the work (the
                             middleware owns SPA SEO/404 semantics)
  cache_header_missing       immutable /static, no-cache /sw.js and
                             revalidate /asset-manifest.json rules
                             in frontend/public/_headers
  workers_dev_prod           prod workers_dev must stay false
                             (zone WAF/rate rules must not be
                             bypassable via workers.dev)

Denominators (Cloudflare free plan, account-wide, per day unless
noted; verify in dashboard > Workers & Pages > Metrics):
  Workers + Pages Functions requests  100,000/day (shared pool)
  Cron triggers                       5/account
  Queues operations                   10,000/day (write+read+delete)
  KV reads / writes                   100,000 / 1,000 per day
  D1 rows read / written              5,000,000 / 100,000 per day
  R2 storage / Class A / Class B      10 GB / 1M / 10M per month

Alert thresholds for the live dashboard numbers (owner step, see
docs/CF-FREE-TIER-USAGE-2027-01-02.md): warn at 50% of any daily
cap, act at 70%, treat 85% as launch-blocking. This script reports
the fixed floor as a percentage of its denominator so the headroom
math always carries its denominator.

Exit code 0 = within budget, 1 = at least one named failure.
"""
from __future__ import annotations

import argparse
import json
import sys
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

DENOMINATORS = {
    "workers_pages_requests_per_day": 100_000,
    "cron_triggers_per_account": 5,
    "queue_ops_per_day": 10_000,
    "kv_reads_per_day": 100_000,
    "kv_writes_per_day": 1_000,
    "d1_rows_read_per_day": 5_000_000,
    "d1_rows_written_per_day": 100_000,
}

# Ceilings: measured config on 2027-01-02 after the infra audit.
# Tighten in the same PR that improves a value; never raise one to
# fit a regression without recording why in the usage doc.
BUDGETS = {
    "cron_invocations_per_day_max": 1_465,   # 1440 minute + 24 hourly + 1 daily (day-scale tier; 1.465% of 100k)
    "queue_max_retries_max": 3,
}

# Public files that must run the Function: index.html is the SPA
# shell (middleware rewrites head per route + 301s /index.html -> /).
ROUTES_EXCLUDE_EXCEPTIONS = {"index.html"}
# Build-generated root files that must also be excluded.
BUILD_ROOT_FILES = {"asset-manifest.json"}


def cron_per_day(expr: str) -> int:
    """Invocations/day for the cron shapes this repo uses.

    Supports '* * * * *' (1440), '*/N * * * *', 'M * * * *' (24),
    'M H * * *' (1). Anything else raises so a new shape is priced
    deliberately instead of silently counted as zero.
    """
    parts = expr.split()
    if len(parts) != 5:
        raise ValueError(f"cron shape not priced: {expr!r}")
    minute, hour, dom, month, dow = parts
    if (dom, month, dow) != ("*", "*", "*"):
        raise ValueError(f"cron shape not priced: {expr!r}")
    if minute == "*" and hour == "*":
        return 1440
    if minute.startswith("*/") and hour == "*":
        step = int(minute[2:])
        if step <= 0 or 60 % step:
            raise ValueError(f"cron shape not priced: {expr!r}")
        return 1440 // step
    if minute.isdigit() and hour == "*":
        return 24
    if minute.isdigit() and hour.isdigit():
        return 1
    raise ValueError(f"cron shape not priced: {expr!r}")


def check(root: Path) -> dict:
    failures: list[str] = []
    report: dict = {"denominators": DENOMINATORS, "budgets": BUDGETS}

    wrangler = tomllib.loads(
        (root / "workers" / "wrangler.toml").read_text(encoding="utf-8"))
    prod_crons = wrangler.get("triggers", {}).get("crons", [])
    staging = wrangler.get("env", {}).get("staging", {})
    staging_crons = staging.get("triggers", {}).get("crons", None)
    try:
        cron_day = sum(cron_per_day(c) for c in prod_crons)
    except ValueError as exc:
        cron_day = -1
        failures.append(f"cron_floor_over_budget: {exc}")
    report["prod_crons"] = prod_crons
    report["cron_invocations_per_day"] = cron_day
    cap = DENOMINATORS["workers_pages_requests_per_day"]
    report["cron_floor_pct_of_workers_cap"] = (
        round(100 * cron_day / cap, 3) if cron_day >= 0 else None)
    if cron_day > BUDGETS["cron_invocations_per_day_max"]:
        failures.append(
            f"cron_floor_over_budget: {cron_day}/day > "
            f"{BUDGETS['cron_invocations_per_day_max']}/day "
            f"({report['cron_floor_pct_of_workers_cap']}% of {cap})")
    report["staging_crons"] = staging_crons
    if staging_crons != []:
        failures.append(
            "staging_cron_attached: [env.staging.triggers] crons must "
            f"be explicitly [], got {staging_crons!r}")

    consumers = (wrangler.get("queues", {}).get("consumers", [])
                 + staging.get("queues", {}).get("consumers", []))
    report["queue_consumers"] = [
        {k: c.get(k) for k in ("queue", "max_batch_size",
                                "max_batch_timeout", "max_retries",
                                "max_concurrency",
                                "dead_letter_queue")}
        for c in consumers]
    for c in consumers:
        if c.get("max_retries", 99) > BUDGETS["queue_max_retries_max"]:
            failures.append(
                f"queue_retries_over_budget: {c.get('queue')} "
                f"max_retries={c.get('max_retries')} > "
                f"{BUDGETS['queue_max_retries_max']}")
        if not c.get("max_concurrency"):
            failures.append(
                f"queue_concurrency_missing: {c.get('queue')} "
                "max_concurrency unset (autoscales against D1)")
        if not c.get("dead_letter_queue"):
            failures.append(
                f"queue_concurrency_missing: {c.get('queue')} "
                "has no dead_letter_queue")

    report["bindings"] = {
        "prod": {
            "d1": [d.get("binding") for d in wrangler.get("d1_databases", [])],
            "kv": [d.get("binding") for d in wrangler.get("kv_namespaces", [])],
            "r2": [d.get("binding") for d in wrangler.get("r2_buckets", [])],
            "do": [d.get("name") for d in
                   wrangler.get("durable_objects", {}).get("bindings", [])],
            "queue_producers": [d.get("binding") for d in
                                wrangler.get("queues", {}).get("producers", [])],
        },
        "staging": {
            "d1": [d.get("binding") for d in staging.get("d1_databases", [])],
            "kv": [d.get("binding") for d in staging.get("kv_namespaces", [])],
            "r2": [d.get("binding") for d in staging.get("r2_buckets", [])],
            "do": [d.get("name") for d in
                   staging.get("durable_objects", {}).get("bindings", [])],
            "queue_producers": [d.get("binding") for d in
                                staging.get("queues", {}).get("producers", [])],
        },
    }
    if wrangler.get("workers_dev") is not False:
        failures.append("workers_dev_prod: prod workers_dev must be false")

    routes = json.loads((root / "frontend" / "public" / "_routes.json")
                        .read_text(encoding="utf-8"))
    exclude = routes.get("exclude", [])
    report["routes_include"] = routes.get("include")
    report["routes_exclude_count"] = len(exclude)
    if routes.get("include") != ["/*"]:
        failures.append(
            f"routes_include_widened: include={routes.get('include')!r}")

    def excluded(rel: str) -> bool:
        path = "/" + rel
        return any(path == pat or (pat.endswith("/*")
                                   and path.startswith(pat[:-1]))
                   for pat in exclude)

    public = root / "frontend" / "public"
    unexcluded = []
    for f in sorted(public.rglob("*")):
        if not f.is_file() or f.name.startswith("_"):
            continue
        rel = f.relative_to(public).as_posix()
        if rel in ROUTES_EXCLUDE_EXCEPTIONS:
            continue
        if not excluded(rel):
            unexcluded.append(rel)
    for rel in sorted(BUILD_ROOT_FILES):
        if not excluded(rel):
            unexcluded.append(rel + " (build-generated)")
    report["public_files_not_excluded"] = unexcluded
    if unexcluded:
        failures.append(
            "public_file_not_excluded: " + ", ".join(unexcluded)
            + " (each costs a Pages Function invocation per request)")

    headers = (public / "_headers").read_text(encoding="utf-8")
    for needle, label in [
            ("/static/*\n  Cache-Control: public, max-age=31536000, immutable",
             "immutable /static/*"),
            ("/sw.js\n  Cache-Control: no-cache", "no-cache /sw.js"),
            ("/asset-manifest.json\n  Cache-Control: public, max-age=0, "
             "must-revalidate", "revalidate /asset-manifest.json")]:
        if needle not in headers:
            failures.append(f"cache_header_missing: {label}")

    report["failures"] = failures
    report["ok"] = not failures
    return report


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--root", type=Path, default=ROOT)
    args = ap.parse_args()
    report = check(args.root)
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        cap = DENOMINATORS["workers_pages_requests_per_day"]
        print(f"cron floor: {report['cron_invocations_per_day']}/day "
              f"= {report['cron_floor_pct_of_workers_cap']}% of {cap} "
              "Workers+Pages requests/day")
        print(f"prod crons: {report['prod_crons']}  "
              f"staging crons: {report['staging_crons']}")
        print(f"queue consumers: {report['queue_consumers']}")
        print(f"_routes exclude: {report['routes_exclude_count']} patterns, "
              f"unexcluded public files: "
              f"{report['public_files_not_excluded']}")
        for failure in report["failures"]:
            print(f"FAIL {failure}")
        print("cf usage budget: OK" if report["ok"]
              else "cf usage budget: FAILED")
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
