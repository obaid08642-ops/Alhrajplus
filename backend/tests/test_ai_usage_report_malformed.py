"""Malformed stored AI-usage rows/config must not crash the admin report.

Huge ints crashed str() (4300-digit limit) in label fields and
OverflowError'd the cost/average math via token/duration counts;
directly-passed malformed prices crashed or poisoned cost with inf;
a bool rate in AI_USAGE_PRICES_JSON minted a 1.0 rate.
"""
import ai_usage_report as m

HUGE = 10 ** 5000


def test_huge_int_labels_do_not_crash():
    out = m.aggregate_events(
        [{"operation": HUGE, "provider": HUGE, "model": HUGE,
          "created_at": HUGE, "request_id": HUGE,
          "status": "error", "error_type": HUGE}],
        days=7, prices={})
    assert out["events_scanned"] == 1
    assert out["by_operation"][0]["operation"] == "unknown"
    assert out["totals"]["unique_requests"] == 0
    assert out["error_types"] == [{"error_type": "unknown", "count": 1}]


def test_huge_counts_are_malformed_not_overflow():
    out = m.aggregate_events(
        [{"provider": "g", "prompt_tokens": 10 ** 400,
          "completion_tokens": "999999999999999999999",
          "duration_ms": 10 ** 400, "status": "success"}],
        days=7, prices={"g": (1.0, 1.0)})
    assert out["totals"]["malformed_events"] == 1
    assert out["totals"]["prompt_tokens"] == 0
    assert out["totals"]["avg_duration_ms"] == 0
    assert out["totals"]["cost_usd"] == 0.0


def test_malformed_direct_prices_fail_closed():
    for prices in ("abc", {"g": "xy"}, {"g": (float("inf"), 1)},
                   {"g": (True, 1)}, {"g": (None, 1)}, {1: (1, 1)}):
        out = m.aggregate_events(
            [{"provider": "g", "prompt_tokens": 5, "status": "success"}],
            days=7, prices=prices)
        assert out["pricing_configured"] is False
        assert out["totals"]["cost_usd"] is None


def test_bool_rate_in_env_prices_is_not_a_rate():
    assert m.load_prices(
        '{"g": {"input_per_1m": true, "output_per_1m": 2}}') == {}
    assert m.load_prices(
        '{"g": {"input_per_1m": 0.3, "output_per_1m": 2.5}}') == {
        "g": (0.3, 2.5)}


def test_healthy_report_unchanged():
    out = m.aggregate_events(
        [{"operation": "chat", "provider": "g", "model": "m1",
          "status": "success", "prompt_tokens": 1_000_000,
          "completion_tokens": 500_000, "duration_ms": 200,
          "request_id": "r1", "created_at": "2026-12-20T00:00:00"}],
        days=7, prices={"g": (0.3, 2.5)})
    assert out["days"] == 7
    assert out["totals"]["cost_usd"] == 1.55
    assert out["totals"]["unique_requests"] == 1
    assert out["totals"]["avg_duration_ms"] == 200
    assert out["by_day"][0]["day"] == "2026-12-20"
    assert out["totals"]["malformed_events"] == 0
