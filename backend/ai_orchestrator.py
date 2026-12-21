"""Provider-agnostic AI orchestration for Alhrajplus.

The module deliberately keeps provider secrets server-side. It supports a
Gemini/LlmChat adapter and generic OpenAI-compatible chat endpoints configured
through environment variables. MongoDB is used only for usage/audit events;
provider configuration remains environment-controlled until the Admin UI is
connected to a secure configuration store.
"""
from __future__ import annotations

import asyncio
import base64
import json
import logging
import math
import os
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone, timedelta
from typing import Any, Optional

import httpx

logger = logging.getLogger("haraj_plus.ai")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _bool(value: str, default: bool = True) -> bool:
    if value == "":
        return default
    return value.strip().lower() not in {"0", "false", "no", "off"}


def _safe_int(value: Any, default: int = 0) -> int:
    """int() for stored admin-config / rollup values: a malformed value
    (non-numeric string, inf/nan, huge int) falls back to ``default``
    instead of crashing provider ordering, quota checks or status."""
    # bool is an int subclass: True minted a real 1/day (or 1/min)
    # provider limit / 1s cooldown instead of the env default, and a
    # fractional 1.9 truncated to the same throttle. Both are
    # malformed config, not a limit of one.
    if isinstance(value, bool):
        return default
    try:
        if isinstance(value, float) and (
                not math.isfinite(value) or not value.is_integer()):
            return default
        return max(-10**12, min(int(value), 10**12))
    except (TypeError, ValueError, OverflowError):
        return default


def _safe_float(value: Any, default: float = 0.0) -> float:
    if isinstance(value, bool):
        return default
    try:
        out = float(value)
    except (TypeError, ValueError, OverflowError):
        return default
    return out if math.isfinite(out) else default


def _as_dict(value: Any) -> dict:
    return value if isinstance(value, dict) else {}


@dataclass(frozen=True)
class ProviderSpec:
    name: str
    kind: str
    model: str
    api_key: str
    base_url: str = ""
    enabled: bool = True
    weight: int = 1
    daily_limit: int = 0
    monthly_limit: int = 0
    rpm_limit: int = 0
    rpd_limit: int = 0
    tpm_limit: int = 0

    @property
    def configured(self) -> bool:
        return bool(self.api_key)


def load_provider_specs() -> list[ProviderSpec]:
    """Load ordered providers from AI_PROVIDER_ORDER and provider env vars.

    Example:
      AI_PROVIDER_ORDER=gemini,grok
      GEMINI_API_KEY=...
      GROK_API_KEY=...
      GROK_BASE_URL=https://api.x.ai/v1
      GROK_MODEL=grok-3-mini

    A missing key disables a provider instead of crashing the server.
    """
    order = [x.strip().lower() for x in os.getenv("AI_PROVIDER_ORDER", "gemini").split(",") if x.strip()]
    specs: list[ProviderSpec] = []
    for name in order:
        prefix = name.upper().replace("-", "_")
        kind = os.getenv(f"{prefix}_AI_KIND", "gemini" if name == "gemini" else "openai_compatible").strip().lower()
        key = os.getenv(f"{prefix}_API_KEY", "").strip()
        if name == "gemini" and not key:
            key = os.getenv("GEMINI_API_KEY", "").strip() or os.getenv("EMERGENT_LLM_KEY", "").strip()
        model = os.getenv(f"{prefix}_MODEL", "gemini-2.5-flash" if name == "gemini" else "").strip()
        base = os.getenv(f"{prefix}_BASE_URL", "").strip().rstrip("/")
        enabled = _bool(os.getenv(f"{prefix}_ENABLED", "1"), True)
        try:
            weight = max(1, min(int(os.getenv(f"{prefix}_WEIGHT", "1")), 100))
        except ValueError:
            weight = 1
        try:
            daily = max(0, int(os.getenv(f"{prefix}_DAILY_LIMIT", "0")))
        except ValueError:
            daily = 0
        def _limit(suffix: str) -> int:
            try:
                return max(0, int(os.getenv(f"{prefix}_{suffix}", "0")))
            except ValueError:
                return 0
        specs.append(ProviderSpec(name, kind, model, key, base, enabled, weight, daily,
                                  _limit("MONTHLY_LIMIT"), _limit("RPM_LIMIT"),
                                  _limit("RPD_LIMIT"), _limit("TPM_LIMIT")))
    return specs


class AIOrchestrator:
    def __init__(self, db):
        self.db = db
        self._cursor = 0
        self._lock = asyncio.Lock()
        # Cooldowns use wall-clock epoch seconds and are mirrored to Mongo
        # (audit P1): in-process-only state meant every instance/restart had
        # its own view, so a provider in cooldown on one worker kept receiving
        # traffic — and failing — on the others.
        self._cooldown_until: dict[str, float] = {}

    async def _load_persisted_cooldowns(self) -> None:
        try:
            doc = await self.db.ai_provider_state.find_one({"id": "cooldowns"}, {"_id": 0}) or {}
            now = time.time()
            for name, until in _as_dict(_as_dict(doc).get("until")).items():
                # Per-entry guard: one poisoned stored value must not
                # abort the load (losing every healthy cooldown) nor
                # pin a provider forever — inf / far-future until
                # always reads "> now" in text(), and the success
                # path that clears it is unreachable while skipped.
                # Real cooldowns are capped at 86400s in text().
                if isinstance(until, bool):
                    continue
                value = _safe_float(until, 0.0)
                if now < value <= now + 86400:
                    self._cooldown_until[str(name)] = value
        except Exception:
            pass

    async def _persist_cooldown(self, name: str, until: float | None) -> None:
        try:
            if until:
                await self.db.ai_provider_state.update_one(
                    {"id": "cooldowns"}, {"$set": {f"until.{name}": until}}, upsert=True)
            else:
                await self.db.ai_provider_state.update_one(
                    {"id": "cooldowns"}, {"$unset": {f"until.{name}": ""}}, upsert=True)
        except Exception:
            pass

    async def _admin_config(self) -> dict:
        try:
            return _as_dict(await self.db.ai_config.find_one({"id": "default"}, {"_id": 0}))
        except Exception:
            return {}

    async def _ordered(self) -> list[ProviderSpec]:
        configured = load_provider_specs()
        override = await self._admin_config()
        provider_overrides = _as_dict(override.get("providers"))
        specs: list[ProviderSpec] = []
        for item in configured:
            patch = _as_dict(provider_overrides.get(item.name))
            enabled = bool(patch.get("enabled", item.enabled))
            if not enabled or not item.configured:
                continue
            specs.append(ProviderSpec(
                name=item.name, kind=item.kind, model=item.model, api_key=item.api_key,
                base_url=item.base_url, enabled=True,
                weight=max(1, min(_safe_int(patch.get("weight", item.weight), item.weight), 100)),
                daily_limit=max(0, _safe_int(patch.get("daily_limit", item.daily_limit), item.daily_limit)),
                monthly_limit=max(0, _safe_int(patch.get("monthly_limit", item.monthly_limit), item.monthly_limit)),
                rpm_limit=max(0, _safe_int(patch.get("rpm_limit", item.rpm_limit), item.rpm_limit)),
                rpd_limit=max(0, _safe_int(patch.get("rpd_limit", item.rpd_limit), item.rpd_limit)),
                tpm_limit=max(0, _safe_int(patch.get("tpm_limit", item.tpm_limit), item.tpm_limit)),
            ))
        raw_order = override.get("order")
        order = [str(x).strip().lower() for x in raw_order if str(x).strip()] if isinstance(raw_order, (list, tuple)) else []
        if order:
            rank = {name: idx for idx, name in enumerate(order)}
            specs.sort(key=lambda x: (rank.get(x.name, len(rank)), x.name))
        mode = str(override.get("mode") or "automatic").lower()
        primary = str(override.get("primary") or "").strip().lower()
        if mode == "manual" and primary in {x.name for x in specs}:
            specs.sort(key=lambda x: (0 if x.name == primary else 1, order.index(x.name) if x.name in order else 999, x.name))
        if not bool(override.get("rotation_enabled", True)) and specs:
            specs = specs[:1]
        if not specs:
            return []
        if str(override.get("mode") or "automatic").lower() == "priority" or not bool(override.get("rotation_enabled", True)):
            return specs
        # Weighted round-robin: weights influence selection without allowing a
        # provider to appear twice in one fallback chain.
        weighted: list[str] = []
        for spec in specs:
            weighted.extend([spec.name] * max(1, min(int(spec.weight or 1), 20)))
        by_name = {spec.name: spec for spec in specs}
        async with self._lock:
            start = self._cursor % len(weighted)
            self._cursor = (start + 1) % len(weighted)
        ordered: list[ProviderSpec] = []
        seen: set[str] = set()
        for name in weighted[start:] + weighted[:start]:
            if name not in seen:
                ordered.append(by_name[name])
                seen.add(name)
        return ordered

    async def _record(self, request_id: str, operation: str, provider: ProviderSpec,
                      *, status: str, started: float, prompt_tokens: int = 0,
                      completion_tokens: int = 0, error: str | None = None):
        duration_ms = int((time.monotonic() - started) * 1000)
        event = {
            "id": str(uuid.uuid4()), "request_id": request_id,
            "operation": operation, "provider": provider.name,
            "model": provider.model, "status": status,
            "prompt_tokens": max(0, _safe_int(prompt_tokens)),
            "completion_tokens": max(0, _safe_int(completion_tokens)),
            "total_tokens": max(0, _safe_int(prompt_tokens))
            + max(0, _safe_int(completion_tokens)),
            "duration_ms": duration_ms, "error": (error or "")[:500] or None,
            "created_at": _now(),
            "error_type": (error or "").split(":", 1)[0][:80] or None,
        }
        try:
            await self.db.ai_usage_events.insert_one(event)
            await self.db.ai_provider_daily.update_one(
                {"provider": provider.name, "day": event["created_at"][:10]},
                {"$inc": {"requests": 1, "total_tokens": event["total_tokens"],
                          "prompt_tokens": event["prompt_tokens"], "completion_tokens": event["completion_tokens"],
                          "errors": 1 if status != "success" else 0},
                 "$set": {"last_status": status, "last_error": event["error"], "updated_at": event["created_at"]}},
                upsert=True,
            )
            await self.db.ai_provider_monthly.update_one(
                {"provider": provider.name, "month": event["created_at"][:7]},
                {"$inc": {"requests": 1, "total_tokens": event["total_tokens"],
                          "prompt_tokens": event["prompt_tokens"], "completion_tokens": event["completion_tokens"],
                          "errors": 1 if status != "success" else 0},
                 "$set": {"last_status": status, "last_error": event["error"], "updated_at": event["created_at"]}},
                upsert=True,
            )
        except Exception as exc:
            logger.warning("AI usage logging failed: %s", exc)

    async def _quota_reason(self, provider: ProviderSpec, threshold_pct: float) -> Optional[str]:
        """Return the exceeded provider limit without exposing provider credentials.

        Limits are evaluated from persistent daily/monthly rollups and the most
        recent usage-event minute. This keeps rotations effective across worker
        restarts while allowing zero-valued limits to mean "unlimited".
        """
        now = datetime.now(timezone.utc)
        threshold = max(0.0, min(_safe_float(threshold_pct, 100.0), 100.0)) / 100.0
        daily = _as_dict(await self.db.ai_provider_daily.find_one({"provider": provider.name, "day": now.date().isoformat()}, {"_id": 0}))
        daily_requests = _safe_int(daily.get("requests", 0))
        daily_limit = provider.daily_limit or provider.rpd_limit
        if daily_limit and daily_requests >= daily_limit * threshold:
            return "daily_request_quota"
        monthly = _as_dict(await self.db.ai_provider_monthly.find_one({"provider": provider.name, "month": now.strftime("%Y-%m")}, {"_id": 0}))
        if provider.monthly_limit and _safe_int(monthly.get("requests", 0)) >= provider.monthly_limit * threshold:
            return "monthly_request_quota"
        if provider.rpm_limit or provider.tpm_limit:
            cutoff = (now - timedelta(minutes=1)).isoformat()
            recent = await self.db.ai_usage_events.find({"provider": provider.name, "created_at": {"$gte": cutoff}}, {"_id": 0, "total_tokens": 1}).to_list(length=max(100, provider.rpm_limit or 0, 1000))
            if provider.rpm_limit and len(recent) >= provider.rpm_limit * threshold:
                return "minute_request_quota"
            if provider.tpm_limit and sum(_safe_int(item.get("total_tokens", 0)) for item in recent if isinstance(item, dict)) >= provider.tpm_limit * threshold:
                return "minute_token_quota"
        return None

    async def _gemini(self, provider: ProviderSpec, prompt: str, image_base64: str | None = None) -> tuple[str, int, int]:
        from llm_shim import LlmChat, UserMessage, ImageContent
        chat = LlmChat(api_key=provider.api_key, session_id=f"ai-{uuid.uuid4().hex[:12]}", system_message="You are a concise marketplace assistant.").with_model("gemini", provider.model)
        contents = []
        if image_base64:
            contents.append(ImageContent(image_base64=image_base64))
        reply = await chat.send_message(UserMessage(text=prompt, file_contents=contents))
        return (reply or "").strip(), 0, 0

    async def _openai_compatible(self, provider: ProviderSpec, prompt: str, image_base64: str | None = None) -> tuple[str, int, int]:
        if not provider.base_url or not provider.model:
            raise RuntimeError(f"provider {provider.name} requires BASE_URL and MODEL")
        content: Any = prompt
        if image_base64:
            if not image_base64.startswith("data:"):
                image_base64 = "data:image/jpeg;base64," + image_base64
            content = [{"type": "text", "text": prompt}, {"type": "image_url", "image_url": {"url": image_base64}}]
        payload = {"model": provider.model, "messages": [{"role": "user", "content": content}], "temperature": 0.1}
        async with httpx.AsyncClient(timeout=httpx.Timeout(30.0, connect=10.0)) as client:
            response = await client.post(provider.base_url + "/chat/completions", headers={"Authorization": f"Bearer {provider.api_key}", "Content-Type": "application/json"}, json=payload)
            response.raise_for_status()
            data = response.json()
        # A malformed provider payload (list body, string choices,
        # non-dict usage, "abc"/inf token counts) crashed here and
        # discarded an otherwise usable reply / pinned cooldown.
        data = _as_dict(data)
        choices = data.get("choices")
        first = choices[0] if isinstance(choices, (list, tuple)) and choices else {}
        choice = _as_dict(_as_dict(first).get("message")).get("content") or ""
        usage = _as_dict(data.get("usage"))
        return (str(choice).strip(), max(0, _safe_int(usage.get("prompt_tokens"))),
                max(0, _safe_int(usage.get("completion_tokens"))))

    async def text(self, operation: str, prompt: str, *, image_base64: str | None = None) -> dict[str, Any]:
        request_id = str(uuid.uuid4())
        attempts: list[dict[str, Any]] = []
        override = await self._admin_config()
        providers = await self._ordered()
        if not providers:
            raise RuntimeError("No configured AI provider")
        max_attempts = max(1, min(_safe_int(override.get("max_attempts", len(providers)), len(providers)) or len(providers), len(providers)))
        fallback_enabled = bool(override.get("fallback_enabled", True))
        quota_threshold = max(0.0, min(_safe_float(override.get("quota_threshold_pct", 100), 100.0) or 100.0, 100.0))
        cooldown_seconds = max(0, min(_safe_int(override.get("cooldown_seconds", 60), 60) or 60, 86400))
        await self._load_persisted_cooldowns()
        for provider in providers[:max_attempts]:
            if self._cooldown_until.get(provider.name, 0.0) > time.time():
                await self._record(request_id, operation, provider, status="cooldown_skipped", started=time.monotonic(), error="provider_cooldown")
                continue
            quota_reason = await self._quota_reason(provider, quota_threshold)
            if quota_reason:
                await self._record(request_id, operation, provider, status="quota_skipped", started=time.monotonic(), error=quota_reason)
                continue
            started = time.monotonic()
            try:
                if provider.kind == "gemini":
                    text, pt, ct = await self._gemini(provider, prompt, image_base64)
                else:
                    text, pt, ct = await self._openai_compatible(provider, prompt, image_base64)
                if not text:
                    raise RuntimeError("empty provider response")
                self._cooldown_until.pop(provider.name, None)
                await self._persist_cooldown(provider.name, None)
                await self._record(request_id, operation, provider, status="success", started=started, prompt_tokens=pt, completion_tokens=ct)
                return {"request_id": request_id, "provider": provider.name, "model": provider.model, "text": text, "attempts": attempts + [{"provider": provider.name, "status": "success"}], "fallback": bool(attempts), "original_provider": attempts[0]["provider"] if attempts else provider.name}
            except Exception as exc:
                message = str(exc)
                attempts.append({"provider": provider.name, "status": "failed", "error": message[:300]})
                if cooldown_seconds:
                    self._cooldown_until[provider.name] = time.time() + cooldown_seconds
                    await self._persist_cooldown(provider.name, self._cooldown_until[provider.name])
                await self._record(request_id, operation, provider, status="failed", started=started, error=message)
                logger.warning("AI provider %s failed for %s: %s", provider.name, operation, message)
                if not fallback_enabled:
                    break
        raise RuntimeError(json.dumps({"request_id": request_id, "attempts": attempts}, ensure_ascii=False))

    async def status(self) -> list[dict[str, Any]]:
        specs = load_provider_specs()
        override = await self._admin_config()
        provider_overrides = _as_dict(override.get("providers"))
        today = _now()[:10]
        rows = []
        for p in specs:
            daily = _as_dict(await self.db.ai_provider_daily.find_one({"provider": p.name, "day": today}, {"_id": 0}))
            patch = _as_dict(provider_overrides.get(p.name))
            daily_limit = _safe_int(patch.get("daily_limit", p.daily_limit), p.daily_limit) or p.daily_limit
            requests = max(0, _safe_int(daily.get("requests", 0)))
            errors = max(0, _safe_int(daily.get("errors", 0)))
            rows.append({"name": p.name, "kind": p.kind, "model": p.model, "enabled": bool(patch.get("enabled", p.enabled)),
                         "configured": p.configured, "weight": _safe_int(patch.get("weight", p.weight), p.weight) or p.weight,
                         "daily_limit": daily_limit, "monthly_limit": _safe_int(patch.get("monthly_limit", p.monthly_limit), p.monthly_limit) or p.monthly_limit,
                         "rpm_limit": _safe_int(patch.get("rpm_limit", p.rpm_limit), p.rpm_limit) or p.rpm_limit, "rpd_limit": _safe_int(patch.get("rpd_limit", p.rpd_limit), p.rpd_limit) or p.rpd_limit,
                         "tpm_limit": _safe_int(patch.get("tpm_limit", p.tpm_limit), p.tpm_limit) or p.tpm_limit, "requests": requests,
                         "remaining_requests": max(0, daily_limit - requests) if daily_limit else None,
                         "total_tokens": daily.get("total_tokens", 0), "errors": errors,
                         "failure_rate": round(errors / requests, 4) if requests else 0.0,
                         "last_status": daily.get("last_status"), "last_error": daily.get("last_error"),
                         "health": "healthy" if daily.get("last_status") == "success" else ("degraded" if daily.get("last_status") else "unknown")})
        return rows
