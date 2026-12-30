"""S06 amended (owner decision 2026-12-30) — payments gate.

Shaary has NO payments: no wallet, purchase, top-up, checkout,
subscription, premium, stake/wager, paid banners/ads or affiliate
anywhere. The single exception is EARNED-ONLY referral coins: a
fixed number of coins for inviting others (qualified invite), held
as a coins balance/ledger (not a wallet, never cash, never bought
or topped up) and spent only on featuring/upgrading the owner's
own listings (boost products/packages). Every other legacy economy
surface answers the same explicit 410 Gone (never a fake success,
never a silent 404 that clients retry as a transient error), any
method, guest or member.

Restored exact paths (auth/ownership/country/limit checks live in
the handlers; this gate only stops everything else):
  GET  /api/referral/me        own invite code + qualified count
  POST /api/referral/open      invite-link open tracking (no coins)
  GET  /api/coins/me           own earned-coins balance
  GET  /api/coins/ledger       own earned-coins ledger
  POST /api/coins/spend        spend on own listing (Workers
                               contract; same priced boost core,
                               never an arbitrary debit)
  GET  /api/economy/config     fixed referral amounts + packages
  GET  /api/listings/{id}/boost/quote
  POST /api/listings/{id}/boost   spend earned coins, own listing
  DELETE /api/listings/{id}/boost
  GET  /api/admin/referrals    admin referral/review queue
  POST /api/admin/referrals/{id}/review  human approve/reject only
Welcome /
publish / share / mission earning stays 410; referral is the only
earn path. Admin grants and admin economy/referral config stay 410.

Legacy data is NOT deleted: wallet rows, ads and stake rows stay in
Mongo frozen for audit. The only legacy coin write besides referral
earn / boost spend is a meetup-stake REFUND (returning a held stake
to its owner, idempotently). The admin meetup-stake dispute queue
(/api/admin/meetup-stake-disputes) exists only for that refund and
refuses any burn decision.
"""
import re

# Exact earned-only referral/coins/boost surfaces. Anything else
# under those families (spend, claim-welcome-bonus, leaderboard,
# admin grants/config, boost sub-paths, ...) stays removed.
_ALLOWED_PATTERNS = (
    re.compile(r"^/api/referral/(me|open)$"),
    re.compile(r"^/api/coins/(me|ledger|spend)$"),
    re.compile(r"^/api/admin/referrals(/[^/]+/review)?$"),
    re.compile(r"^/api/economy/config$"),
    re.compile(r"^/api/listings/[^/]+/boost(/quote)?$"),
)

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
    # Per-listing visibility purchase/state (exact boost allowed above).
    re.compile(r"^/api/listings/[^/]+/boost(/|$)"),
    # Seller showcase (coin-priced storefront visibility).
    re.compile(r"^/api/seller/showcase(/|$)"),
    # Meetup stake placement/config/code/dispute. Free viewing
    # check-in (/api/viewings/{id}/check-in) is NOT matched.
    re.compile(r"^/api/viewings/stake-config(/|$)"),
    re.compile(r"^/api/viewings/[^/]+/stake(/|$)"),
    # Admin economy: grants, ads/banners, economy/referral config,
    # finance dashboards (exact referrals queue/review allowed above;
    # referrals/config and any other sub-path stay removed).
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
    """True when the path is a removed payment/economy surface.

    The exact earned-only referral/coins/boost paths above are the
    only exception; lookalikes (extra segments, nested coins/wallet)
    stay removed."""
    if not isinstance(pathname, str) or len(pathname) > 2048:
        return False
    # Trailing slashes and duplicate slashes must not smuggle a
    # removed surface past the gate to a handler that normalizes them.
    clean = re.sub(r"/{2,}", "/", pathname).rstrip("/") or "/"
    if any(pattern.search(clean) for pattern in _ALLOWED_PATTERNS):
        return False
    return any(pattern.search(clean) for pattern in _REMOVED_PATTERNS)
