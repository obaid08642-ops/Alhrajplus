"""Public Replies: moderated public Q&A on listings (pure logic, no DB).

Distinct from listing comments on purpose: comments are free discussion
(anyone replies to anyone, no moderation state), while a public reply is
a question to the seller with exactly one seller answer, a moderation
state per side, seller hide, and honest SEO reuse. The surrounding
systems are reused, not duplicated: auth, active-country isolation,
blocks, the reports collection / reports centre, notification templates
and the site-controls moderation policy all stay where they already live;
server.py only wires this module to them.

Honesty rules:
- Contact details never reach the public surface: links, e-mails and
  phone-like digit runs are masked BEFORE storage, so no later surface
  (API, bot HTML, admin queue) can leak the original.
- Only approved, non-hidden Q&A is public; only answered approved Q&A
  may enter structured data (a question without an answer is not FAQ).
"""
from __future__ import annotations

import re
from typing import Optional

# Question / answer lifecycle. ``hidden`` is the seller's own takedown of
# an approved question (reversible by the seller); ``rejected`` /
# ``deleted`` are terminal.
QUESTION_STATUSES = ("pending", "approved", "hidden", "rejected", "deleted")
ANSWER_STATUSES = ("pending", "approved", "rejected", "deleted")

MAX_QUESTION_LEN = 500
MAX_ANSWER_LEN = 1000
# Rate limits (per author, rolling window) — tighter than comments
# (10/10min) because every question notifies the seller.
QUESTION_RATE_LIMIT = 5
ANSWER_RATE_LIMIT = 20
# Edits of ONE answer: the distinct-question cap above cannot see a
# seller toggling one answer to spam the asker with notifications.
ANSWER_EDIT_LIMIT = 5
REPORT_RATE_LIMIT = 10
RATE_WINDOW_MINUTES = 10

# IDNA label separators browsers accept in a host: U+3002 (。),
# U+FF61 (｡), U+FF0E (．) and U+2024 (․) resolve exactly like "."
# when a reader copies evil。com into a browser, so they count as
# the dot everywhere a link/e-mail is recognised below. Without
# this, evil。com/pay and ahmed@gmail。com passed masking with no
# flag at all (the chat block already treats them as dots).
_DOT = r"[.。｡．․]"
# Bare domains: generic TLDs + the ccTLDs of the markets served (a
# Saudi/Egyptian seller's example.sa / example.com.eg is the common
# case, not an edge case). Subdomain labels and :port/path are part of
# the match so no fragment of the address survives masking.
_TLDS = (
    "com|net|org|io|me|co|online|site|store|shop|info|biz|ly|to|gl|cc|"
    "app|xyz|top|link|live|club|vip|pro|name|website|tech|ai|dev|gg|tv|"
    "fm|us|uk|de|fr|ee|page|click|zip|mov|"
    "sa|eg|ae|kw|qa|om|bh|jo|lb|sy|iq|ye|ps|ma|dz|tn|ly|sd|"
    f"com{_DOT}sa|com{_DOT}eg|com{_DOT}ae|com{_DOT}kw|com{_DOT}qa|"
    f"com{_DOT}om|com{_DOT}bh|com{_DOT}jo|com{_DOT}lb|co{_DOT}uk"
)
_LINK_RE = re.compile(
    rf"(?i)\b(?:https?://|www{_DOT})[^\s<>()\[\]]+"
    rf"|\b[\w.。｡．․+-]+@[\w-]+{_DOT}[\w.。｡．․-]+\b"
    r"|\b(?:[\w-]+" + _DOT + r")+(?:" + _TLDS
    + r")\b(?::\d+)?(?:/[^\s<>()\[\]]*)?"
    # Spaced/obfuscated forms: "example . com", "example dot com",
    # "ahmed at gmail dot com".
    r"|\b[\w-]+\s*(?:" + _DOT + r"|\bdot\b)\s*(?:" + _TLDS
    + r")\b(?:\s*/\s*[^\s<>()\[\]]*)?"
    r"|\b[\w.。｡．․+-]+\s+(?:at|@)\s+[\w-]+\s+(?:dot|" + _DOT
    + r")\s+(?:" + _TLDS + r")\b"
)
# Phone-like: 8+ digits (ASCII, Arabic-Indic, Persian or fullwidth)
# allowing the usual separators incl. zero-width joiners used to break
# naive matching, optionally +-prefixed. Short numbers (prices, years,
# sizes, model numbers like "2022" or "128") stay readable.
_DIGITS = "0-9٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹０１２３４５６７８９"
_PHONE_RE = re.compile(
    r"\+?[" + _DIGITS + r"]"
    r"(?:[\s\-.\u200c\u200d\u200f\ufeff\u00a0()]*[" + _DIGITS + r"]){7,}"
)
# Offsite channel + the handle that follows it: the handle itself is
# masked (flagging alone would let an admin approval publish it).
_OFFSITE_RE = re.compile(
    r"(?i)(whatsapp|واتس\s*اب|واتساب|تيليجرام|تلغرام|telegram|سيجنال|signal|"
    r"سناب\s*شات|سناب|snapchat|انستقرام|انستغرام|instagram|فيسبوك|facebook|"
    r"تويتر|twitter|تيك\s*توك|tiktok)"
    r"(\s*[:\-]?\s*)(\+?@?[\w][\w.\-]*)"
)
# A bare @handle is a contact route on a public Q&A surface.
_HANDLE_RE = re.compile(r"(?<![\w.])@[\w][\w.\-]{2,}")
# Spelled-out digit runs (Arabic number words): 6+ in a row is a phone
# number dictated to dodge the digit filter.
_NUMBER_WORDS = (
    "صفر|واحد|اثنين|اتنين|اثنان|ثلاثة|تلاتة|أربعة|اربعة|خمسة|ستة|سبعة|"
    "ثمانية|تمانية|تسعة|zero|one|two|three|four|five|six|seven|eight|nine"
)
_SPELLED_PHONE_RE = re.compile(
    r"(?i)(?:\b(?:" + _NUMBER_WORDS + r")\b[\s\-،,]*){6,}"
    r"\b(?:" + _NUMBER_WORDS + r")\b"
)

MASK = "•••"


def mask_contact_info(text: str) -> tuple[str, list[str]]:
    """Return (masked_text, flag codes). Masking is destructive by
    design: the stored text is the masked text."""
    flags: list[str] = []
    out = str(text or "")
    if _LINK_RE.search(out):
        flags.append("external_link")
        out = _LINK_RE.sub(MASK, out)
    if _PHONE_RE.search(out):
        flags.append("phone_spam")
        out = _PHONE_RE.sub(MASK, out)
    if _SPELLED_PHONE_RE.search(out):
        if "phone_spam" not in flags:
            flags.append("phone_spam")
        out = _SPELLED_PHONE_RE.sub(MASK, out)
    if _OFFSITE_RE.search(out):
        flags.append("offsite_contact")

        def _mask_handle(m):
            handle = m.group(3)
            # Mask handle-like tokens (latin, @-prefixed, or carrying a
            # digit/underscore); a plain Arabic word after the channel
            # name («واتساب متاح؟») is prose, not a contact route.
            if (handle.startswith(("@", "+"))
                    or re.search(r"[A-Za-z0-9_]", handle)):
                return m.group(1) + m.group(2) + MASK
            return m.group(0)

        out = _OFFSITE_RE.sub(_mask_handle, out)
    if _HANDLE_RE.search(out):
        if "offsite_contact" not in flags:
            flags.append("offsite_contact")
        out = _HANDLE_RE.sub(MASK, out)
    return out.strip(), flags


def moderation_status(flags: list[str], author_needs_review: bool) -> str:
    """Pending when content tripped a spam/banned filter OR the author
    is new/low-trust under the site-controls moderation policy (the
    caller resolves that via site_controls.moderation_needs_review, the
    same gate listing creation uses)."""
    if flags or author_needs_review:
        return "pending"
    return "approved"


def question_is_public(question: Optional[dict]) -> bool:
    return bool(question) and question.get("status") == "approved"


def answer_is_public(question: Optional[dict]) -> bool:
    if not question_is_public(question):
        return False
    answer = question.get("answer") or {}
    return answer.get("status") == "approved" and bool(
        str(answer.get("text") or "").strip())


def visible_to(question: dict, viewer_id: Optional[str],
               seller_id: Optional[str], is_admin: bool = False) -> bool:
    """Who may see a question row at all in the listing Q&A list.

    Public: approved only. The asker also sees their own pending /
    hidden / rejected question (so the UI can say «بانتظار المراجعة»
    instead of the question silently vanishing). The seller sees
    approved + hidden (their own hide must stay reversible) but NOT
    pending — moderation decides before the seller is bothered.
    Deleted rows are visible to nobody but admin.
    """
    status = question.get("status")
    if is_admin:
        return status != "deleted"
    if status == "approved":
        return True
    if viewer_id and viewer_id == question.get("asker_id"):
        return status in ("pending", "hidden", "rejected")
    if viewer_id and seller_id and viewer_id == seller_id:
        return status == "hidden"
    return False


def answer_visible_to(question: dict, viewer_id: Optional[str],
                      seller_id: Optional[str],
                      is_admin: bool = False) -> bool:
    """Approved answers are public with their question; a pending /
    rejected answer is visible only to the seller who wrote it (and
    admin), never to the asker or the public before moderation."""
    answer = question.get("answer") or {}
    if not answer.get("text"):
        return False
    if answer_is_public(question):
        return True
    if is_admin:
        return answer.get("status") != "deleted"
    return bool(viewer_id and seller_id and viewer_id == seller_id
                and answer.get("status") in ("pending", "rejected"))


def public_question(question: dict, viewer_id: Optional[str] = None,
                    seller_id: Optional[str] = None,
                    is_admin: bool = False) -> dict:
    """Client-safe projection: moderation flags and reporter internals
    never leave the server; the answer is included only when this
    viewer may see it."""
    out = {
        "id": question.get("id"),
        "listing_id": question.get("listing_id"),
        "country_code": question.get("country_code"),
        "asker_id": question.get("asker_id"),
        "text": question.get("text"),
        "status": question.get("status"),
        "created_at": question.get("created_at"),
        "updated_at": question.get("updated_at"),
        "answer": None,
    }
    if answer_visible_to(question, viewer_id, seller_id, is_admin):
        answer = question.get("answer") or {}
        out["answer"] = {
            "text": answer.get("text"),
            "status": answer.get("status"),
            "created_at": answer.get("created_at"),
            "updated_at": answer.get("updated_at"),
        }
    if is_admin:
        out["moderation_flags"] = list(question.get("moderation_flags") or [])
        answer = question.get("answer") or {}
        out["answer_moderation_flags"] = list(
            answer.get("moderation_flags") or [])
    return out


def seo_qa_pairs(questions: list[dict]) -> list[tuple[str, str]]:
    """(question, answer) pairs honest enough for bot HTML + FAQPage
    schema: approved question AND approved non-empty answer only, in
    the order given (callers pass oldest-first for stable documents).
    Masked text is what was stored, so nothing unmasked can appear."""
    pairs = []
    for question in questions or []:
        if not answer_is_public(question):
            continue
        q = str(question.get("text") or "").strip()
        a = str((question.get("answer") or {}).get("text") or "").strip()
        if q and a:
            pairs.append((q, a))
    return pairs


def public_qa_texts(questions: list[dict]) -> list[dict]:
    """Approved questions for the visible bot-HTML section (answered or
    not — an unanswered approved question is still real public content;
    it just earns no FAQ schema)."""
    out = []
    for question in questions or []:
        if not question_is_public(question):
            continue
        text = str(question.get("text") or "").strip()
        if not text:
            continue
        answer = None
        if answer_is_public(question):
            answer = str((question.get("answer") or {}).get("text")).strip()
        out.append({"question": text, "answer": answer})
    return out
