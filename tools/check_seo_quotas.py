#!/usr/bin/env python3
"""SEO S6: quota monitor for Bing / Yandex / IndexNow / Indexing API.

Quotas change and several are per-site (plan §9: «حصص Bing/Yandex/
Indexing API تتغير؛ تُتحقق عند الإعداد وتُراقب في S6»). So the config
(``data/seo/seo_quotas.json``) records, per provider: the limit, its
period, where it was read, and when it was last verified. A ``null``
limit means *not verified for this site yet* — reported as such, never
replaced with a remembered number. A verification older than
``stale_after_days`` (default 90) is flagged for re-reading in the
provider console.

Usage input (optional): a usage JSONL, one object per submission
batch::

    {"provider": "bing_url_submission", "ts": "2027-01-15T10:00:00Z",
     "units": 120}

``provider`` must match a config key; ``units`` = URLs/requests in
that batch. The IndexNow outbox export (``--indexnow-log``, same
format as check_indexing_times.py) also counts: delivered URLs per
day feed ``indexnow_batch``'s largest-batch check and, when a daily
provider key is given via ``--indexnow-counts-as``, that provider.

Checks: usage >= warn_at_pct (default 80%) of a verified limit warns;
usage over the limit fails. Unverified/stale limits warn. With no
usage file the tool still reports the verification state of every
quota — that alone is the monthly S6 chore until S0 unblocks consoles.

Usage:
    python3 tools/check_seo_quotas.py [--config data/seo/seo_quotas.json]
        [--usage usage.jsonl] [--indexnow-log indexnow_log.jsonl]
        [--as-of 2027-01-31] [--json] [--strict]
    --strict: exit 1 on over-limit, unverified, or stale quotas.
"""
from __future__ import annotations

import argparse
import json
import math
import os
from collections import defaultdict
from datetime import date, datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_CONFIG = os.path.join(ROOT, "data", "seo", "seo_quotas.json")
PERIODS = ("batch", "day", "month")
# Policy ceilings: config may tighten these, never loosen them.
# warn_at_pct=9999 / stale_after_days=99999 in config used to switch
# the monitor off while still reporting status=ok (closure defect).
MAX_STALE_AFTER_DAYS = 90
MAX_WARN_AT_PCT = 80.0


def load_config(path=DEFAULT_CONFIG):
    with open(path, encoding="utf-8") as fh:
        config = json.load(fh)
    problems = []
    if not isinstance(config, dict):
        return {}, ["config: not a JSON object"]
    providers = config.get("providers") or {}
    if not isinstance(providers, dict):
        problems.append("providers: not an object")
        providers = {}
    stale_after = config.get("stale_after_days", MAX_STALE_AFTER_DAYS)
    if not isinstance(stale_after, (int, float)) or \
            isinstance(stale_after, bool) or \
            not math.isfinite(stale_after) or \
            not 1 <= stale_after <= MAX_STALE_AFTER_DAYS:
        problems.append(
            f"stale_after_days {stale_after!r} outside "
            f"1..{MAX_STALE_AFTER_DAYS} — loosening it disables "
            "re-verification")
    warn_at = config.get("warn_at_pct", MAX_WARN_AT_PCT)
    if not isinstance(warn_at, (int, float)) or \
            isinstance(warn_at, bool) or not math.isfinite(warn_at) \
            or not 0 < warn_at <= MAX_WARN_AT_PCT:
        problems.append(
            f"warn_at_pct {warn_at!r} outside (0, {MAX_WARN_AT_PCT}] "
            "— raising it disables the usage warning")
    for name, row in providers.items():
        if not isinstance(row, dict):
            problems.append(f"{name}: not an object")
            continue
        if row.get("period") not in PERIODS:
            problems.append(f"{name}: period {row.get('period')!r} "
                            f"not in {PERIODS}")
        limit = row.get("limit")
        if limit is not None and (not isinstance(limit, (int, float))
                                  or isinstance(limit, bool)
                                  or not math.isfinite(limit)
                                  or limit <= 0):
            problems.append(f"{name}: limit must be positive or null")
        if row.get("verified_on") and \
                _parse_day(row.get("verified_on")) is None:
            problems.append(f"{name}: verified_on "
                            f"{row.get('verified_on')!r} unparseable")
        if limit is not None and not row.get("source"):
            problems.append(f"{name}: limit set without a source — "
                            "record where it was read")
    return config, problems


def _parse_day(value):
    text = str(value or "").strip()
    if not text:
        return None
    try:
        return date.fromisoformat(text[:10])
    except ValueError:
        return None


def _parse_ts(value):
    text = str(value or "").strip()
    if text.endswith(("Z", "z")):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def load_usage(lines):
    """Usage JSONL -> ({provider: [(day, units)]}, problems)."""
    usage = defaultdict(list)
    problems = []
    for lineno, line in enumerate(lines, 1):
        text = str(line or "").strip()
        if not text:
            continue
        try:
            row = json.loads(text)
        except ValueError:
            problems.append(f"usage line {lineno}: not JSON")
            continue
        if not isinstance(row, dict):
            problems.append(f"usage line {lineno}: not a JSON object")
            continue
        provider = str(row.get("provider") or "").strip()
        ts = _parse_ts(row.get("ts") or row.get("timestamp"))
        units = row.get("units")
        # NaN units used to sail through every comparison and report
        # status=ok at usage_pct=nan (closure defect).
        if not provider or ts is None or not isinstance(units, (int, float)) \
                or isinstance(units, bool) or not math.isfinite(units) \
                or units < 0:
            problems.append(f"usage line {lineno}: needs provider, "
                            "parseable ts, non-negative units")
            continue
        usage[provider].append((ts.date(), float(units)))
    return dict(usage), problems


def usage_from_indexnow(lines):
    """Outbox export -> (daily delivered URLs, largest batch, problems)."""
    daily = defaultdict(float)
    largest = 0
    problems = []
    for lineno, line in enumerate(lines, 1):
        text = str(line or "").strip()
        if not text:
            continue
        try:
            row = json.loads(text)
        except ValueError:
            problems.append(f"indexnow line {lineno}: not JSON")
            continue
        if not isinstance(row, dict):
            problems.append(f"indexnow line {lineno}: not a JSON object")
            continue
        raw_urls = row.get("urls")
        if not isinstance(raw_urls, list) or not all(
                isinstance(u, str) and u.strip() for u in raw_urls):
            problems.append(
                f"indexnow line {lineno}: urls must be a list of "
                "non-empty strings")
            continue
        urls = list(dict.fromkeys(u.strip() for u in raw_urls))
        status = str(row.get("status") or "").strip().lower()
        if status == "delivered":
            # Only delivered batches count against the batch cap; a
            # failed oversized batch never reached the provider.
            largest = max(largest, len(urls))
            ts = _parse_ts(row.get("delivered_at"))
            if ts is None:
                problems.append(f"indexnow line {lineno}: delivered "
                                "without parseable delivered_at")
                continue
            daily[ts.date()] += len(urls)
    return dict(daily), largest, problems


def evaluate(config, usage=None, as_of=None, indexnow_daily=None,
             indexnow_largest_batch=None, indexnow_counts_as=None):
    """Config + observed usage -> per-provider verdicts.

    Status per provider: ok | warn | over | unverified | stale.
    ``unverified``/``stale`` describe the *limit's* trust, ``warn``/
    ``over`` the *usage* against a trusted-enough limit; both are
    reported (a stale limit with high usage is two problems)."""
    as_of = as_of or date.today()
    if not isinstance(config, dict):
        config = {}
    try:
        stale_after = int(config.get("stale_after_days")
                          or MAX_STALE_AFTER_DAYS)
    except (TypeError, ValueError):
        stale_after = MAX_STALE_AFTER_DAYS
    stale_after = min(max(stale_after, 1), MAX_STALE_AFTER_DAYS)
    try:
        warn_at = float(config.get("warn_at_pct") or MAX_WARN_AT_PCT)
    except (TypeError, ValueError):
        warn_at = MAX_WARN_AT_PCT
    if not math.isfinite(warn_at):
        warn_at = MAX_WARN_AT_PCT
    warn_at = min(max(warn_at, 1.0), MAX_WARN_AT_PCT)
    usage = dict(usage or {})
    if indexnow_daily and indexnow_counts_as:
        usage.setdefault(indexnow_counts_as, []).extend(
            sorted(indexnow_daily.items()))
    providers = {}
    providers_cfg = config.get("providers") or {}
    if not isinstance(providers_cfg, dict):
        providers_cfg = {}
    for name, row in providers_cfg.items():
        if not isinstance(row, dict):
            row = {}
        limit = row.get("limit")
        if limit is not None and (not isinstance(limit, (int, float))
                                  or isinstance(limit, bool)
                                  or not math.isfinite(limit)
                                  or limit <= 0):
            limit = None
        verified_on = _parse_day(row.get("verified_on"))
        entry = {
            "label_ar": row.get("label_ar") or name,
            "limit": limit, "period": row.get("period"),
            "source": row.get("source"),
            "verified_on": row.get("verified_on"),
            "verify_where": row.get("verify_where"),
            "flags": [],
        }
        if limit is None:
            entry["flags"].append("unverified")
        elif verified_on is None:
            entry["flags"].append("unverified")
        elif verified_on > as_of:
            # A future verification date used to read as fresh
            # forever (negative age never goes stale).
            entry["flags"].append("unverified")
            entry["future_verified_on"] = True
        elif (as_of - verified_on).days > stale_after:
            entry["flags"].append("stale")
        # Observed usage in the provider's own period bucket.
        observed = None
        if name == "indexnow_batch" and indexnow_largest_batch is not None:
            observed = float(indexnow_largest_batch)
            entry["observed_kind"] = "largest_batch_urls"
        elif usage.get(name):
            buckets = defaultdict(float)
            future_rows = 0
            for day, units in usage[name]:
                if not math.isfinite(units):
                    continue
                if day > as_of:
                    future_rows += 1
                    continue
                # Unknown period buckets by day (summed), never by
                # batch-max: a typo'd period must not undercount.
                key = (day.year, day.month) \
                    if row.get("period") == "month" else \
                    "batch" if row.get("period") == "batch" else day
                if row.get("period") == "batch":
                    buckets[key] = max(buckets[key], units)
                else:
                    buckets[key] += units
            if future_rows:
                entry["future_usage_rows"] = future_rows
                entry["flags"].append("future-usage")
            observed = max(buckets.values()) if buckets else None
            entry["observed_kind"] = f"max_per_{row.get('period')}"
            entry["buckets"] = {str(k): v for k, v in sorted(
                buckets.items(), key=lambda kv: str(kv[0]))}
        entry["observed_max"] = observed
        entry["usage_pct"] = (round(100.0 * observed / limit, 1)
                              if observed is not None and limit else None)
        if entry["usage_pct"] is not None:
            if observed > limit:
                entry["flags"].append("over")
            elif entry["usage_pct"] >= warn_at:
                entry["flags"].append("warn")
        entry["status"] = ("over" if "over" in entry["flags"] else
                           "warn" if "warn" in entry["flags"]
                           or "future-usage" in entry["flags"] else
                           "unverified" if "unverified" in entry["flags"]
                           else "stale" if "stale" in entry["flags"]
                           else "ok")
        providers[name] = entry
    unknown = sorted(set(usage) - set(providers))
    return {"as_of": as_of.isoformat(), "stale_after_days": stale_after,
            "warn_at_pct": warn_at, "providers": providers,
            "unknown_usage_providers": unknown,
            "ok": all(e["status"] == "ok" for e in providers.values())
            and not unknown}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        description="Bing/Yandex/IndexNow/Indexing-API quota monitor")
    parser.add_argument("--config", default=DEFAULT_CONFIG)
    parser.add_argument("--usage", help="usage JSONL (see module doc)")
    parser.add_argument("--indexnow-log", help="IndexNow outbox export")
    parser.add_argument("--indexnow-counts-as",
                        help="provider key the delivered IndexNow URLs "
                             "also count against (e.g. bing_url_submission)")
    parser.add_argument("--as-of", help="YYYY-MM-DD (default today)")
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args(argv)

    config, problems = load_config(args.config)
    usage, daily, largest = {}, None, None
    if args.usage:
        with open(args.usage, encoding="utf-8", errors="replace") as fh:
            usage, probs = load_usage(fh.readlines())
        problems += probs
    if args.indexnow_log:
        with open(args.indexnow_log, encoding="utf-8",
                  errors="replace") as fh:
            daily, largest, probs = usage_from_indexnow(fh.readlines())
        problems += probs
    as_of = _parse_day(args.as_of) if args.as_of else None
    if args.as_of and as_of is None:
        parser.error("--as-of must be YYYY-MM-DD")
    if as_of and as_of > date.today():
        parser.error("--as-of cannot be in the future")
    report = evaluate(config, usage=usage, as_of=as_of,
                      indexnow_daily=daily,
                      indexnow_largest_batch=largest,
                      indexnow_counts_as=args.indexnow_counts_as)
    report["problems"] = problems
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        for name, entry in report["providers"].items():
            usage_text = (f"observed_max={entry['observed_max']} "
                          f"({entry['usage_pct']}%)"
                          if entry["observed_max"] is not None
                          else "no usage data")
            print(f"{name}: status={entry['status']} "
                  f"limit={entry['limit']}/{entry['period']} "
                  f"verified_on={entry['verified_on']} {usage_text}")
            if entry["status"] in ("unverified", "stale"):
                print(f"  verify: {entry['verify_where']}")
        for name in report["unknown_usage_providers"]:
            print(f"PROBLEM: usage for unknown provider {name!r} "
                  "(not in config)")
        for problem in problems:
            print(f"PROBLEM: {problem}")
    if problems or report["unknown_usage_providers"]:
        return 1
    if args.strict and not report["ok"]:
        return 1
    if any(e["status"] == "over" for e in report["providers"].values()):
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
