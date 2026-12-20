"""Possession-photo OCR hook (interface + optional provider).

Today the possession badge is honest about its basis: a seller
photo submitted against a one-time code, NOT machine-read
(``platform_ocr_verified=false``). This module is the seam where
a real OCR provider plugs in without changing that honesty:

- No provider configured (default): ``NullOcrProvider`` reports
  "unavailable"; the badge keeps ``platform_ocr_verified=false``
  and basis ``seller_photo_with_one_time_code``. No fake OCR.
- Provider configured (``POSSESSION_OCR_URL`` + optional
  ``POSSESSION_OCR_TOKEN`` in the deployment env only): the photo
  URL is sent to the provider, which returns extracted text; the
  expected code is matched LOCALLY and never sent out. Only a
  local match may set ``platform_ocr_verified=true``.
- ``POSSESSION_OCR_REQUIRED=1``: a configured provider that
  cannot read the code refuses completion (fail closed) instead
  of issuing an unverified badge. Default is advisory: the
  outcome is recorded on the badge either way.

Provider contract: POST {"photo_url": str} ->
{"text": str} (JSON). Anything else is an error outcome, never
a silent pass.
"""
from __future__ import annotations

import os
import re
from typing import Protocol, runtime_checkable

URL_ENV = "POSSESSION_OCR_URL"
TOKEN_ENV = "POSSESSION_OCR_TOKEN"
REQUIRED_ENV = "POSSESSION_OCR_REQUIRED"
TIMEOUT_SECONDS = 8


@runtime_checkable
class OcrProvider(Protocol):
    name: str

    def extract_text(self, photo_url: str) -> str | None:
        """Extracted text, or None when unavailable/error."""
        ...


class NullOcrProvider:
    """The honest default: no OCR exists, and it says so."""

    name = "none"

    def extract_text(self, photo_url: str):
        return None


class HttpOcrProvider:
    """Generic JSON OCR endpoint adapter (owner-configured)."""

    name = "http"

    def __init__(self, url, token=None, *, client=None):
        self.url = url
        self._token = token
        self._client = client

    def extract_text(self, photo_url: str):
        headers = {"Content-Type": "application/json"}
        if self._token:
            headers["Authorization"] = f"Bearer {self._token}"
        try:
            if self._client is not None:
                resp = self._client.post(
                    self.url, json={"photo_url": photo_url},
                    headers=headers, timeout=TIMEOUT_SECONDS)
            else:
                import httpx
                resp = httpx.post(
                    self.url, json={"photo_url": photo_url},
                    headers=headers, timeout=TIMEOUT_SECONDS)
        except Exception:
            return None
        if getattr(resp, "status_code", 0) != 200:
            return None
        try:
            payload = resp.json()
        except Exception:
            return None
        text = payload.get("text") if isinstance(payload, dict) \
            else None
        return text if isinstance(text, str) and text.strip() \
            else None


def provider_from_env(env=None):
    env = os.environ if env is None else env
    url = str(env.get(URL_ENV) or "").strip()
    if not url.startswith("https://"):
        # Plain-http (or unset) never receives seller photos.
        return NullOcrProvider()
    return HttpOcrProvider(
        url, str(env.get(TOKEN_ENV) or "").strip() or None)


def ocr_required(env=None) -> bool:
    env = os.environ if env is None else env
    return str(env.get(REQUIRED_ENV) or "").strip().lower() in (
        "1", "true", "yes", "on")


def _normalize(text: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", str(text or "").upper())


def evaluate(photo_url: str, expected_code: str, *,
             provider=None, env=None) -> dict:
    """Run the hook; returns the outcome block stored on the
    possession record. Statuses: "matched" (only this may verify),
    "not_matched", "unavailable" (no provider / provider error).
    The expected code is compared locally, never transmitted."""
    provider = provider or provider_from_env(env)
    if isinstance(provider, NullOcrProvider):
        return {"status": "unavailable", "provider": "none",
                "platform_ocr_verified": False}
    # Provider contract: extract_text returns str or None; anything
    # else (raise, non-str, empty) is an error outcome --
    # "unavailable", never a crash and never a silent pass. A
    # non-str payload must not be stringified into a match.
    name = getattr(provider, "name", None)
    name = name if isinstance(name, str) and name else "unknown"
    try:
        text = provider.extract_text(photo_url)
    except Exception:
        text = None
    if not isinstance(text, str) or not text.strip():
        return {"status": "unavailable",
                "provider": name,
                "platform_ocr_verified": False}
    matched = _normalize(expected_code) in _normalize(text) \
        and bool(_normalize(expected_code))
    return {"status": "matched" if matched else "not_matched",
            "provider": name,
            "platform_ocr_verified": bool(matched)}
