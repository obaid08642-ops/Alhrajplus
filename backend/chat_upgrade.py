"""Axis-5 chat/calls upgrade: pure, DB-free policy logic.

Covers the WhatsApp/Messenger/FaceTime gaps that were buildable on the
existing 1:1 marketplace model (see docs/CHAT-CALLS-UPGRADE-AR.md):

  * message edit window (15 min, own text only — WhatsApp parity)
  * presence / last-seen / read-receipt / typing privacy (user-controlled,
    reciprocal read receipts like WhatsApp)
  * per-user conversation state: pin / archive / mute (with expiry)
  * starred messages toggle
  * in-conversation search query sanitising
  * call-quality classification from WebRTC getStats() counters
    (mirrored in web VoiceCallModal + mobile NativeVoiceCall)

Everything here is deterministic and unit-tested without Mongo; server.py
owns persistence, auth and WS fan-out.
"""
from __future__ import annotations

import math
import re
from datetime import datetime, timedelta, timezone

EDIT_WINDOW_SECONDS = 15 * 60
SEARCH_MIN_LEN = 2
SEARCH_MAX_LEN = 80
MUTE_MAX_HOURS = 24 * 365

LAST_SEEN_MODES = ("everyone", "partners", "nobody")
DEFAULT_PRIVACY = {
    "last_seen": "partners",   # exact for partners, day-bucket otherwise
    "online": True,            # show live online dot to partners
    "read_receipts": True,     # reciprocal: off hides both directions
    "typing": True,            # typing / recording activity indicator
}


def _parse_dt(value):
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    if isinstance(value, str) and value:
        try:
            dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    return None


# ---------------------------------------------------------------- edit ---
def edit_allowed(msg: dict, user_id: str, now: datetime | None = None):
    """Return (ok, reason). Only own, non-deleted, text-bearing messages
    inside the edit window may change (media/voice/location are final,
    matching WhatsApp)."""
    if not isinstance(msg, dict) or msg.get("sender_id") != user_id:
        return False, "not_sender"
    if msg.get("deleted"):
        return False, "deleted"
    text = msg.get("text")
    if not isinstance(text, str) or not text.strip():
        return False, "no_text"
    if msg.get("system_type"):
        return False, "system"
    sent = _parse_dt(msg.get("ts"))
    if sent is None:
        return False, "no_ts"
    now = now or datetime.now(timezone.utc)
    age = (now - sent).total_seconds()
    if age < 0 or age > EDIT_WINDOW_SECONDS:
        return False, "window_expired"
    return True, ""


# ------------------------------------------------------------- privacy ---
def normalize_privacy(raw) -> dict:
    """Coerce a stored/client privacy blob to the canonical shape.
    Unknown keys dropped; invalid values fall back to defaults (never
    silently widen visibility beyond the default)."""
    out = dict(DEFAULT_PRIVACY)
    if isinstance(raw, dict):
        mode = raw.get("last_seen")
        if mode in LAST_SEEN_MODES:
            out["last_seen"] = mode
        for key in ("online", "read_receipts", "typing"):
            if isinstance(raw.get(key), bool):
                out[key] = raw[key]
    return out


def presence_view(privacy: dict, *, is_self: bool, is_partner: bool) -> dict:
    """What a viewer may learn: {online: bool-allowed, last_seen:
    'exact'|'day'|'none'}. Self always sees everything."""
    if is_self:
        return {"online": True, "last_seen": "exact"}
    p = normalize_privacy(privacy)
    if p["last_seen"] == "nobody":
        last_seen = "none"
    elif p["last_seen"] == "everyone" or is_partner:
        last_seen = "exact"
    else:
        last_seen = "day"  # same-market stranger: coarsened (prior rule)
    # Online dot only for partners, and only when the owner allows it;
    # hiding last-seen entirely also hides the live dot (WhatsApp rule).
    online = bool(p["online"] and is_partner and p["last_seen"] != "nobody")
    return {"online": online, "last_seen": last_seen}


def presence_broadcast_allowed(privacy: dict) -> bool:
    """WS presence fan-out to partners is all-or-nothing per event, so it
    is suppressed when the owner hides online state or last-seen."""
    p = normalize_privacy(privacy)
    return bool(p["online"] and p["last_seen"] != "nobody")


def receipts_visible(reader_privacy: dict, viewer_privacy: dict) -> bool:
    """Reciprocal read receipts: turning yours off hides the other
    party's receipts from you too (WhatsApp semantics)."""
    return bool(normalize_privacy(reader_privacy)["read_receipts"]
                and normalize_privacy(viewer_privacy)["read_receipts"])


def typing_visible(sender_privacy: dict) -> bool:
    return bool(normalize_privacy(sender_privacy)["typing"])


# ------------------------------------------------- conversation state ---
def _members(values) -> list:
    """Stored *_for arrays only; a stray string is not a member list
    (substring membership would mute/pin the wrong user)."""
    if isinstance(values, (list, tuple, set)):
        return [v for v in values if isinstance(v, str)]
    return []


def _toggle_member(values, user_id: str, on: bool) -> list:
    current = _members(values)
    if on and user_id not in current:
        current.append(user_id)
    if not on:
        current = [v for v in current if v != user_id]
    return current


def apply_convo_state(convo: dict, user_id: str, patch: dict,
                      now: datetime | None = None) -> dict:
    """Compute the $set fields for a per-user pin/archive/mute patch.
    Only keys present in ``patch`` change. ``muted`` accepts bool;
    ``mute_hours`` (with muted=True) sets an expiry, absent = indefinite.
    Returns {} for an empty/invalid patch."""
    now = now or datetime.now(timezone.utc)
    out: dict = {}
    if not isinstance(patch, dict):
        return out
    if not isinstance(convo, dict):
        convo = {}
    if isinstance(patch.get("pinned"), bool):
        out["pinned_for"] = _toggle_member(
            convo.get("pinned_for"), user_id, patch["pinned"])
    if isinstance(patch.get("archived"), bool):
        out["archived_for"] = _toggle_member(
            convo.get("archived_for"), user_id, patch["archived"])
    if isinstance(patch.get("muted"), bool):
        out["muted_for"] = _toggle_member(
            convo.get("muted_for"), user_id, patch["muted"])
        raw_until = convo.get("muted_until")
        until_map = dict(raw_until) if isinstance(raw_until, dict) else {}
        if patch["muted"]:
            hours = patch.get("mute_hours")
            if isinstance(hours, (int, float)) and not isinstance(hours, bool) \
                    and 0 < hours <= MUTE_MAX_HOURS:
                until_map[user_id] = (
                    now + timedelta(hours=float(hours))).isoformat()
            else:
                until_map.pop(user_id, None)  # indefinite
        else:
            until_map.pop(user_id, None)
        out["muted_until"] = until_map
    return out


def convo_state_for(convo: dict, user_id: str,
                    now: datetime | None = None) -> dict:
    """Per-user flags for list payloads (raw *_for arrays never ship)."""
    if not isinstance(convo, dict):
        convo = {}
    return {
        "pinned": user_id in _members(convo.get("pinned_for")),
        "archived": user_id in _members(convo.get("archived_for")),
        "muted": is_muted(convo, user_id, now),
    }


def is_muted(convo: dict, user_id: str,
             now: datetime | None = None) -> bool:
    if not isinstance(convo, dict) \
            or user_id not in _members(convo.get("muted_for")):
        return False
    raw_until = convo.get("muted_until")
    until = _parse_dt(raw_until.get(user_id)
                      if isinstance(raw_until, dict) else None)
    if until is None:
        return True  # indefinite
    return until > (now or datetime.now(timezone.utc))


def sort_conversations(convos: list, user_id: str) -> list:
    """Pinned first, then most recent — stable for equal timestamps."""
    rows = [c for c in (convos or []) if isinstance(c, dict)]
    return sorted(
        rows,
        key=lambda c: (user_id in _members(c.get("pinned_for")),
                       c.get("last_ts") if isinstance(c.get("last_ts"), str)
                       else ""),
        reverse=True)


# ------------------------------------------------------------ starred ---
def toggle_star(starred_by, user_id: str):
    """Return (new_list, starred_now)."""
    current = _members(starred_by)
    if user_id in current:
        return [v for v in current if v != user_id], False
    current.append(user_id)
    return current, True


# ------------------------------------------------------------- search ---
def search_pattern(query: str):
    """Escaped case-insensitive regex for in-conversation text search,
    or None when the query is too short/long to run."""
    q = query.strip() if isinstance(query, str) else ""
    if not SEARCH_MIN_LEN <= len(q) <= SEARCH_MAX_LEN:
        return None
    return re.escape(q)


# -------------------------------------------------------- call quality ---
def classify_call_quality(loss_pct, jitter_ms, rtt_ms) -> str:
    """'good' | 'fair' | 'poor' from WebRTC stats. Missing counters are
    ignored; all-missing = 'good' (no evidence of trouble, never alarm
    the user on absent data). Thresholds mirror the JS clients."""
    def num(v):
        if not isinstance(v, (int, float)) or isinstance(v, bool):
            return None
        try:
            out = float(v)
        except OverflowError:  # huge int counter: clamp by sign
            return math.inf if v > 0 else -math.inf
        return None if math.isnan(out) else out
    loss, jitter, rtt = num(loss_pct), num(jitter_ms), num(rtt_ms)
    if (loss is not None and loss >= 8) or (jitter is not None and jitter >= 80) \
            or (rtt is not None and rtt >= 600):
        return "poor"
    if (loss is not None and loss >= 3) or (jitter is not None and jitter >= 40) \
            or (rtt is not None and rtt >= 300):
        return "fair"
    return "good"
