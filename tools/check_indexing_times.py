#!/usr/bin/env python3
"""SEO S6: publish -> notify -> crawl ( -> index) timing from our own logs.

The plan's per-engine indexing-time ranges are reference ranges, not
promises; S6 replaces them with measured numbers. This tool computes
those numbers from log files the owner/operator exports — it never
fetches anything and never invents a timestamp.

Input formats (all optional, combinable):

1. Events JSONL (``--events FILE``), one JSON object per line::

       {"url": "https://example.com/listing/x", "event": "publish",
        "ts": "2027-01-15T10:00:00Z"}
       {"url": "...", "event": "notify", "engine": "indexnow",
        "ts": "2027-01-15T10:00:20Z"}
       {"url": "...", "event": "crawl", "engine": "bing",
        "ts": "2027-01-15T11:30:00Z"}
       {"url": "...", "event": "index", "engine": "google",
        "ts": "2027-01-16T09:00:00Z"}

   ``event`` in publish|notify|crawl|index; ``engine`` required for
   crawl/index, defaults to ``indexnow`` for notify. ``ts`` is ISO-8601
   (``Z`` or offset; naive values are read as UTC and flagged).
   Alternative key spellings accepted: ``timestamp``/``time`` for
   ``ts``, ``type`` for ``event``.

2. IndexNow outbox export JSONL (``--indexnow-log FILE``): rows as
   stored by ``backend/seo_submitter.py`` —
   ``{"urls": [...], "status": "delivered", "trigger": "...",
   "created_at": ISO, "delivered_at": ISO}``. ``created_at`` becomes a
   notify-queued event and ``delivered_at`` (delivered rows only) the
   notify event, per URL. There is no publish timestamp in the outbox,
   so publish->notify needs the events file (or stays unmeasured).

3. Access log (``--access-log FILE``, repeatable): nginx/Apache
   combined or JSON lines, parsed by
   ``seo_surfaces.parse_access_log_line``. The first hit per
   (engine, path) from a search/retrieval bot becomes a crawl event.
   Bot->engine: Googlebot->google, Bingbot->bing, YandexBot->yandex,
   DuckDuckBot->duckduckgo, Baiduspider->baidu, Applebot->apple,
   OAI-SearchBot->openai, PerplexityBot->perplexity,
   Claude-SearchBot->claude. Paths are matched to event URLs by path
   component, so a host mismatch does not lose the crawl.

Output: per engine, publish->crawl and notify->crawl (and
publish->index when index events exist): n, median, p90, min, max
hours, share crawled within 1h/24h/7d, plus published-but-not-crawled
count. Negative intervals (clock skew / bad export) are counted as
anomalies and excluded from the statistics, never silently dropped.
URLs with no publish event cannot contribute publish-based intervals;
they are counted, not guessed.

Usage:
    python3 tools/check_indexing_times.py --events data/seo/indexing_events.jsonl
    python3 tools/check_indexing_times.py --indexnow-log data/seo/indexnow_log.jsonl \
        --access-log access.log --json
    python3 tools/check_indexing_times.py --events ev.jsonl --strict
        (exit 1 on anomalies or when nothing measurable was found)
"""
from __future__ import annotations

import argparse
import json
import os
import statistics
import sys
from collections import defaultdict
from datetime import datetime, timezone
from urllib.parse import urlparse

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))
import seo_surfaces as seo  # noqa: E402

EVENTS = ("publish", "notify", "crawl", "index")
BOT_ENGINE = {
    "Googlebot": "google", "Bingbot": "bing", "YandexBot": "yandex",
    "DuckDuckBot": "duckduckgo", "Baiduspider": "baidu",
    "Applebot": "apple", "OAI-SearchBot": "openai",
    "PerplexityBot": "perplexity", "Claude-SearchBot": "claude",
}
WINDOWS_HOURS = (1, 24, 24 * 7)
# Engines a crawl/index event may name. An invented engine string is a
# bad export, not a new measurement column.
ENGINES = ("google", "bing", "yandex", "duckduckgo", "baidu", "apple",
           "openai", "perplexity", "claude", "seznam", "naver")
# IndexNow participants an IndexNow notify can plausibly precede a
# crawl for. Google is NOT an IndexNow participant: pooling every
# notify anchor into every engine invented a Google notify->crawl
# interval out of an IndexNow delivery (closure defect).
INDEXNOW_ENGINES = ("bing", "yandex", "seznam", "naver")


def parse_ts(value):
    """ISO-8601 -> aware datetime, or None. Naive is read as UTC."""
    text = str(value or "").strip()
    if not text:
        return None
    if text.endswith(("Z", "z")):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        for fmt in ("%d/%b/%Y:%H:%M:%S %z", "%d/%b/%Y:%H:%M:%S"):
            try:
                parsed = datetime.strptime(text, fmt)
                break
            except ValueError:
                continue
        else:
            return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _path_of(url):
    # Keep the query string: /category/cars?country_code=SA and
    # ?country_code=EG are different landings in different markets.
    # Path-only matching merged them into one invented interval
    # (closure defect).
    parsed = urlparse(str(url or ""))
    path = parsed.path or str(url or "")
    return f"{path}?{parsed.query}" if parsed.query else path


def _future(ts, as_of):
    return as_of is not None and ts > as_of


def load_events(lines, as_of=None):
    """Events-JSONL lines -> (events, problems). Event dicts are
    {url, path, event, engine, ts(datetime)}."""
    events, problems = [], []
    for lineno, line in enumerate(lines, 1):
        text = str(line or "").strip()
        if not text:
            continue
        try:
            row = json.loads(text)
        except ValueError:
            problems.append(f"line {lineno}: not JSON")
            continue
        if not isinstance(row, dict):
            problems.append(f"line {lineno}: not a JSON object")
            continue
        kind = str(row.get("event") or row.get("type") or "").strip().lower()
        if not isinstance(row.get("url"), str) or not row["url"].strip():
            problems.append(f"line {lineno}: missing url")
            continue
        url = row["url"].strip()
        ts = parse_ts(row.get("ts") or row.get("timestamp")
                      or row.get("time"))
        if kind not in EVENTS:
            problems.append(f"line {lineno}: event {kind!r} not in {EVENTS}")
            continue
        if ts is None:
            problems.append(f"line {lineno}: unparseable ts")
            continue
        engine = str(row.get("engine") or "").strip().lower()
        if kind == "notify" and not engine:
            engine = "indexnow"
        if kind in ("crawl", "index") and engine not in ENGINES:
            problems.append(
                f"line {lineno}: {kind} engine {engine!r} not in {ENGINES}")
            continue
        if kind == "notify" and engine not in ("indexnow",) + ENGINES:
            problems.append(
                f"line {lineno}: notify engine {engine!r} unknown")
            continue
        if _future(ts, as_of):
            problems.append(
                f"line {lineno}: ts {ts.isoformat()} is after the "
                f"as-of cutoff — future events are not measurements")
            continue
        events.append({"url": url, "path": _path_of(url), "event": kind,
                       "engine": engine, "ts": ts})
    return events, problems


def load_indexnow_log(lines, as_of=None):
    """IndexNow outbox export -> notify events + delivery summary."""
    events, problems = [], []
    summary = {"rows": 0, "by_status": {}, "by_trigger": {},
               "urls": 0, "delivered_urls": 0}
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
        summary["rows"] += 1
        status = str(row.get("status") or "unknown").strip().lower()
        trigger = str(row.get("trigger") or "unknown")
        summary["by_status"][status] = summary["by_status"].get(status, 0) + 1
        summary["by_trigger"][trigger] = \
            summary["by_trigger"].get(trigger, 0) + 1
        raw_urls = row.get("urls")
        if not isinstance(raw_urls, list) or not all(
                isinstance(u, str) and u.strip() for u in raw_urls):
            # A string here used to be iterated per character,
            # inventing one URL per letter (closure defect).
            problems.append(
                f"indexnow line {lineno}: urls must be a list of "
                "non-empty strings")
            continue
        urls = list(dict.fromkeys(u.strip() for u in raw_urls))
        summary["urls"] += len(urls)
        delivered = parse_ts(row.get("delivered_at")) \
            if status == "delivered" else None
        if status == "delivered":
            summary["delivered_urls"] += len(urls)
            if delivered is None:
                problems.append(
                    f"indexnow line {lineno}: delivered without "
                    "parseable delivered_at")
                continue
            if _future(delivered, as_of):
                problems.append(
                    f"indexnow line {lineno}: delivered_at is after "
                    "the as-of cutoff — not a measurement yet")
                summary["delivered_urls"] -= len(urls)
                continue
            for url in urls:
                events.append({"url": url, "path": _path_of(url),
                               "event": "notify", "engine": "indexnow",
                               "ts": delivered})
    return events, summary, problems


def crawl_events_from_access_log(lines, as_of=None):
    """First bot hit per (engine, path) -> crawl events."""
    first = {}
    total = parsed = 0
    for line in lines:
        total += 1
        row = seo.parse_access_log_line(line)
        if row is None:
            continue
        parsed += 1
        bot, _kind = seo.classify_user_agent(row["user_agent"])
        engine = BOT_ENGINE.get(bot or "")
        # Unknown status is not a successful crawl; it used to count.
        if not engine or row["status"] not in (200, 301, 302, 304):
            continue
        path = row["path"]
        if path.split("?")[0] == "/robots.txt":
            continue
        ts = parse_ts(row["ts"])
        if ts is None or _future(ts, as_of):
            continue
        key = (engine, path)
        if key not in first or ts < first[key]["ts"]:
            first[key] = {"url": path, "path": path, "event": "crawl",
                          "engine": engine, "ts": ts}
    return list(first.values()), {"lines": total, "parsed_lines": parsed}


def _stats(hours):
    if not hours:
        return None
    ordered = sorted(hours)
    # Nearest-rank p90: honest for small n, no interpolation invention.
    p90 = ordered[min(len(ordered) - 1,
                       max(0, int(0.9 * len(ordered) + 0.999999) - 1))]
    return {
        "n": len(ordered),
        "median_hours": round(statistics.median(ordered), 3),
        "p90_hours": round(p90, 3),
        "min_hours": round(ordered[0], 3),
        "max_hours": round(ordered[-1], 3),
        "within": {f"{w}h": round(
            100.0 * sum(1 for h in ordered if h <= w) / len(ordered), 1)
            for w in WINDOWS_HOURS},
    }


def analyze(events):
    """Events -> per-engine interval stats + anomaly/uncrawled counts.

    Earliest publish and earliest notify per path are the anchors;
    earliest crawl/index per (engine, path) is the endpoint (a later
    re-crawl is freshness, not first discovery)."""
    publish = {}
    notify = {}  # engine -> path -> earliest ts
    endpoints = defaultdict(dict)  # (kind, engine) -> path -> ts
    paths = set()
    for ev in events:
        paths.add(ev["path"])
        if ev["event"] == "publish":
            if ev["path"] not in publish or ev["ts"] < publish[ev["path"]]:
                publish[ev["path"]] = ev["ts"]
        elif ev["event"] == "notify":
            bucket = notify.setdefault(ev.get("engine") or "indexnow", {})
            if ev["path"] not in bucket or ev["ts"] < bucket[ev["path"]]:
                bucket[ev["path"]] = ev["ts"]
        else:
            bucket = endpoints[(ev["event"], ev["engine"])]
            if ev["path"] not in bucket or ev["ts"] < bucket[ev["path"]]:
                bucket[ev["path"]] = ev["ts"]

    anomalies = []
    engines = {}
    engine_names = sorted({engine for _kind, engine in endpoints})
    for engine in engine_names:
        entry = {}
        for kind, label in (("crawl", "crawl"), ("index", "index")):
            bucket = endpoints.get((kind, engine), {})
            if not bucket:
                continue
            notify_anchor = {}
            for source in (engine,) + (("indexnow",)
                                       if engine in INDEXNOW_ENGINES
                                       else ()):
                for path, ts in notify.get(source, {}).items():
                    if path not in notify_anchor or \
                            ts < notify_anchor[path]:
                        notify_anchor[path] = ts
            for anchor_name, anchor in (("publish", publish),
                                        ("notify", notify_anchor)):
                hours = []
                for path, ts in bucket.items():
                    start = anchor.get(path)
                    if start is None:
                        continue
                    if anchor_name == "notify" and path in publish \
                            and start < publish[path]:
                        anomalies.append(
                            f"{engine} notify before publish: {path} "
                            f"({round((start - publish[path]).total_seconds() / 3600.0, 3)}h)")
                        continue
                    delta = (ts - start).total_seconds() / 3600.0
                    if delta < 0:
                        anomalies.append(
                            f"{engine} {label} before {anchor_name}: "
                            f"{path} ({round(delta, 3)}h)")
                        continue
                    hours.append(delta)
                entry[f"{anchor_name}_to_{label}"] = _stats(hours)
            entry[f"{label}ed_paths"] = len(bucket)
        crawled = endpoints.get(("crawl", engine), {})
        entry["published_not_crawled"] = sum(
            1 for path in publish if path not in crawled)
        engines[engine] = entry

    return {
        "paths_seen": len(paths),
        "published_paths": len(publish),
        "notified_paths": len({path for bucket in notify.values()
                                for path in bucket}),
        "paths_without_publish": len(paths - set(publish)),
        "engines": engines,
        "anomalies": anomalies,
    }


def _read(path):
    with open(path, encoding="utf-8", errors="replace") as fh:
        return fh.readlines()


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        description="publish->notify->crawl timing from exported logs")
    parser.add_argument("--events", help="events JSONL (see module doc)")
    parser.add_argument("--indexnow-log",
                        help="IndexNow outbox export JSONL")
    parser.add_argument("--access-log", action="append", default=[],
                        help="access log file (repeatable)")
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--as-of", help="YYYY-MM-DD cutoff (default "
                        "today); later timestamps are future-dated "
                        "problems, not measurements")
    parser.add_argument("--strict", action="store_true",
                        help="exit 1 on anomalies / nothing measurable")
    args = parser.parse_args(argv)
    if not (args.events or args.indexnow_log or args.access_log):
        parser.error("give at least one of --events / --indexnow-log / "
                     "--access-log")

    from datetime import date, time
    try:
        as_of_day = date.fromisoformat(args.as_of) if args.as_of \
            else date.today()
    except ValueError:
        parser.error("--as-of must be YYYY-MM-DD")
    if as_of_day > date.today():
        parser.error("--as-of cannot be in the future")
    as_of = datetime.combine(as_of_day, time.max, tzinfo=timezone.utc)
    events, problems = [], []
    extra = {}
    if args.events:
        loaded, probs = load_events(_read(args.events), as_of=as_of)
        events += loaded
        problems += probs
    if args.indexnow_log:
        loaded, summary, probs = load_indexnow_log(
            _read(args.indexnow_log), as_of=as_of)
        events += loaded
        problems += probs
        extra["indexnow"] = summary
    for path in args.access_log:
        loaded, log_stats = crawl_events_from_access_log(
            _read(path), as_of=as_of)
        events += loaded
        extra.setdefault("access_logs", []).append(
            {"file": path, **log_stats})

    report = analyze(events)
    report["problems"] = problems
    report.update(extra)
    measurable = any(
        stats for entry in report["engines"].values()
        for key, stats in entry.items() if key.endswith(("_to_crawl",
                                                        "_to_index")))
    report["measurable"] = bool(measurable)

    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print(f"paths seen: {report['paths_seen']} "
              f"(published {report['published_paths']}, "
              f"notified {report['notified_paths']}, "
              f"without publish {report['paths_without_publish']})")
        if not report["engines"]:
            print("no crawl/index events: indexing time is NOT measured "
                  "yet (no data, not zero)")
        for engine, entry in report["engines"].items():
            for key in ("publish_to_crawl", "notify_to_crawl",
                         "publish_to_index", "notify_to_index"):
                stats = entry.get(key)
                if stats:
                    within = " ".join(
                        f"<={w}:{pct}%" for w, pct in
                        stats["within"].items())
                    print(f"{engine} {key}: n={stats['n']} "
                          f"median={stats['median_hours']}h "
                          f"p90={stats['p90_hours']}h "
                          f"min={stats['min_hours']}h "
                          f"max={stats['max_hours']}h {within}")
                elif key in entry:
                    print(f"{engine} {key}: no anchored pairs "
                          "(missing publish/notify timestamps)")
            print(f"{engine} published_not_crawled: "
                  f"{entry['published_not_crawled']}")
        for problem in problems:
            print(f"PROBLEM: {problem}")
        for anomaly in report["anomalies"]:
            print(f"ANOMALY: {anomaly}")
    if args.strict and (problems or report["anomalies"]
                        or not report["measurable"]):
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
