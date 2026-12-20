"""Malformed stored chat-safety warnings fail closed, never crash.

Stored conversation ``safety_warnings`` are legacy/imported data. A
code stored as a list/dict is unhashable and crashed
merge_conversation_warnings with TypeError — after the message
insert, so the send 500'd and conversation flags never updated.
A non-finite/malformed prior-message count likewise crashed or
silently suppressed the early off-platform warning.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import chat_safety as cs


def test_unhashable_stored_codes_are_dropped_not_crashing():
    merged = cs.merge_conversation_warnings(
        [{"code": ["otp_code"]}, {"code": {"x": 1}}, {"code": 7},
         "otp_code", None],
        [{"code": "qr_code"}])
    assert cs.warning_codes(merged) == ["qr_code"]
    assert cs.warning_codes([{"code": ["otp_code"]}]) == []
    # A single stored dict is one warning, not silently dropped.
    assert cs.warning_codes(
        cs.merge_conversation_warnings(
            {"code": "otp_code"}, [{"code": "qr_code"}])
    ) == ["qr_code", "otp_code"]
    assert cs.merge_conversation_warnings("otp_code", None) == []
    # Normal merge unchanged, canonical order.
    assert cs.warning_codes(cs.merge_conversation_warnings(
        [{"code": "otp_code"}], [{"code": "qr_code"}])
    ) == ["qr_code", "otp_code"]


def test_malformed_prior_count_fails_closed_as_early():
    text = "كلمني واتساب"
    for bad in ("3", float("nan"), float("inf"), None, -2, 10 ** 400):
        codes = cs.warning_codes(
            cs.detect_chat_safety_warnings(
                text, prior_message_count=bad))
        assert codes == ["off_platform_early"], bad
    # Normal counts unchanged: early flags, established does not.
    assert cs.warning_codes(cs.detect_chat_safety_warnings(
        text, prior_message_count=0)) == ["off_platform_early"]
    assert cs.detect_chat_safety_warnings(
        text, prior_message_count=99) == []
    assert cs.warning_codes(cs.detect_chat_safety_warnings(
        "send me your OTP code", prior_message_count=0)) == ["otp_code"]
