"""Task B: hard BLOCK for links / phone numbers / OTP codes in chat.

Supersedes the warn-only policy for these three classes (the other
scam patterns in chat_safety.py still warn: QR ask, advance-payment
ask, early off-platform mention without contact details).

Appeal-safe by design:
  * Only high-confidence shapes block. A bare price ("5000"), a year,
    a listing id / UUID, an own-platform listing link, and anti-scam
    advice ("لا تشارك رمز التحقق") never block.
  * The verdict carries stable codes + ar/en reasons + an
    edit-and-resend hint and a false-positive appeal path; the
    client keeps the draft in the input so the user can edit.
  * No raw matched value is returned or stored by callers — only
    codes and a hash of the normalised text (fraud metadata).

Own-platform hosts are allowlisted by the caller (site_config
host variants + legacy hosts) so the auto-sent listing card
("<origin>/listing/<id>") and shared in-platform links keep working.
Any other domain — including obfuscated "pay . example . com",
hxxp, wa.me/t.me, shorteners and e-mail addresses — blocks.
"""
from __future__ import annotations

import hashlib
import re

import chat_safety as _warn
import site_config as _site

BLOCK_CODES = ("external_link", "phone_number", "otp_code")

REASONS = {
    "external_link": {
        "ar": "تحتوي الرسالة على رابط خارج المنصة. الروابط الخارجية محظورة في المحادثة حمايةً لك من روابط الدفع والتوصيل الاحتيالية — احذف الرابط وأعد الإرسال، أو شارك رابط الإعلان داخل المنصة.",
        "en": "Your message contains an external link. External links are blocked in chat to protect you from payment/delivery scams — remove the link and resend, or share the in-platform listing link.",
    },
    "phone_number": {
        "ar": "تحتوي الرسالة على رقم هاتف. مشاركة أرقام الهواتف محظورة في المحادثة — أبقِ التواصل داخل المنصة واستخدم المكالمات داخل التطبيق، واحذف الرقم وأعد الإرسال.",
        "en": "Your message contains a phone number. Sharing phone numbers is blocked in chat — keep contact inside the platform and use in-app calls; remove the number and resend.",
    },
    "otp_code": {
        "ar": "تحتوي الرسالة على رمز تحقق أو طلب له. لا تشارك رمز التحقق (OTP) مع أي شخص أبداً ولن تطلبه المنصة — احذف الرمز وأعد الإرسال.",
        "en": "Your message contains a verification code or a request for one. Never share your OTP with anyone; the platform will never ask for it — remove the code and resend.",
    },
}

APPEAL_HINT = {
    "ar": "إذا كنت تعتقد أن هذا الحظر خطأ، يمكنك طلب مراجعة من زر «طلب مراجعة» دون إرسال الرسالة كما هي.",
    "en": "If you believe this block is a mistake, you can request a review — the message is not sent as-is.",
}

# Hosts that are always ours even before SITE_URL is configured
# (mirrors site_config.LEGACY_CORS_ORIGINS hosts).
DEFAULT_ALLOWED_HOSTS = tuple(dict.fromkeys(
    [h for h in _site.host_variants()]
    + [o.split("://", 1)[-1].split("/")[0].split(":")[0]
       for o in _site.LEGACY_CORS_ORIGINS
       if "localhost" not in o and "127.0.0.1" not in o]))

_UUID_RE = re.compile(
    r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b")
_EMAIL_RE = re.compile(r"\b[^\s@]+@[a-z0-9.-]+\.[a-z]{2,}\b")
# Domain-ish token after de-obfuscation (chat_safety._deobfuscate).
_DOMAIN_RE = re.compile(
    r"(?:https?://|www\.)[^\s<>\"']+"
    r"|\b(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,24}\b(?:/[^\s<>\"']*)?")
# A bare filename / version / decimal must not read as a domain:
# "photo.jpg", "v1.5", "3.5" — TLDs that are file extensions only.
_FILE_TLDS = {"jpg", "jpeg", "png", "gif", "webp", "mp4", "mov", "pdf",
              "doc", "docx", "xls", "xlsx", "zip", "txt", "mp3", "wav"}

# Phone shapes (after Arabic-digit folding + separator stripping of
# candidate runs). Gulf + Egypt mobile/landline + international.
# Candidate = run of digits with phone separators, 7..17 chars.
_PHONE_CANDIDATE = re.compile(r"\+?\d[\d\s\-().]{5,18}\d")
_ZERO_WIDTH = re.compile(r"[​-‏‪-‮﻿]")
# IDNA label separators browsers accept in a host: U+3002 (。) and
# U+FF61 (｡) are NOT folded to "." by the NFKC pass in
# chat_safety.normalize (U+FF0E/U+2024 are), so "pay。example。com"
# resolves/clicks as an external link yet matched no domain shape
# and evaded the hard block. Fold them before scanning; an
# own-platform host written this way then allowlists correctly too.
_UNICODE_DOTS = str.maketrans({"。": ".", "｡": "."})
# Spelled-out digits (Arabic + English) — only a long run blocks,
# so "خمسة آلاف" (a price in words) is safe.
_DIGIT_WORDS = {
    "صفر": "0", "واحد": "1", "اثنين": "2", "اتنين": "2", "ثلاثه": "3",
    "تلاته": "3", "اربعه": "4", "خمسه": "5", "سته": "6", "سبعه": "7",
    "ثمانيه": "8", "تمانيه": "8", "تسعه": "9",
    "zero": "0", "one": "1", "two": "2", "three": "3", "four": "4",
    "five": "5", "six": "6", "seven": "7", "eight": "8", "nine": "9",
}
# OTP value in context: code word near a 4-8 digit value, either order.
_OTP_VALUE_RE = re.compile(
    r"(?:otp|رمز|كود|code|تحقق|verification|pin|cvv|الرقم\s+السري)"
    r"[^0-9]{0,24}?(\d{4,8})\b"
    r"|\b(\d{4,8})\b[^0-9]{0,24}?"
    r"(?:otp|رمز\s+(?:ال)?تحقق|كود\s+(?:ال)?تحقق|verification\s+code)")


def _host_of(url_token: str) -> str:
    host = re.sub(r"^https?://", "", url_token)
    host = host.split("/")[0].split(":")[0].split("@")[-1]
    return host[4:] if host.startswith("www.") else host


def _is_allowed_host(host: str, allowed) -> bool:
    return any(host == a or host.endswith("." + a) for a in allowed)


def _phone_digits_ok(digits: str, had_plus: bool) -> bool:
    """High-confidence phone: intl (9-15 digits, + or 00) or a known
    Gulf/Egypt local shape. Bare 7-8 digit runs (prices, ids) pass."""
    if had_plus or digits.startswith("00"):
        core = digits[2:] if digits.startswith("00") else digits
        return 9 <= len(core) <= 15 and not core.startswith("0")
    if re.fullmatch(r"05\d{8}", digits):          # SA/AE mobile
        return True
    if re.fullmatch(r"01[0125]\d{8}", digits):    # EG mobile
        return True
    if re.fullmatch(r"0[5-9]\d{7,8}", digits):    # Gulf local w/ trunk
        return True
    if re.fullmatch(r"(?:966|971|965|974|973|968|20)\d{8,9}", digits):
        return True                                # country code, no +
    return False


def _has_phone(s: str) -> bool:
    for m in _PHONE_CANDIDATE.finditer(s):
        token = m.group(0)
        digits = re.sub(r"\D", "", token)
        if _phone_digits_ok(digits, token.strip().startswith("+")):
            return True
    # Spelled-out run of >=9 digit words (optionally mixed with digits).
    run = 0
    for word in re.split(r"[\s\-،,]+", s):
        if word in _DIGIT_WORDS or re.fullmatch(r"\d", word or ""):
            run += 1
            if run >= 9:
                return True
        elif word:
            run = 0
    return False


def check_chat_block(text, allowed_hosts=None) -> dict:
    """Return {blocked, codes, reasons:{ar,en}, appeal_hint:{ar,en},
    text_hash}. Empty/media-only text never blocks."""
    raw = str(text or "").strip()
    verdict = {"blocked": False, "codes": [],
               "reasons": {"ar": "", "en": ""},
               "appeal_hint": dict(APPEAL_HINT),
               "text_hash": hashlib.sha256(
                   _warn.normalize(raw).encode("utf-8")).hexdigest()
               if raw else ""}
    if not raw:
        return verdict
    allowed = {str(h).strip().lower().removeprefix("www.")
               for h in (allowed_hosts or ()) if str(h).strip()}
    allowed |= set(DEFAULT_ALLOWED_HOSTS)

    s = _ZERO_WIDTH.sub("", _warn.normalize(raw)).translate(_UNICODE_DOTS)
    s_no_uuid = _UUID_RE.sub(" ", s)
    codes = set()

    # --- external links / e-mail -----------------------------------
    deob = _warn._deobfuscate(s_no_uuid)
    for m in _DOMAIN_RE.finditer(deob):
        token = m.group(0)
        host = _host_of(token)
        tld = host.rsplit(".", 1)[-1] if "." in host else ""
        if tld in _FILE_TLDS and "://" not in token \
                and not token.startswith("www."):
            continue
        if _is_allowed_host(host, allowed):
            continue
        codes.add("external_link")
        break
    if "external_link" not in codes and _EMAIL_RE.search(s_no_uuid):
        if not any(_is_allowed_host(_host_of(m.group(0).split("@")[-1]),
                                     allowed)
                   for m in _EMAIL_RE.finditer(s_no_uuid)):
            codes.add("external_link")

    # --- phone numbers ---------------------------------------------
    # Strip own-platform links first so a listing id in the URL can
    # never read as a phone; external-link text stays (wa.me/<phone>
    # is both). Also strip dates/times (2026-12-12, 12:30).
    s_phone = re.sub(r"\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b", " ", s_no_uuid)
    s_phone = re.sub(r"\b\d{1,2}:\d{2}(?::\d{2})?\b", " ", s_phone)
    if _has_phone(s_phone):
        codes.add("phone_number")

    # --- OTP codes ---------------------------------------------------
    # Asking for a code (existing high-confidence warning pattern,
    # minus anti-scam advice) and sharing a code value in context.
    warn_codes = _warn.warning_codes(
        _warn.detect_chat_safety_warnings(raw))
    if "otp_code" in warn_codes or _OTP_VALUE_RE.search(s):
        # Advice-only text ("لا تشارك رمز التحقق مع أحد") is already
        # suppressed in warn detection; a value next to advice words
        # ("لا تشارك الرمز 123456") still blocks on the value.
        codes.add("otp_code")

    ordered = [c for c in BLOCK_CODES if c in codes]
    if ordered:
        verdict["blocked"] = True
        verdict["codes"] = ordered
        verdict["reasons"] = {
            lang: " ".join(REASONS[c][lang] for c in ordered)
            for lang in ("ar", "en")}
    return verdict


def block_error_detail(verdict: dict) -> dict:
    """Stable API error body (REST 422 detail / WS event payload)."""
    return {
        "code": "chat_message_blocked",
        "blocked_codes": list(verdict.get("codes") or []),
        "reason_ar": (verdict.get("reasons") or {}).get("ar", ""),
        "reason_en": (verdict.get("reasons") or {}).get("en", ""),
        "appeal_hint_ar": APPEAL_HINT["ar"],
        "appeal_hint_en": APPEAL_HINT["en"],
        "appeal_path": "/chat/safety/appeal",
        "edit_and_resend": True,
    }
