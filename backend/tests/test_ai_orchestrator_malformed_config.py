"""Malformed stored admin config must fall back to env defaults, never
crash provider ordering / status / text() before any provider is tried."""
import asyncio
import os
import time
import sys
import types

sys.modules.setdefault("httpx", types.ModuleType("httpx"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ["AI_PROVIDER_ORDER"] = "gemini"
os.environ["GEMINI_API_KEY"] = "test-key"

import ai_orchestrator as m  # noqa: E402


class _Coll:
    def __init__(self, doc):
        self.doc = doc

    async def find_one(self, *args, **kwargs):
        return self.doc

    async def update_one(self, *args, **kwargs):
        return None

    async def insert_one(self, *args, **kwargs):
        return None


class _DB:
    def __init__(self, cfg, daily=None):
        self.ai_config = _Coll(cfg)
        self.ai_provider_daily = _Coll(daily or {})
        self.ai_provider_monthly = _Coll({})
        self.ai_provider_state = _Coll({})
        self.ai_usage_events = _Coll({})


def _ordered(cfg):
    return asyncio.run(m.AIOrchestrator(_DB(cfg))._ordered())


def test_malformed_patch_values_fall_back_to_env_defaults():
    specs = _ordered({"providers": {"gemini": {
        "weight": "abc", "daily_limit": float("inf"),
        "monthly_limit": float("nan"), "rpm_limit": [1],
        "rpd_limit": "7", "tpm_limit": 10**400}}})
    assert len(specs) == 1
    assert specs[0].weight == 1
    assert specs[0].daily_limit == 0
    assert specs[0].monthly_limit == 0
    assert specs[0].rpm_limit == 0
    assert specs[0].rpd_limit == 7  # numeric string still honoured
    assert specs[0].tpm_limit == 10**12  # clamped, no float overflow later


def test_non_dict_providers_patch_and_order_do_not_crash():
    assert len(_ordered({"providers": ["gemini"], "order": "gemini"})) == 1
    assert len(_ordered({"providers": {"gemini": [1, 2]}})) == 1
    rows = asyncio.run(m.AIOrchestrator(
        _DB({"providers": ["gemini"]}, daily={"requests": "x", "errors": float("inf")})
    ).status())
    assert rows[0]["requests"] == 0 and rows[0]["errors"] == 0


def test_malformed_text_overrides_and_valid_config_unchanged():
    orch = m.AIOrchestrator(_DB({
        "max_attempts": "abc", "quota_threshold_pct": float("nan"),
        "cooldown_seconds": float("inf")}))

    async def fake_gemini(provider, prompt, image_base64=None):
        return "ok", 1, 2

    orch._gemini = fake_gemini
    out = asyncio.run(orch.text("op", "hi"))
    assert out["text"] == "ok" and out["provider"] == "gemini"
    specs = _ordered({"providers": {"gemini": {"weight": 5, "daily_limit": 10}}})
    assert specs[0].weight == 5 and specs[0].daily_limit == 10


def test_poisoned_persisted_cooldowns_do_not_pin_or_wipe_healthy():
    now = time.time()
    orch = m.AIOrchestrator(_DB({}))
    orch.db.ai_provider_state = _Coll({"until": {
        "bad": "abc", "huge": 10**400, "forever": float("inf"),
        "far": now + 10 * 365 * 86400, "nan": float("nan"),
        "bool": True, "gemini": now + 600}})
    asyncio.run(orch._load_persisted_cooldowns())
    # Only the healthy cooldown survives: poisoned entries neither
    # abort the load nor pin a provider in cooldown forever.
    assert set(orch._cooldown_until) == {"gemini"}
    assert now < orch._cooldown_until["gemini"] <= now + 86400
    orch.db.ai_provider_state = _Coll({"until": ["gemini"]})
    orch._cooldown_until.clear()
    asyncio.run(orch._load_persisted_cooldowns())
    assert orch._cooldown_until == {}


def test_bool_and_fractional_limits_fall_back_not_throttle_to_one():
    specs = _ordered({"providers": {"gemini": {
        "weight": True, "daily_limit": True, "monthly_limit": 1.9,
        "rpm_limit": True, "rpd_limit": 2.9, "tpm_limit": True}}})
    assert specs[0].weight == 1
    # 0 = unlimited env default; bool/1.9 must not mint a 1-unit limit.
    assert specs[0].daily_limit == 0
    assert specs[0].monthly_limit == 0
    assert specs[0].rpm_limit == 0
    assert specs[0].rpd_limit == 0
    assert specs[0].tpm_limit == 0
    assert m._safe_float(True, 100.0) == 100.0
    assert m._safe_int(10.0, 7) == 10  # integer float still honoured
