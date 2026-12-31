"""Slice B (competitor gap batch 1): chat scam-warning detection.

Pure, DB-free heuristics run server-side on every chat message send.
Detection NEVER blocks the message: it only attaches warning flags
({code, severity}) to the message/conversation payload so web+mobile
can render a warning banner with a report button. Patterns cover the
five classic marketplace scam moves:

  payment_link      payment/delivery/checkout link sent in chat
  qr_code           asking the other party to scan a QR code
  otp_code          asking for an OTP / verification code / PIN / CVV
  advance_payment   deposit / advance transfer before seeing the item
  off_platform_early moving to WhatsApp (etc.) in the first messages

Arabic + English (plus common dialect spellings) with normalisation
for diacritics/tatweel, alef/ya/ta-marbuta variants, Arabic-Indic
digits and lightly obfuscated URLs ("pay . example . com", hxxp).
Deliberately conservative on benign text: a bare link, a bare price,
or a WhatsApp mention late in an established conversation is not
flagged.
"""
from __future__ import annotations

import math
import re
import unicodedata

# WhatsApp move counts as "early" while the conversation still has at
# most this many prior messages (both sides). After that the parties
# have an established thread and the mention is normal.
EARLY_MESSAGE_LIMIT = 5

_SEVERITY = {
    "payment_link": "high",
    "otp_code": "high",
    "advance_payment": "high",
    "qr_code": "medium",
    "off_platform_early": "medium",
}

# Canonical flag order in payloads (stable for clients/tests).
FLAG_ORDER = ("payment_link", "qr_code", "otp_code",
              "advance_payment", "off_platform_early")

_DIACRITICS = re.compile(r"[ً-ٰٟـ]")
# Invisible format characters (zero-width, bidi controls, soft
# hyphen, word joiner, BOM, Arabic letter mark): one inserted
# inside a keyword ("o<ZWSP>tp", "رم<ZWSP>ز التحقق") renders
# identically to the reader but broke every pattern below —
# including the hard OTP block in chat_blocking, which delegates
# the ask-detection to this module on the raw text. Stripped for
# matching only; the stored/displayed message is untouched.
_INVISIBLE = re.compile(
    "[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e"
    "\u2060-\u2064\u2066-\u206f\ufeff]")
_ARABIC_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹",
                               "01234567890123456789")


def normalize(text: str) -> str:
    """Lowercase + fold Arabic letter variants for pattern matching."""
    s = unicodedata.normalize("NFKC", str(text or ""))
    s = _INVISIBLE.sub("", s)
    s = _DIACRITICS.sub("", s)
    s = s.translate(_ARABIC_DIGITS)
    s = (s.replace("أ", "ا").replace("إ", "ا").replace("آ", "ا")
          .replace("ى", "ي").replace("ة", "ه").replace("ؤ", "و")
          .replace("ئ", "ي"))
    return s.lower()


# --- URL presence -----------------------------------------------------------
# De-obfuscate the common evasions before looking for a link:
# hxxp(s), "example . com", "example[.]com", "example dot com".
def _deobfuscate(s: str) -> str:
    s = re.sub(r"\bhxxps?\b", "https", s)
    s = s.replace("[.]", ".").replace("(.)", ".").replace("{.}", ".")
    s = re.sub(r"\[\s*dot\s*\]|\(\s*dot\s*\)", ".", s)
    s = re.sub(r"\s*\.\s*", ".", s)
    s = re.sub(r"\s+(?:dot|دوت)\s+", ".", s)
    return s


_URL_RE = re.compile(
    r"(?:https?://|www\.)[^\s<>\"']+"
    r"|\b[a-z0-9][a-z0-9-]{1,62}\.(?:com|net|org|io|co|me|ly|site|online|"
    r"xyz|top|click|link|info|biz|app|shop|store|page|club|vip|fun|icu|"
    r"buzz|work|live|life|world|today|pro|cc|gg|to|at|st|su|"
    r"sa|ae|kw|qa|bh|om|eg)"
    r"(?:/[^\s<>\"']*)?")

# Strong payment intent anywhere in the message flags a link. Weak
# terms (delivery/shipping/bank/account/…) are everyday marketplace
# vocabulary — "توصيل متوفر، شوف الإعلان example.com" is benign — so
# they only count inside the URL itself (delivery-track.xyz) or
# glued to the word link/رابط ("رابط التوصيل bit.ly/…"). The bare
# word رابط/link alone is NOT a payment term: "رابط الإعلان
# example.com" must stay unflagged (independent re-review FP).
_PAYMENT_STRONG = re.compile(
    r"pay|payment|checkout|billing|invoice|wallet|transfer|refund|"
    r"دفع|سداد|تسديد|فاتوره|تحويل|استرداد|محفظه|ادخل بيانات")
_PAYMENT_WEAK = re.compile(
    r"delivery|shipping|courier|parcel|tracking|verify|verification|"
    r"secure|account|login|confirm|bank|"
    r"شحن|توصيل|مندوب|طرد|تتبع|تاكيد|تحقق|بنك")
_LINK_WORD_WEAK = re.compile(
    r"(?:رابط|link)\s+(?:ال)?(?:توصيل|شحن|دفع|سداد|تتبع|تحقق|تاكيد)|"
    r"(?:delivery|shipping|payment|tracking|verification)\s+link")

_QR_RE = re.compile(
    r"\bqr\b|كيو\s?ار|رمز\s+(?:ال)?استجابه|"
    r"(?:امسح|مسح|scan)\s+(?:this\s+|the\s+|هذا\s+|هذي\s+)?"
    r"(?:ال)?(?:رمز|كود|code)")

# Bare "pin" is a part/zip number as often as a secret; it needs a
# code/secret context. OTP/CVV stay strong on their own.
_OTP_RE = re.compile(
    r"\botp\b|\bcvv\b|one[-\s]?time\s+(?:code|password)|"
    r"verification\s+code|security\s+code|pin\s+(?:code|number)|"
    r"your\s+pin\b|الرقم\s+السري|"
    r"رمز\s+(?:ال)?(?:تحقق|تاكيد|دخول|امان)|"
    r"كود\s+(?:ال)?(?:تحقق|تاكيد)|"
    r"(?:ارسل|ابعث|اعطني|اعطيني|شارك|قل\s?لي|send|share|give)\w*\s+"
    r"(?:ال)?(?:رمز|كود|code)|"
    r"(?:اعطني|اعطيني|ارسل|ابعث|شارك)\w*\s+(?:ال)?رقم\s+"
    r"(?:اللي|الي)\s+(?:وصلك|جاك|جاتك|وصل)|"
    r"(?:send|share|give)\s+(?:me\s+)?(?:the\s+)?\d+\s*[- ]?digit|"
    r"(?:الكود|الرمز)\s+(?:اللي|الي)\s+(?:وصلك|جاك)")

# Advance-payment REQUESTS, not mentions: asking whether a deposit
# is refundable (هل العربون مسترد؟ / how much deposit?) is a normal
# buyer question, and حول لي + a non-money object (حول لي موقعك /
# الصور = send me your location/photos) is benign. عربون/deposit
# therefore need a request verb, an amount, or a before/reserve
# context; حول لي needs a money/account object.
_ADVANCE_RE = re.compile(
    r"دفعه\s+مقدمه|مبلغ\s+مقدم|دفع\s+مقدم|"
    r"(?:ادفع|حو+ل|ارسل|ابعت)\w*\s+(?:\d+\s*\w*\s+)?مقدما|"
    r"رسوم\s+(?:حجز|توصيل|شحن)|"
    r"(?:ادفع|حو+ل|ارسل|ابعث|ابعت)\w*\s+(?:لي\s+|لنا\s+)?(?:ال)?عربون|"
    r"عربون\s+(?:\d|قبل|للحجز|مطلوب)|العربون\s+مطلوب|"
    r"حو+ل\s+(?:لي\s+)?(?:المبلغ|الفلوس|مبلغ|نص|نصف|جزء|\d|"
    r"على\s+حساب|لحساب)|"
    r"ادفع\s+(?:اولا|قبل|الان\s+للحجز|نص|نصف|جزء)|الدفع\s+قبل|"
    r"قبل\s+(?:الاستلام|المقابله|الشحن)\s+(?:حو+ل|ادفع)|"
    r"(?:ابعت|ارسل|حو+ل)\w*\s+(?:فلوس|مبلغ)\s+(?:الحجز|التوصيل|الشحن)|"
    r"حواله\s+(?:بنكيه\s+)?قبل|"
    r"(?:pay|send|transfer)\s+(?:a\s+|the\s+)?deposit|"
    r"deposit\s+(?:of\s+\d|required|first|before)|"
    r"advance\s+payment|pay\s+(?:first|in\s+advance|before|half|part)|"
    r"booking\s+fee|"
    r"(?:transfer|send|pay)\s+(?:the\s+)?(?:money|amount|deposit|"
    r"\d+\s*(?:sar|sr|egp|aed|kwd|qar|bhd|omr|ريال|جنيه|درهم)?)\s+"
    r"(?:first|now|before|to\s+reserve)")

_OFF_PLATFORM_RE = re.compile(
    r"whats\s?app|watsapp|whatsap|واتس\s?اب|واتساب|الواتس|"
    r"واتس(?=[\s0-9]|$)|wa\.me|telegram|تيليجرام|تلغرام|"
    r"t\.me/|signal\s+app|كلمني\s+(?:على\s+)?(?:واتس|برا|خارج)|"
    r"تواصل\s+(?:معي\s+)?(?:واتس|خارج\s+(?:التطبيق|المنصه))")

# Anti-scam advice is not a scam request: "لا تشارك رمز التحقق مع
# أحد" / "don't share your OTP" / "never pay in advance" warn the
# other party. Narrow explicit advice shapes suppress only their
# own code; a scammer's unrelated negation ("لا تنتظر، ادفع
# عربون") does not match these verb-bound forms.
_SAFE_ADVICE = {
    "otp_code": re.compile(
        r"(?:لا|لات|ما)\s*(?:تشارك|ترسل|تعطي|تبعث)\w*\s+"
        r"(?:رمز|كود|الرقم\s+السري)|"
        r"(?:don'?t|do\s+not|never)\s+(?:share|send|give)\w*\s+"
        r"(?:your\s+|the\s+)?(?:otp|code|pin|cvv)"),
    "advance_payment": re.compile(
        r"(?:لا|لات|ما)\s*(?:ترسل|تدفع|تحول|تبعث)\w*\s+"
        r"(?:عربون|مبلغ|فلوس|مال)|"
        r"(?:never|don'?t|do\s+not)\s+pay\s+(?:in\s+advance|first|"
        r"a\s+deposit)"),
    "payment_link": re.compile(
        r"(?:لا|لات)\s*(?:تفتح|تدفع\s+من|تضغط)\w*\s+(?:رابط|روابط)|"
        r"(?:don'?t|do\s+not|never)\s+(?:open|click|pay\s+via)\w*\s+"
        r"(?:payment\s+|delivery\s+)?links?"),
}


def detect_chat_safety_warnings(text, prior_message_count: int = 0) -> list:
    """Return [{code, severity}, ...] for a message about to be sent.

    ``prior_message_count`` is how many messages already exist in the
    conversation (both sides); it gates only the off-platform flag.
    Empty/None text (media-only message) yields no flags.
    """
    raw = str(text or "").strip()
    if not raw:
        return []
    s = normalize(raw)
    codes = set()

    urls = _URL_RE.findall(_deobfuscate(s))
    if urls:
        # A wa.me/t.me link alone is the off-platform pattern, not a
        # payment link, unless strong payment terms are also present.
        non_chat = [u for u in urls
                    if "wa.me" not in u and "t.me/" not in u]
        strong = bool(_PAYMENT_STRONG.search(s))
        weak_in_url = any(_PAYMENT_WEAK.search(u) or
                          _PAYMENT_STRONG.search(u) for u in urls)
        if non_chat and (strong or weak_in_url
                         or _LINK_WORD_WEAK.search(s)):
            codes.add("payment_link")
        elif not non_chat and strong:
            codes.add("payment_link")

    if _QR_RE.search(s):
        codes.add("qr_code")
    if _OTP_RE.search(s):
        codes.add("otp_code")
    if _ADVANCE_RE.search(s):
        codes.add("advance_payment")
    if _prior_count(prior_message_count) <= EARLY_MESSAGE_LIMIT \
            and _OFF_PLATFORM_RE.search(s):
        codes.add("off_platform_early")

    # Suppress only when the advice shape is the sole trigger: a
    # scammer pairing "لا تشارك الرمز مع أحد غيري" with a real
    # request still flags on the request outside the advice span.
    _code_res = {"otp_code": _OTP_RE, "advance_payment": _ADVANCE_RE}
    for code, advice in _SAFE_ADVICE.items():
        if code not in codes:
            continue
        match = advice.search(s)
        if not match:
            continue
        rest = s[:match.start()] + " " + s[match.end():]
        pattern = _code_res.get(code)
        if pattern is None or not pattern.search(rest):
            codes.discard(code)

    return [{"code": code, "severity": _SEVERITY[code]}
            for code in FLAG_ORDER if code in codes]


def _prior_count(value) -> float:
    """Sanitise a prior-message count. A malformed/non-finite count
    (legacy/imported row) must fail closed as "early" (0) so the
    off-platform warning still fires, never crash the send path or
    silently suppress the flag (nan/inf compared False before)."""
    try:
        count = float(value)
    except (TypeError, ValueError, OverflowError):
        return 0.0
    if not math.isfinite(count) or count < 0:
        return 0.0
    return count


def warning_codes(warnings) -> list:
    """String codes only. Stored conversation warnings are legacy/
    imported data: a code stored as a list/dict is unhashable and
    crashed merge_conversation_warnings (after the message insert,
    so the send 500'd and the conversation flags never updated).
    A single stored dict is read as one warning, not dropped."""
    if isinstance(warnings, dict):
        warnings = [warnings]
    if not isinstance(warnings, (list, tuple)):
        return []
    return [w["code"] for w in warnings
            if isinstance(w, dict)
            and isinstance(w.get("code"), str) and w["code"]]


def merge_conversation_warnings(existing, new_warnings) -> list:
    """Union of conversation-level flags, canonical order, capped to
    the known codes (unknown legacy codes are dropped)."""
    codes = set(warning_codes(existing)) | set(warning_codes(new_warnings))
    return [{"code": code, "severity": _SEVERITY[code]}
            for code in FLAG_ORDER if code in codes]
