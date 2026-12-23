"""Seller-phone secrecy for FastAPI listing payloads + reveal.

Law (parity with Workers reveal-contact): the seller's full phone
number never rides a listing-detail payload -- not to a guest, and
not to a signed-in non-owner either. The only way a non-owner gets
the number is POST /listings/{id}/reveal-contact, which requires
auth, enforces country isolation + blocks, rate-limits per viewer
and writes an audit row before returning the number. The owner/self
view is unchanged. ``show_phone`` false (or any malformed non-true
value) and seeker ``contact_hidden`` hide the number from everyone
except the owner, exactly as before.

Clients still learn *that* a number exists (``seller.has_phone``),
that revealing it needs an account
(``seller.phone_reveal_requires_auth``) and that an authenticated
reveal is available (``seller.phone_reveal_available``), so they
can show the gate instead of a dead/direct button -- without the
number itself. Direct tel:/wa.me actions must be built only from
the reveal response, never from the detail payload.
"""

from __future__ import annotations

import re


def _shown(item: dict) -> bool:
    """Only an explicit true shows the phone. Malformed stored values
    (``"false"``, ``0``, ``None``) fail closed as hidden; a missing key
    keeps the historical default (shown)."""
    if "show_phone" not in item:
        return True
    value = item.get("show_phone")
    return value is True or (type(value) is int and value == 1)


def _custom_phone(item: dict):
    if item.get("contact_phone_source") == "custom":
        raw = item.get("contact_phone")
        if isinstance(raw, str) and raw.strip():
            return raw.strip()
    return None


def contact_hidden(item: dict) -> bool:
    return bool(item.get("contact_hidden")) or not _shown(item)


def contact_phone_for_reveal(item: dict, seller, *, is_owner: bool = False):
    """The number a reveal may return, or None.

    Per-listing custom number wins over the account number. Hidden
    listings (show_phone off/malformed, seeker contact_hidden) yield
    None for everyone except the owner. A value with fewer than 7
    digits is not a dialable number and never leaves.
    """
    if not isinstance(item, dict):
        return None
    if contact_hidden(item) and not is_owner:
        return None
    phone = _custom_phone(item)
    if not phone and isinstance(seller, dict):
        for key in ("phone_full", "phone"):
            raw = seller.get(key)
            if isinstance(raw, str) and raw.strip():
                phone = raw.strip()
                break
    if not phone or len(re.sub(r"\D", "", phone)) < 7:
        return None
    return phone


def apply_detail_phone_privacy(item: dict, seller, viewer) -> None:
    """Mutate ``item``/``seller`` in place for one detail response.

    ``viewer`` is the optional-auth user dict, or ``None`` for a guest.
    Call after ``item["contact_hidden"]`` is resolved. Only the owner
    keeps the number in the payload; every other viewer (guest or
    signed-in) gets has_phone/reveal flags and null phone fields, and
    the top-level ``contact_phone`` is nulled (the public scrub pops
    it later regardless).
    """
    if not isinstance(item, dict):
        return
    hidden = contact_hidden(item)
    viewer_id = viewer.get("id") if isinstance(viewer, dict) else None
    is_guest = not viewer_id
    is_owner = bool(viewer_id) and viewer_id == item.get("user_id")
    custom = _custom_phone(item)
    if isinstance(seller, dict):
        has_number = bool(
            custom or seller.get("phone_full") or seller.get("phone"))
        # Never advertise a number the seller hid.
        seller["has_phone"] = bool(has_number and not hidden)
        seller["phone_reveal_requires_auth"] = bool(
            is_guest and not hidden and has_number)
        seller["phone_reveal_available"] = bool(
            not is_owner and not hidden and has_number)
        if hidden or not is_owner:
            seller["phone_full"] = None
            seller["phone"] = None
        elif custom:
            # Per-listing number wins; the account local number must
            # not ride along beside it.
            seller["phone_full"] = custom
            seller["phone"] = None
    if hidden or not is_owner:
        item["contact_phone"] = None
