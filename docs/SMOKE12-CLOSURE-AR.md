# Smoke round 12 — closure

Commits: `d8f5009` (A OAuth/auth), `c7c7908` (C public/internal),
`672352f` (B admin families), plus coordinator integration (smoke
checks + digest/contact/analytics leftovers). No GitHub writes.

## Coverage
Smoke 365 → **439/439** (+74 checks). AST route coverage (same
static method before/after: route decorators vs smoke call sites,
non-HEAD, whole app 413 routes): 180/413 = 43.6% → **234/413 =
56.7%**. (Round-11's 45.5% used a slightly different counting;
the delta here is measured with one method on both sides.)
Families taken from 0%: OAuth snap/x/apple + google callbacks,
admin team/analytics/referrals/banned-words/feature-flags/
contact-messages/monitoring, meta/*, ads click/impression,
discovery, agent/MCP/well-known, voice, push preferences/test,
cron/debug/metrics/IndexNow, health/OG.

## A. OAuth/auth defects fixed
- OAuth state expiry never checked on GET callbacks (apple states
  had no TTL at all): shared atomic `_claim_oauth_state` with
  expiry on all six callbacks.
- Provider `error` reflected raw into redirect Location
  (`x#access_token=…` session fixation): allowlist sanitizer,
  error paths consume state.
- Logout after access expiry revoked nothing (30-day refresh
  survived); cookie shadowed Bearer; refresh-cookie-only logout
  revoked nothing. Now revokes every distinct (sid, sub).
- Google linking keyed on email only (recycled Workspace address
  inherits account): `google_sub` binding, 409 on mismatch.
- Token-fragment redirect fell back to request Host: canonical
  `_public_site_url()`.
- Apple callback accepted form-supplied `id_token`; native
  `user_id` fallback removed (must equal signed `sub`).
- X/Snap placeholder-email re-pointing; banned accounts mutated
  before ban check (all providers) — now refused first.
- Provider name/avatar unbounded/unchecked: capped, https-only.
- `/auth/providers` reported incompletable providers.
- Resend-verification mailed OAuth placeholder addresses.
- Account-deletion requests now stamp `country_code`.

## B. Admin defects fixed
- Team: canonical owner revocable by any admin; banned grant
  silently activated on unban; grant-by-email to unverified
  squatter; mutual-revoke race → zero admins (serialized +
  conditional update); revoke now kills demoted sessions;
  idempotent no-op, no false audit; real team count.
- Referrals: `bool("false")` enabled programme; strict types,
  range refusal, audit old→new; bogus status widened to all;
  `reward_transaction_id`/`updated_by` leaks projected out.
- Feature flags: DB error faked defaults (save would clobber
  truth) → 503 fail-closed; empty 422; unknown keys pruned.
- Banned words: non-string 500; 1-char word = match-everything
  DoS; case-dup false audit; phantom delete seeded + logged;
  deleting last word resurrects seed list → 409 guard.
- Theme: unvalidated strings into public CSS vars → validated
  whitelist merge. Logs: `_admin_log` sanitizes meta at write
  and read. Analytics: visitor/user ids + token-bearing
  `last_path` leaked → stripped before grouping. Contact:
  projection, skip cap, conditional transition. Monitoring:
  projection + in-flight 409. Digest test: 120s cooldown.
  Finance: `this_month_count` was all-time; `money_holding:false`.

## C. Public/internal defects fixed
- `/api/ads` absent country returned every country's ads,
  counters public; discovery unsupported country silently served
  SA; meta explicit unsupported fell back to cross-market
  taxonomy; OG ignored unsupported country. All 400/404 parity.
- `_metrics` top_paths echoed IndexNow key file/token segments;
  debug listings-raw returned full docs (now redacted);
  db-check leaked driver exception text.
- Private/internal responses had no Cache-Control (push prefs,
  voice ICE/signals/history, debug, metrics, cron, IndexNow):
  now private/no-store.
- Ad click/impression unbounded incl. inactive/nonexistent:
  active-only, per-(ad,IP) 60s dedupe, no existence oracle.
  New rate buckets (ads/push_test/voice/og/meta/internal/cron);
  push/test per-user cooldown; health ping cached/bounded;
  IndexNow resubmit 1/hour + audit; cron non-ASCII secret 500→403.
- MCP ignored its published inputSchema (bool prices, string
  limits, dict query/id echoed): enforced; tools/list no-store.
- Voice ICE scheme validation; call_id format; feed scrub of
  `data:`/`javascript:` images + nested contact keys.

## Coordinator leftovers
- `/api/cron/daily-digest` same non-ASCII compare_digest 500 → 403.
- Contact submit stamps `country_code` (account or header,
  supported-only) so admin queue can be market-scoped.
- Analytics ingest strips path query/fragment at storage
  (token-bearing paths no longer persist).
- `test_admin_overview` grant fixture now email_verified.

## Verification (actually run)
Smoke **439/439**; new tests auth 18 + admin 21 + public 15 +
admin_overview = **61 passed**; guards wiring 386/301/0 broken,
SEO 58/58, speed OK (175.6KB), keyword map pass (8 سيكل
warnings = human decision), design tokens 0 drift, i18n guard
green; CRA build exit 0.

## Honest remainder
- OAuth state not bound to initiating browser (login-CSRF needs
  state cookie + frontend coordination — dedicated slice).
- Apple native no nonce/freshness; legacy Google links bind
  trust-on-first-use; resend cooldown check-then-act.
- Locks/cooldowns/ad-dedupe in-process (single-worker caveat);
  TURN credential static for any authed user (short-lived REST
  credentials recommended).
- Banned-words proper empty-set marker; analytics legacy rows
  stripped at read only.
- Coverage 56.7% — 179 routes remain (next: user deletes/follow/
  search-history, remaining admin listings/reports/notifications,
  geo/*, seo data endpoints, static-pages, employers).
- No live Mongo/browser/device run; name/domain owner-deferred.
