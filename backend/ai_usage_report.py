"""Admin AI-usage report over ``ai_usage_events`` (Phase 7 slice 7B).

The orchestrator has recorded one event per provider attempt since the
AI rotation work (operation/provider/model/status/tokens/duration), but
nothing ever read them back for the admin: quota checks used the
daily/monthly rollups and the panel showed only per-provider totals.
This module aggregates the raw events by feature (operation), day and
model so the owner can see what AI actually costs and where it fails.

Cost is an *estimate from owner-configured rates only*. Provider list
prices change and differ per contract, so no price is baked in:
set ``AI_USAGE_PRICES_JSON`` e.g.
``{"gemini": {"input_per_1m": 0.30, "output_per_1m": 2.50}}``
(USD per 1M tokens, keyed by provider name; a model name key wins over
the provider key). Unconfigured providers report ``cost_usd: null``
and ``pricing_configured: false`` — never an invented number. Gemini
events recorded through the llm shim carry 0 tokens, so their cost
stays 0 even when priced; the report flags ``zero_token_events`` so
that gap is visible instead of silently understating spend.
"""
from __future__ import annotations

import json
import math
import os
from collections import defaultdict
from datetime import datetime, timedelta, timezone

MAX_EVENTS = 50_000
# Stored token/duration counts beyond this are malformed legacy data,
# not real usage: a huge int would OverflowError the cost/avg math
# (int too large to convert to float) and poison the whole report.
MAX_COUNT = 10 ** 15


def load_prices(raw: str | None = None) -> dict:
    """Parse AI_USAGE_PRICES_JSON into {key: (input_per_1m, output_per_1m)}."""
    text = os.environ.get("AI_USAGE_PRICES_JSON", "") if raw is None else raw
    try:
        data = json.loads(text or "{}")
    except (TypeError, ValueError):
        return {}
    prices = {}
    if not isinstance(data, dict):
        return prices
    for key, value in data.items():
        if not isinstance(value, dict):
            continue
        if isinstance(value.get("input_per_1m"), bool) or isinstance(
                value.get("output_per_1m"), bool):
            continue  # bool is an int subclass; true is not a 1.0 rate
        try:
            rates = (
                max(0.0, float(value.get("input_per_1m") or 0)),
                max(0.0, float(value.get("output_per_1m") or 0)),
            )
        except (TypeError, ValueError, OverflowError):
            continue
        # A huge JSON int overflows float() above; 1e400 parses to inf
        # and would poison every cost total with inf (invalid JSON out).
        if not all(math.isfinite(rate) for rate in rates):
            continue
        prices[str(key).strip().lower()] = rates
    return prices


def _safe_count(value) -> tuple:
    """(count, malformed): token/duration fields from providers are not
    trusted — strings, floats, negatives, bools and junk must not crash
    the report or silently inflate totals (Phase 7 closure)."""
    if value is None:
        return 0, False
    if isinstance(value, bool):
        return 0, True
    try:
        number = int(float(value)) if isinstance(value, str) else int(value)
    except (TypeError, ValueError, OverflowError):
        return 0, True
    if number < 0 or number > MAX_COUNT:
        return 0, True
    return number, False


def _label(value, default: str = "unknown") -> str:
    """Stored label fields are legacy data: a huge int crashes str()
    (4300-digit limit) and a giant blob must not become a bucket key."""
    if not value:
        return default
    try:
        text = str(value)
    except ValueError:
        return default
    return text[:500] or default


def _clean_prices(prices) -> dict:
    """Directly-passed prices get the same fail-closed shape load_prices
    guarantees: {key: (finite, non-negative input, output)} only."""
    if not isinstance(prices, dict):
        return {}
    clean = {}
    for key, rate in prices.items():
        if not isinstance(key, str) or not isinstance(rate, (list, tuple)) \
                or len(rate) < 2:
            continue
        if isinstance(rate[0], bool) or isinstance(rate[1], bool):
            continue
        try:
            pair = (max(0.0, float(rate[0])), max(0.0, float(rate[1])))
        except (TypeError, ValueError, OverflowError):
            continue
        if all(math.isfinite(item) for item in pair):
            clean[key.strip().lower()] = pair
    return clean


def _clean_days(days) -> int:
    if isinstance(days, bool):
        return 30
    try:
        value = int(days)
    except (TypeError, ValueError, OverflowError):
        return 30
    return max(1, min(value, 365))


def _bucket() -> dict:
    return {"requests": 0, "success": 0, "errors": 0,
            "prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0,
            "duration_ms_total": 0, "cost_usd": 0.0, "priced": False,
            "priced_requests": 0}


def _finish(bucket: dict) -> dict:
    requests = bucket["requests"]
    out = dict(bucket)
    out["avg_duration_ms"] = round(bucket["duration_ms_total"] / requests) if requests else 0
    out["success_rate"] = round(bucket["success"] / requests, 4) if requests else None
    out["cost_usd"] = round(bucket["cost_usd"], 6) if bucket["priced"] else None
    # Partial-pricing coverage: when only some providers/models have a
    # configured rate, cost_usd covers just those requests — surface the
    # coverage so a partial total is never read as the full spend.
    out["priced_requests"] = bucket["priced_requests"]
    out["unpriced_requests"] = requests - bucket["priced_requests"]
    out["pricing_coverage"] = (round(bucket["priced_requests"] / requests, 4)
                                if requests else None)
    out["partial_pricing"] = bool(
        requests and 0 < bucket["priced_requests"] < requests)
    del out["duration_ms_total"], out["priced"]
    return out


def aggregate_events(events, *, days: int, prices: dict | None = None,
                     truncated: bool = False) -> dict:
    """Pure aggregation over ai_usage_events rows (testable, no DB)."""
    prices = load_prices() if prices is None else _clean_prices(prices)
    days = _clean_days(days)
    totals = _bucket()
    by_operation: dict[str, dict] = defaultdict(_bucket)
    by_day: dict[str, dict] = defaultdict(_bucket)
    by_model: dict[str, dict] = defaultdict(_bucket)
    error_types: dict[str, int] = defaultdict(int)
    request_ids = set()
    durations = []
    zero_token_events = 0
    malformed_events = 0

    for event in events or []:
        if not isinstance(event, dict):
            continue
        operation = _label(event.get("operation"))
        provider = _label(event.get("provider"))
        model = _label(event.get("model"))
        day = _label(event.get("created_at"), "")[:10] or "unknown"
        success = event.get("status") == "success"
        prompt_tokens, _bad1 = _safe_count(event.get("prompt_tokens"))
        completion_tokens, _bad2 = _safe_count(event.get("completion_tokens"))
        duration, _bad3 = _safe_count(event.get("duration_ms"))
        if _bad1 or _bad2 or _bad3:
            malformed_events += 1
        if prompt_tokens == 0 and completion_tokens == 0:
            zero_token_events += 1
        rate = prices.get(model.lower()) or prices.get(provider.lower())
        cost = None
        if rate is not None:
            cost = (prompt_tokens * rate[0] + completion_tokens * rate[1]) / 1_000_000
        if event.get("request_id"):
            request_id = _label(event["request_id"], "")
            if request_id:
                request_ids.add(request_id)
        durations.append(duration)
        if not success and event.get("error_type"):
            error_types[_label(event["error_type"])] += 1
        for bucket in (totals, by_operation[operation], by_day[day],
                       by_model[f"{provider}/{model}"]):
            bucket["requests"] += 1
            bucket["success" if success else "errors"] += 1
            bucket["prompt_tokens"] += prompt_tokens
            bucket["completion_tokens"] += completion_tokens
            bucket["total_tokens"] += prompt_tokens + completion_tokens
            bucket["duration_ms_total"] += duration
            if cost is not None:
                bucket["cost_usd"] += cost
                bucket["priced"] = True
                bucket["priced_requests"] += 1

    durations.sort()
    p95 = durations[min(len(durations) - 1, int(len(durations) * 0.95))] if durations else 0
    totals_out = _finish(totals)
    totals_out["unique_requests"] = len(request_ids)
    totals_out["p95_duration_ms"] = p95
    totals_out["zero_token_events"] = zero_token_events
    totals_out["malformed_events"] = malformed_events

    def rows(mapping, key_name):
        return [{key_name: key, **_finish(bucket)}
                for key, bucket in sorted(mapping.items(),
                                          key=lambda kv: -kv[1]["requests"])]

    return {
        "days": days,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "events_scanned": totals["requests"],
        "truncated": bool(truncated),
        "pricing_configured": bool(prices),
        "totals": totals_out,
        "by_operation": rows(by_operation, "operation"),
        "by_day": [{**row} for row in sorted(
            ({"day": day, **_finish(bucket)} for day, bucket in by_day.items()),
            key=lambda r: r["day"])],
        "by_model": rows(by_model, "provider_model"),
        "error_types": [{"error_type": key, "count": count}
                        for key, count in sorted(error_types.items(),
                                                 key=lambda kv: -kv[1])[:20]],
    }


async def usage_report(db, days: int = 30) -> dict:
    days = _clean_days(days or 30)
    cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
    cursor = db.ai_usage_events.find(
        {"created_at": {"$gte": cutoff}},
        {"_id": 0, "request_id": 1, "operation": 1, "provider": 1,
         "model": 1, "status": 1, "prompt_tokens": 1,
         "completion_tokens": 1, "duration_ms": 1, "error_type": 1,
         "created_at": 1},
    ).sort("created_at", -1).limit(MAX_EVENTS + 1)
    events = await cursor.to_list(length=MAX_EVENTS + 1)
    truncated = len(events) > MAX_EVENTS
    return aggregate_events(events[:MAX_EVENTS], days=days, truncated=truncated)
