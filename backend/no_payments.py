"""S06 — no-payments exposure gate for the legacy Python backend.

Owner policy (2026-12-29): Shaary is free for every user — no
payments, wallets, coin balances, paid/earned visibility boosts,
showcases, stakes/wagers, affiliate/referral rewards or paid
banners/ads anywhere in the product. This mirrors
workers/src/no-payments.ts so the parallel FastAPI backend answers
the same explicit 410 Gone (never a fake success, never a silent
404 that clients retry as a transient error) on every legacy
economy surface, any method, guest or member.

Legacy data is NOT deleted: coin ledgers, referral rows, ads and
stake rows stay in Mongo frozen for audit. The only legacy coin
write still allowed anywhere in this backend is a meetup-stake
REFUND (returning a held stake to its owner, idempotently), plus
clearing legacy boost/showcase markers so they can never affect
ordering or badges again.

The single exception carved out of the admin patterns below is the
legacy meetup-stake dispute settlement queue
(/api/admin/meetup-stake-disputes): it exists only to refund old
stakes and refuses any burn decision.
"""
import re

_REMOVED_PATTERNS = (
    # Whole economy families, including aliases that never existed
    # (payment/checkout/subscription/affiliate/wager): explicit 410.
    re.compile(
        r"^/api/(coins|wallet|economy|missions|referral|ads|payments?"
        r"|checkout|billing|subscriptions?|premium|affiliate|wagers?"
        r"|stakes?|topup|top-up)(/|$)"),
    # Economy segments nested under another family.
    re.compile(
        r"^/api/(?:[^/]+/)*(coins|wallet|topup|top-up|checkout"
        r"|affiliate|wager|showcase)(/|$)"),
    # Per-listing visibility purchase/state.
    re.compile(r"^/api/listings/[^/]+/boost(/|$)"),
    # Seller showcase (coin-priced storefront visibility).
    re.compile(r"^/api/seller/showcase(/|$)"),
    # Meetup stake placement/config/code/dispute. Free viewing
    # check-in (/api/viewings/{id}/check-in) is NOT matched.
    re.compile(r"^/api/viewings/stake-config(/|$)"),
    re.compile(r"^/api/viewings/[^/]+/stake(/|$)"),
    # Admin economy: grants, ads/banners, economy/referral config,
    # finance dashboards, referral boards.
    re.compile(r"^/api/admin/(coins|ads|economy|referrals|finance)(/|$)"),
    re.compile(
        r"^/api/admin/controls/(economy_config|referrals_config)(/|$)"),
)

# Same body the Workers gate returns (workers/src/no-payments.ts).
REMOVED_PAYLOAD = {
    "detail": "feature_removed",
    "code": "feature_removed",
    "reason": "no_payments_policy",
    "free": True,
}


def is_removed_economy_path(pathname) -> bool:
    """True when the path is a removed payment/coin/visibility surface."""
    if not isinstance(pathname, str) or len(pathname) > 2048:
        return False
    # Trailing slashes and duplicate slashes must not smuggle a
    # removed surface past the gate to a handler that normalizes them.
    clean = re.sub(r"/{2,}", "/", pathname).rstrip("/") or "/"
    return any(pattern.search(clean) for pattern in _REMOVED_PATTERNS)
