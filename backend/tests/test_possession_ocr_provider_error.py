"""A misbehaving OCR provider must yield "unavailable", never a
crash and never a verified badge (contract: anything but
{"text": str} is an error outcome, never a silent pass)."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import possession_ocr as po  # noqa: E402


class _Boom:
    name = "boom"

    def extract_text(self, photo_url):
        raise RuntimeError("provider down")


class _NonStr:
    name = "nonstr"

    def extract_text(self, photo_url):
        return 12345  # must not stringify into a code match


class _NoName:
    def extract_text(self, photo_url):
        return "code ABC123 here"


def test_provider_raise_is_unavailable_not_crash():
    out = po.evaluate("https://x/p.jpg", "ABC123", provider=_Boom())
    assert out == {"status": "unavailable", "provider": "boom",
                   "platform_ocr_verified": False}


def test_provider_non_str_never_matches():
    out = po.evaluate("https://x/p.jpg", "12345", provider=_NonStr())
    assert out["status"] == "unavailable"
    assert out["platform_ocr_verified"] is False


def test_ordinary_match_and_missing_name_unchanged():
    out = po.evaluate("https://x/p.jpg", "ABC123", provider=_NoName())
    assert out == {"status": "matched", "provider": "unknown",
                   "platform_ocr_verified": True}
    out = po.evaluate("https://x/p.jpg", "ZZZ999", provider=_NoName())
    assert out["status"] == "not_matched"
    assert out["platform_ocr_verified"] is False
