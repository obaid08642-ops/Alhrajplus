"""Phase 7 slice 7B: AI usage report aggregation (ai_usage_events)."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from ai_usage_report import aggregate_events, load_prices  # noqa: E402

EVENTS = [
    {"request_id": "r1", "operation": "listing_autofill", "provider": "gemini",
     "model": "gemini-2.5-flash", "status": "success", "prompt_tokens": 0,
     "completion_tokens": 0, "duration_ms": 900, "created_at": "2026-12-09T10:00:00+00:00"},
    {"request_id": "r2", "operation": "assistant", "provider": "grok",
     "model": "grok-3-mini", "status": "success", "prompt_tokens": 1000,
     "completion_tokens": 500, "duration_ms": 400, "created_at": "2026-12-10T10:00:00+00:00"},
    {"request_id": "r2", "operation": "assistant", "provider": "gemini",
     "model": "gemini-2.5-flash", "status": "error", "prompt_tokens": 0,
     "completion_tokens": 0, "duration_ms": 200, "error_type": "TimeoutError",
     "created_at": "2026-12-10T10:00:01+00:00"},
]


def test_totals_and_dimensions():
    report = aggregate_events(EVENTS, days=30, prices={})
    assert report["totals"]["requests"] == 3
    assert report["totals"]["unique_requests"] == 2
    assert report["totals"]["success"] == 2
    assert report["totals"]["errors"] == 1
    assert report["totals"]["total_tokens"] == 1500
    assert report["totals"]["zero_token_events"] == 2
    assert report["pricing_configured"] is False
    assert report["totals"]["cost_usd"] is None  # never invented
    ops = {row["operation"]: row for row in report["by_operation"]}
    assert ops["assistant"]["requests"] == 2
    assert ops["listing_autofill"]["requests"] == 1
    days = [row["day"] for row in report["by_day"]]
    assert days == ["2026-12-09", "2026-12-10"]
    models = {row["provider_model"] for row in report["by_model"]}
    assert models == {"gemini/gemini-2.5-flash", "grok/grok-3-mini"}
    assert report["error_types"] == [{"error_type": "TimeoutError", "count": 1}]


def test_cost_only_from_configured_rates():
    prices = load_prices('{"grok": {"input_per_1m": 1.0, "output_per_1m": 2.0}}')
    report = aggregate_events(EVENTS, days=30, prices=prices)
    # 1000 input @ $1/1M + 500 output @ $2/1M = $0.002
    assert report["totals"]["cost_usd"] == 0.002
    assert report["pricing_configured"] is True
    ops = {row["operation"]: row for row in report["by_operation"]}
    assert ops["listing_autofill"]["cost_usd"] is None  # gemini unpriced


def test_model_rate_wins_over_provider_and_bad_json_is_empty():
    prices = load_prices('{"grok": {"input_per_1m": 9, "output_per_1m": 9},'
                         ' "grok-3-mini": {"input_per_1m": 1, "output_per_1m": 1}}')
    report = aggregate_events(EVENTS, days=7, prices=prices)
    assert report["totals"]["cost_usd"] == 0.0015
    assert load_prices("not json") == {}
    assert load_prices('{"x": {"input_per_1m": "bad"}}') == {}


def test_empty_events():
    report = aggregate_events([], days=30, prices={})
    assert report["totals"]["requests"] == 0
    assert report["totals"]["success_rate"] is None
    assert report["by_operation"] == []


def test_huge_or_infinite_configured_rates_are_dropped_not_crash():
    import json as _json
    huge = _json.dumps({"gemini": {"input_per_1m": 10 ** 400,
                                   "output_per_1m": 2}})
    assert load_prices(huge) == {}
    assert load_prices('{"gemini": {"input_per_1m": 1e400,'
                       ' "output_per_1m": 2}}') == {}
    assert load_prices('{"gemini": {"input_per_1m": 0.3,'
                       ' "output_per_1m": 2.5}}') == {"gemini": (0.3, 2.5)}
