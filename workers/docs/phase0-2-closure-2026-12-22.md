# Phase 0-2 closure record — 2026-12-22 (Group A)

Scope: complete local code for phases 0-2 on top of main b61b2ad4
(#360 Phase 7 merged; #361/#362 open, zero file overlap except
migration numbering — this batch uses 0025, #361 uses 0023) plus the parallel gap-fix batch (country seed, OTP race,
legacy auth, meta/catalog, coins country balance, cron honesty, KYC).
This batch complements/verifies that work; it does not duplicate it.
Disposable local only; nothing deployed.

## Phase 0 — inventory/schema/contracts

- Routes: 609 mapped in contracts/routes.json (checker green), incl.
  locations + KYC routes the first gate review found missing.
- Collections: 143/143 dispositioned (schema-map.md); field level:
  core 5 collections + categories in field-map-core.md, remaining 138
  collections / 1,330 legacy keys classified columns 356 / renamed 218
  / quarantine-json 756, zero unclassified (field-map-remaining.md,
  scripts/check-field-map.mjs).
- Env/secrets disposition: env-disposition.md; new vars declared in
  env.ts (PASSWORD_AUTH_MODE, PASSWORD_VERIFIER_URL/KEY).
- Tables added by this batch: auth_rate_events, phone_verifications
  (migration 0025); auth_tokens + kyc_submissions came with 0024 gap-fix. coins_ledger_new /
  seller_offers_new are in-migration rebuild temporaries, not tables.
- Honest remainder: production-document-only keys are quarantined by
  loader rule, not pre-listed (no prod census exists locally);
  per-route snapshot shapes remain the contracts/snapshots set.

## Phase 1 — auth/account

- Legacy routes live in Workers: login, register, forgot-password,
  reset-password, verify-email (GET+POST), resend-verification,
  phone-verification start/confirm, me/stats, request-account-deletion,
  users/me/kyc + admin kyc queue/decision/revoke/purge/document,
  verify/phone (public coarse), well-known set + auth.md.
- Password OPTIONAL, never required. Default mode otp_only (Workers
  Free CPU): password routes answer honest 503 with email/Telegram OTP
  + social alternatives. local_pbkdf2 = PBKDF2-HMAC-SHA256 100k (the
  Workers deriveBits ceiling; the gap-fix 210k would throw on the
  platform), opt-in for Paid CPU. external = verifier service
  (PASSWORD_VERIFIER_URL/KEY). No weak hashing in any mode; unknown
  accounts get a dummy verify + generic error.
- Hardening: login lockout 5/15min account + 20/15min IP (hashed keys),
  forgot/resend rate limits + zero enumeration (no email_sent leak),
  register IP limit + hash-before-insert + user/identity batch,
  reset hashes before consuming the token, replaces all password
  identities, revokes sessions + push subscriptions.
- Phone verification without SMS: OTP to linked Telegram / verified
  email (or explicit channel+identifier), account-country wall,
  3 starts/15min, single-use code, phone claimed only on confirm.
- KYC flag-gated OFF by default; consent + front document + lowercase
  country-prefixed media key + one pending; DELETE withdraws pending
  and approved (badge actually revoked); badge expiry honored.
- Guest-first preserved: browse/search/detail/meta public; account
  only for publish/contact/comment/reveal (guest gate matrix).
- Owner remainder: OAuth provider keys + redirect URIs, Telegram bot,
  email sender, KYC legal enablement, password mode choice
  (Paid local vs external verifier), domain for well-known issuers.

## Phase 2 — listings/search/meta

- Meta/catalog country-scoped with scoped cache (public only when the
  country is explicit, private otherwise; unsupported = 400, never a
  silent substitute), car/phone cascade, lifecycle, legacy map.
- Search: Arabic FTS5 normalization + per-country dialect synonyms,
  bm25 title-weighted ranking, boosted first, cursor keyset paging,
  price/popular/nearest sorts, hidden-listing exclusion per viewer.
- Load indexes (0025, country-first, partial to public predicate):
  public price, category+price, city+price, popular expression;
  EXPLAIN proof in groupa-02 tests (index SEARCH, no listings scan).
- Ranking golden: exact-title > description-only, price/popular order
  exact, EG/SA twins never cross (adversarial isolation suite).
- Honest remainder: real load numbers need a deployed D1 + traffic
  simulation (free-tier ceilings in the plan); synonym quality grows
  with real search logs; no external search engine by owner decision.

## Gate evidence

- workers full test suite + strict tsc: see README-RAISE.md of the
  staged batch for the exact run counts on this tree.
- Isolation adversarial: country-isolation + listings + groupa-02
  suites (crafted params, cursor replay across countries, foreign
  category/city, phone/KYC/meta country walls).
