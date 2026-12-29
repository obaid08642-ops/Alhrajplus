// S06 — no-payments exposure gate (owner policy, 2026-12-29).
//
// Shaary is free for every user: no payments, wallets, coin balances,
// paid/earned visibility boosts, showcases, stakes/wagers, affiliate
// links or paid banners/ads anywhere in the product. Every legacy
// economy surface answers an explicit 410 Gone (never a fake success,
// never a silent 404 that clients retry as a transient error), and no
// handler behind this gate may credit, debit, grant or burn anything.
//
// Legacy data is NOT deleted: coin ledgers, referral rows, ads and
// stake rows stay in D1 frozen for audit. The only legacy writes that
// remain allowed anywhere in Workers are stake REFUNDS (returning a
// held stake to its owner, idempotently) and clearing elapsed/legacy
// boost markers so they can never affect ordering or badges again.
//
// The single exception carved out of the admin patterns below is the
// legacy meetup-stake dispute settlement queue
// (/api/admin/meetup-stake-disputes): it exists only to refund old
// stakes and refuses any burn decision.
import { errorJson } from './http.ts';

const REMOVED_PATTERNS: readonly RegExp[] = [
  // Whole economy families, including aliases that never existed
  // (payment/checkout/subscription/affiliate/wager): explicit 410.
  /^\/api\/(coins|wallet|economy|missions|referral|ads|payments?|checkout|billing|subscriptions?|premium|affiliate|wagers?|stakes?|topup|top-up)(\/|$)/,
  // Economy segments nested under another family.
  /^\/api\/(?:[^/]+\/)*(coins|wallet|topup|top-up|checkout|affiliate|wager|showcase)(\/|$)/,
  // Per-listing visibility purchase/state.
  /^\/api\/listings\/[^/]+\/boost(\/|$)/,
  // Seller showcase (coin-priced storefront visibility).
  /^\/api\/seller\/showcase(\/|$)/,
  // Meetup stake placement/config/code/dispute. Free viewing
  // check-in (/api/viewings/{id}/check-in) is NOT matched.
  /^\/api\/viewings\/stake-config(\/|$)/,
  /^\/api\/viewings\/[^/]+\/stake(\/|$)/,
  // Admin economy: grants, ads/banners, economy/referral config,
  // finance/economy dashboards, referral boards.
  /^\/api\/admin\/(coins|ads|economy|referrals|finance)(\/|$)/,
  /^\/api\/admin\/controls\/(economy_config|referrals_config)(\/|$)/,
];

/** True when the path is a removed payment/coin/visibility surface. */
export function isRemovedEconomyPath(pathname: unknown): boolean {
  if (typeof pathname !== 'string' || pathname.length > 2048) return false;
  // Trailing slashes and duplicate slashes must not smuggle a removed
  // surface past the gate to a handler that normalizes them.
  const clean = pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '') || '/';
  return REMOVED_PATTERNS.some((re) => re.test(clean));
}

/** Explicit 410 for every removed economy surface, any method/auth. */
export function removedEconomyResponse(): Response {
  return errorJson(410, 'feature_removed', 'feature_removed', {
    reason: 'no_payments_policy',
    free: true,
  });
}

/** Gate helper for dispatchers: Response when removed, else null. */
export function economyGate(pathname: unknown): Response | null {
  return isRemovedEconomyPath(pathname) ? removedEconomyResponse() : null;
}
