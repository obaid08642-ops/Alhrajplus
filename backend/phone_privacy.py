"""Guest phone secrecy for FastAPI listing-detail payloads.

Law (parity with Workers reveal-contact): the seller's full phone number
never rides a listing payload to an unauthenticated guest. A signed-in
viewer keeps today's behaviour (the number is in the detail payload when
the seller opted in via ``show_phone`` and contact is not hidden); the
owner/self view is unchanged. ``show_phone`` false (or any malformed
non-true value) and seeker ``contact_hidden`` hide the number from
everyone, exactly as before.

Guests still learn *that* a number exists (``seller.has_phone``) and
that revealing it needs an account
(``seller.phone_reveal_requires_auth``), so clients can show the
login gate instead of a dead button -- without the number itself.
"""

from __future__ import annotations


def _shown(item: dict) -> bool:
    """Only an explicit true shows the phone. Malformed stored values
    (``"false"``, ``0``, ``None``) fail closed as hidden; a missing key
    keeps the historical default (shown)."""
    if "show_phone" not in item:
        return True
    value = item.get("show_phone")
    return value is True or (type(value) is int and value == 1)


def apply_detail_phone_privacy(item: dict, seller, viewer) -> None:
    """Mutate ``item``/``seller`` in place for one detail response.

    ``viewer`` is the optional-auth user dict, or ``None`` for a guest.
    Call after ``item["contact_hidden"]`` is resolved. The top-level
    ``contact_phone`` is also nulled for guests/hidden listings as
    defence in depth (the public scrub pops it later regardless).
    """
    if not isinstance(item, dict):
        return
    hidden = bool(item.get("contact_hidden")) or not _shown(item)
    is_guest = not (isinstance(viewer, dict) and viewer.get("id"))
    custom = None
    if item.get("contact_phone_source") == "custom":
        raw = item.get("contact_phone")
        if isinstance(raw, str) and raw.strip():
            custom = raw.strip()
    if isinstance(seller, dict):
        has_number = bool(
            custom or seller.get("phone_full") or seller.get("phone"))
        # Never advertise a number the seller hid.
        seller["has_phone"] = bool(has_number and not hidden)
        seller["phone_reveal_requires_auth"] = bool(
            is_guest and not hidden and has_number)
        if hidden or is_guest:
            seller["phone_full"] = None
            seller["phone"] = None
        elif custom:
            # Per-listing number wins; the account local number must
            # not ride along beside it.
            seller["phone_full"] = custom
            seller["phone"] = None
    if hidden or is_guest:
        item["contact_phone"] = None
