"""SEO S6 slice A tests: indexing times, quota monitor, monthly report."""
import argparse
import json
import os
import sys
from datetime import date

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import check_indexing_times as idx  # noqa: E402
import check_seo_quotas as quotas  # noqa: E402
import seo_monthly_report as report  # noqa: E402

EVENTS = [
    '{"url": "https://x.example/listing/a", "event": "publish", '
    '"ts": "2027-01-15T10:00:00Z"}',
    '{"url": "https://x.example/listing/a", "event": "notify", '
    '"ts": "2027-01-15T10:05:00Z"}',
    '{"url": "https://x.example/listing/a", "event": "crawl", '
    '"engine": "bing", "ts": "2027-01-15T12:00:00Z"}',
    '{"url": "https://x.example/listing/b", "event": "publish", '
    '"ts": "2027-01-15T10:00:00Z"}',
    '{"url": "https://x.example/listing/b", "event": "crawl", '
    '"engine": "bing", "ts": "2027-01-17T10:00:00Z"}',
    '{"url": "https://x.example/listing/c", "event": "publish", '
    '"ts": "2027-01-15T10:00:00Z"}',
]


def test_indexing_times_median_p90_and_uncrawled():
    events, problems = idx.load_events(EVENTS)
    assert problems == []
    result = idx.analyze(events)
    bing = result["engines"]["bing"]
    stats = bing["publish_to_crawl"]
    assert stats["n"] == 2
    assert stats["median_hours"] == 25.0  # (2h + 48h) / 2
    assert stats["p90_hours"] == 48.0
    assert stats["within"]["24h"] == 50.0
    assert bing["notify_to_crawl"]["n"] == 1  # only /a was notified
    assert bing["published_not_crawled"] == 1  # /c
    assert result["anomalies"] == []


def test_indexing_times_anomaly_and_bad_lines_are_named():
    events, problems = idx.load_events(EVENTS + [
        '{"url": "https://x.example/listing/a", "event": "crawl", '
        '"engine": "google", "ts": "2027-01-15T09:00:00Z"}',
        "not json",
        '{"url": "https://x.example/listing/d", "event": "crawl", '
        '"ts": "2027-01-15T10:00:00Z"}',
    ])
    assert len(problems) == 2
    result = idx.analyze(events)
    assert result["engines"]["google"]["publish_to_crawl"] is None
    assert any("google" in a for a in result["anomalies"])


def test_indexnow_log_feeds_notify_and_summary():
    lines = [json.dumps({
        "urls": ["https://x.example/listing/a",
                 "https://x.example/listing/b"],
        "status": "delivered", "trigger": "listing_change",
        "created_at": "2027-01-15T10:00:00Z",
        "delivered_at": "2027-01-15T10:01:00Z"}),
        json.dumps({"urls": ["https://x.example/listing/c"],
                    "status": "failed", "trigger": "listing_change",
                    "created_at": "2027-01-15T10:00:00Z"})]
    events, summary, problems = idx.load_indexnow_log(lines)
    assert problems == []
    assert summary["by_status"] == {"delivered": 1, "failed": 1}
    assert summary["delivered_urls"] == 2
    assert len(events) == 2
    assert all(e["event"] == "notify" for e in events)


def test_access_log_first_crawl_per_engine_path():
    lines = [
        '1.2.3.4 - - [15/Jan/2027:12:00:00 +0000] "GET /listing/a '
        'HTTP/1.1" 200 123 "-" "Mozilla/5.0 (compatible; bingbot/2.0)"',
        '1.2.3.4 - - [15/Jan/2027:13:00:00 +0000] "GET /listing/a '
        'HTTP/1.1" 200 123 "-" "Mozilla/5.0 (compatible; bingbot/2.0)"',
        '1.2.3.4 - - [15/Jan/2027:12:30:00 +0000] "GET /robots.txt '
        'HTTP/1.1" 200 123 "-" "Googlebot/2.1"',
    ]
    events, stats = idx.crawl_events_from_access_log(lines)
    assert stats["parsed_lines"] == 3
    assert len(events) == 1  # robots.txt excluded, re-crawl not first
    assert events[0]["engine"] == "bing"
    assert events[0]["ts"].hour == 12


def _config():
    config, problems = quotas.load_config()
    assert problems == []
    return config


def test_quota_config_honest_unverified_and_stale():
    result = quotas.evaluate(_config(), as_of=date(2027, 6, 1))
    providers = result["providers"]
    # Per-site quotas are null until the owner reads them in console.
    assert providers["bing_url_submission"]["status"] == "unverified"
    assert providers["yandex_indexnow"]["status"] == "unverified"
    # Default Indexing-API limit recorded but not console-verified.
    assert providers["google_indexing_api"]["status"] == "unverified"
    # Code-enforced batch cap verified 2026-12-10 -> stale by 2027-06.
    assert providers["indexnow_batch"]["status"] == "stale"
    assert result["ok"] is False


def test_quota_usage_warn_over_and_unknown():
    config = {"stale_after_days": 90, "warn_at_pct": 80, "providers": {
        "bing_url_submission": {"limit": 100, "period": "day",
                                "source": "console",
                                "verified_on": "2027-01-01"}}}
    usage, problems = quotas.load_usage([
        '{"provider": "bing_url_submission", '
        '"ts": "2027-01-10T10:00:00Z", "units": 85}',
        '{"provider": "nope", "ts": "2027-01-10T10:00:00Z", '
        '"units": 1}'])
    assert problems == []
    result = quotas.evaluate(config, usage=usage, as_of=date(2027, 1, 31))
    entry = result["providers"]["bing_url_submission"]
    assert entry["status"] == "warn" and entry["usage_pct"] == 85.0
    assert result["unknown_usage_providers"] == ["nope"]
    usage["bing_url_submission"].append((date(2027, 1, 10), 30.0))
    result = quotas.evaluate(config, usage=usage, as_of=date(2027, 1, 31))
    assert result["providers"]["bing_url_submission"]["status"] == "over"


def _args(**over):
    base = dict(indexnow_log=None, events=None, access_log=[],
                crawler_log=[], landing_inventory=None,
                citation_sheet=None, quota_usage=None)
    base.update(over)
    return argparse.Namespace(**base)


def test_monthly_report_honest_without_live_data(tmp_path):
    data = report.collect(_args(
        landing_inventory=str(tmp_path / "absent.json")),
        date(2026, 12, 10))
    text = report.render(data)
    assert "تقرير SEO الشهري — 2026-12-10" in text
    assert report.NO_DATA in text
    # Keyword census is real code data and must appear.
    assert str(data["keywords"]["summary"]["rows"]) in text
    # No winner-expansion decision without GSC/citation data.
    assert "لا قرار «توسيع فائزين»" in text
    # GSC table stays blank, never zero-filled.
    assert "| Google (GSC) | — |" in text


def test_monthly_report_thin_prune_list_from_inventory(tmp_path):
    inventory = tmp_path / "landing_inventory.json"
    inventory.write_text(json.dumps([
        {"url": "https://x.example/city/a/cars",
         "page_type": "city-category", "count": 3,
         "distinct_sellers": 2},
        {"url": "https://x.example/city/b/cars",
         "page_type": "city-category", "count": 20,
         "distinct_sellers": 5},
        {"url": "https://x.example/bogus", "page_type": "nope",
         "count": 1, "distinct_sellers": 1},
    ]), encoding="utf-8")
    data = report.collect(_args(landing_inventory=str(inventory)),
                          date(2027, 1, 31))
    inv = data["landing"]["inventory"]
    assert inv["by_state"] == {"thin": 1, "indexable": 1}
    assert len(inv["problems"]) == 1
    text = report.render(data)
    assert "قائمة التقليم" in text
    assert "https://x.example/city/a/cars" in text
    assert any("تقليم" in d for d in report.decisions(data))


def test_monthly_report_with_indexnow_and_events(tmp_path):
    indexnow = tmp_path / "indexnow_log.jsonl"
    indexnow.write_text(json.dumps({
        "urls": ["https://x.example/listing/a"], "status": "delivered",
        "trigger": "listing_change",
        "created_at": "2027-01-15T10:00:00Z",
        "delivered_at": "2027-01-15T10:01:00Z"}) + "\n",
        encoding="utf-8")
    events = tmp_path / "indexing_events.jsonl"
    events.write_text("\n".join(EVENTS[:3]) + "\n", encoding="utf-8")
    data = report.collect(_args(indexnow_log=str(indexnow),
                                events=str(events)), date(2027, 1, 31))
    text = report.render(data)
    assert "سُلّم 1" in text
    assert "publish_to_crawl" in text
    assert data["indexing"]["engines"]["bing"]["publish_to_crawl"]["n"] == 1


# --- S6 closure re-review: adversarial regressions ---

def test_indexnow_urls_string_is_not_counted_per_character():
    events, summary, problems = idx.load_indexnow_log([
        '{"urls": "https://x.example/abc", "status": "delivered", '
        '"delivered_at": "2026-12-01T00:00:00Z"}'])
    assert events == [] and summary["urls"] == 0 and problems


def test_indexing_query_string_keeps_markets_apart():
    events, problems = idx.load_events([
        '{"url": "https://x.example/category/cars?country_code=SA", '
        '"event": "publish", "ts": "2026-12-01T00:00:00Z"}',
        '{"url": "https://x.example/category/cars?country_code=EG", '
        '"event": "crawl", "engine": "bing", '
        '"ts": "2026-12-01T01:00:00Z"}'])
    result = idx.analyze(events)
    assert result["paths_seen"] == 2
    assert result["engines"]["bing"]["publish_to_crawl"] is None


def test_indexnow_notify_does_not_invent_google_interval():
    events, _ = idx.load_events([
        '{"url": "https://x.example/a", "event": "publish", '
        '"ts": "2026-12-01T00:00:00Z"}',
        '{"url": "https://x.example/a", "event": "notify", '
        '"ts": "2026-12-01T00:01:00Z"}',
        '{"url": "https://x.example/a", "event": "crawl", '
        '"engine": "google", "ts": "2026-12-01T02:00:00Z"}',
        '{"url": "https://x.example/a", "event": "crawl", '
        '"engine": "bing", "ts": "2026-12-01T02:00:00Z"}'])
    result = idx.analyze(events)
    assert result["engines"]["google"]["notify_to_crawl"] is None
    assert result["engines"]["bing"]["notify_to_crawl"]["n"] == 1


def test_future_events_and_invented_engine_rejected():
    from datetime import datetime, timezone
    as_of = datetime(2026, 12, 10, tzinfo=timezone.utc)
    events, problems = idx.load_events([
        '{"url": "https://x.example/a", "event": "publish", '
        '"ts": "2099-01-01T00:00:00Z"}',
        '{"url": "https://x.example/a", "event": "crawl", '
        '"engine": "invented", "ts": "2026-12-01T00:00:00Z"}'],
        as_of=as_of)
    assert events == [] and len(problems) == 2


def test_quota_nan_future_verified_and_config_loosening():
    usage, problems = quotas.load_usage([
        '{"provider": "p", "ts": "2026-12-01T00:00:00Z", '
        '"units": NaN}', '[1, 2]'])
    assert usage == {} and len(problems) == 2
    config = {"warn_at_pct": 9999, "stale_after_days": 99999,
              "providers": {"p": {"limit": 10, "period": "day",
                                  "source": "s",
                                  "verified_on": "2099-01-01"}}}
    entry = quotas.evaluate(
        config, usage={"p": [(date(2026, 12, 1), 9.9)]},
        as_of=date(2026, 12, 10))["providers"]["p"]
    assert entry["status"] != "ok"  # future verification + warn cap
    assert "unverified" in entry["flags"]


def test_monthly_empty_inventory_is_not_zero_thin(tmp_path):
    inventory = tmp_path / "landing_inventory.json"
    inventory.write_text("[]", encoding="utf-8")
    data = report.collect(_args(landing_inventory=str(inventory)),
                          date(2026, 12, 10))
    assert data["landing"]["inventory"]["problems"]
    assert any("فارغ" in d for d in report.decisions(data))
    assert not any("لا صفحات هبوط رقيقة في الجرد" in d
                   for d in report.decisions(data))


def test_monthly_malformed_inventory_and_missing_inputs_named(tmp_path):
    inventory = tmp_path / "landing_inventory.json"
    inventory.write_text('{"foo": 1}', encoding="utf-8")
    data = report.collect(_args(
        landing_inventory=str(inventory),
        indexnow_log=str(tmp_path / "absent.jsonl"),
        citation_sheet=str(tmp_path / "absent.csv")),
        date(2026, 12, 10))
    assert data["landing"]["inventory"]["problems"]
    assert len(data["input_problems"]) == 2
    assert "مشكلة مدخلات" in report.render(data)
