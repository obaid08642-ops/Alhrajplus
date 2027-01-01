// No-payments gate + earned-only referral coins (owner decisions
// 2026-12-29 no payments; 2026-12-30 earned referral coins restored).
//
// Shaary has NO payments at all: no wallet, top-up/purchase, checkout,
// billing, subscriptions/premium, paid boosts, ads/banners, affiliate,
// stakes/wagers, showcase, or mission/welcome/publish/share rewards.
// Every such surface answers an explicit 410 Gone (never a fake
// success, never a silent 404 clients retry as transient).
//
// The ONLY coin economy that exists: coins earned by inviting others
// (a fixed configured amount per qualified referral, credited to the
// referrer) and spent only on upgrading/featuring the earner's own
// listings. The exact allowlist below is the whole surface:
//
//   GET  /api/coins/me            balance + packages + expiry summary
//   GET  /api/coins/ledger        own referral-era ledger
//   POST /api/coins/spend         spend on own listing upgrade
//   GET  /api/economy/config      public referral/package config
//   GET  /api/referral/me         own invite code + counts
//   POST /api/referral/open       record open / link invitee at signup
//   POST /api/listings/{id}/boost          spend (same core as spend)
//   GET  /api/listings/{id}/boost/quote    owner quote
//   DELETE /api/listings/{id}/boost        cancel own boost, no refund
//   GET  /api/admin/coins/users/{id}       admin read balance/ledger
//   GET  /api/admin/referrals              admin referral/review queue
//   POST /api/admin/referrals/{id}/review  human approve/reject only
//   GET|PUT /api/admin/economy/config      referral/package config only
//
// Admin can never grant coins arbitrarily (coins/grant stays 410),
// and the legacy meetup-stake dispute queue
// (/api/admin/meetup-stake-disputes) remains refund-only. Legacy
// ledger rows stay frozen for audit; the spendable balance counts
// only post-epoch referral credits minus upgrade spends/expiry
// (migration 0051).
import { errorJson } from './http.ts';

const ALLOWED_PATTERNS: readonly RegExp[] = [
  /^\/api\/coins\/(me|ledger|spend)$/,
  /^\/api\/economy\/config$/,
  /^\/api\/referral\/(me|open)$/,
  /^\/api\/listings\/[^/]+\/boost(\/quote)?$/,
  /^\/api\/admin\/coins\/users\/[^/]+$/,
  /^\/api\/admin\/referrals(\/[^/]+\/review)?$/,
  /^\/api\/admin\/economy\/config$/,
];

const REMOVED_PATTERNS: readonly RegExp[] = [
  // Whole removed families, including aliases that never existed
  // (payment/checkout/subscription/affiliate/wager): explicit 410.
  // coins/economy/referral appear here too; the allowlist above is
  // checked first, so only their non-allowlisted children are 410.
  /^\/api\/(coins|wallet|economy|missions|referral|ads|payments?|checkout|billing|subscriptions?|premium|affiliate|wagers?|stakes?|topup|top-up|showcase)(\/|$)/,
  // Removed segments nested under another family.
  /^\/api\/(?:[^/]+\/)*(coins|wallet|topup|top-up|checkout|affiliate|wager|showcase)(\/|$)/,
  // Seller showcase (separate visibility purchase): stays removed;
  // listing upgrade packages are the only spend.
  /^\/api\/seller\/showcase(\/|$)/,
  // Meetup stake placement/config/code/dispute. Free viewing
  // check-in (/api/viewings/{id}/check-in) is NOT matched.
  /^\/api\/viewings\/stake-config(\/|$)/,
  /^\/api\/viewings\/[^/]+\/stake(\/|$)/,
  // Admin: no grants, ads/banners, finance dashboards, or the
  // duplicate controls config surface. Read/review/config paths in
  // the allowlist are checked first.
  /^\/api\/admin\/(coins|ads|economy|referrals|finance)(\/|$)/,
  /^\/api\/admin\/controls\/(economy_config|referrals_config)(\/|$)/,
];

function cleanPath(pathname: unknown): string | null {
  if (typeof pathname !== 'string' || pathname.length > 2048) return null;
  // Trailing slashes and duplicate slashes must not smuggle a removed
  // surface past the gate to a handler that normalizes them.
  return pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '') || '/';
}

/** Removed-surface matching only: case and percent-encoded spellings
 *  (/api/WALLET, /api/%77allet, /api/coins%2fgrant) are the same
 *  removed surface and must answer the same explicit 410, never a
 *  retryable-looking 404. The earned-coins allowlist stays exact-case
 *  (checked first), so this can only widen the 410, never an allow. */
function removedMatchPath(clean: string): string {
  const decoded = clean.split('/').map((seg) => {
    try { return decodeURIComponent(seg); } catch { return seg; }
  }).join('/');
  return decoded.replace(/\/{2,}/g, '/').replace(/\/+$/, '')
    .toLowerCase() || '/';
}

/** True for the exact earned-referral-coins allowlist. */
export function isEarnedCoinsPath(pathname: unknown): boolean {
  const clean = cleanPath(pathname);
  return clean !== null && ALLOWED_PATTERNS.some((re) => re.test(clean));
}

/** True when the path is a removed payment/visibility surface. */
export function isRemovedEconomyPath(pathname: unknown): boolean {
  const clean = cleanPath(pathname);
  if (clean === null) return false;
  if (ALLOWED_PATTERNS.some((re) => re.test(clean))) return false;
  const match = removedMatchPath(clean);
  return REMOVED_PATTERNS.some((re) => re.test(match));
}

/** Explicit 410 for every removed surface, any method/auth. */
export function removedEconomyResponse(): Response {
  return errorJson(410, 'feature_removed', 'feature_removed', {
    reason: 'no_payments_policy',
    purchasable: false,
    coins: 'earned_only_never_money',
    earn_via: ['referral_invite'],
    spend_on: ['listing_upgrade'],
  });
}

/** Gate helper for dispatchers: Response when removed, else null. */
export function economyGate(pathname: unknown): Response | null {
  return isRemovedEconomyPath(pathname) ? removedEconomyResponse() : null;
}
