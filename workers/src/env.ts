// Environment bindings for the Shaary Worker.
//
// Binding shapes come from @cloudflare/workers-types (devDependency, types
// only — zero runtime dependencies), so D1/R2/Durable Object calls are
// checked against the real platform surface instead of hand-rolled
// structural approximations that can drift from it.
//
// Secrets are OPTIONAL strings: an unconfigured provider must report
// configured=false (see providerFlags in logic.mjs), not crash the Worker.
// Real secret values are set by the owner via `wrangler secret put` / the
// secure vault only — never in wrangler.toml, never in chat, never in git.
//
// Declared-but-unconsumed audit (2026-12-31, 16/119 names): the
// following are declared for disposition completeness but NO worker
// code reads them today, so planting a value changes nothing — do
// not plant secrets expecting an effect until the consuming slice
// lands: KYC_DOC_ENCRYPTION_KEY (KYC badge stays off; no doc store),
// ADMIN_EMAIL/ADMIN_PASSWORD (seed/scripts only),
// AUTOFILL_USER_MAX_PER_HOUR (autofill cap is code-side), POSSESSION_OCR_TOKEN
// (OCR provider client unwired; route answers honest 501),
// SENTRY_TRACES_SAMPLE_RATE (error capture only, no tracing),
// GOOGLE_INDEXING_SERVICE_ACCOUNT_JSON / BING_WEBMASTER_API_KEY /
// YANDEX_WEBMASTER_TOKEN/YANDEX_WEBMASTER_USER_ID/
// YANDEX_WEBMASTER_HOST_ID (IndexNow is the wired submitter),
// IOS_BUNDLE_ID (APPLE_BUNDLE_ID is the consumed name),
// CONTACT_EMAIL/SUPPORT_EMAIL (frontend/mobile config),
// SEO_LANDING_MIN/SEO_LANDING_MIN_SELLERS (landing thresholds are
// code constants guarded by tools/check_thin_landing.py).

export interface Env {
  // Bindings (wrangler.toml; D1/KV/Queue ids are the real shaary.net
  // account resources wired 2026-12-26; R2 bucket still owner-gated).
  // Optional in the type so malformed-env tests and a misconfigured
  // deploy fail closed per route (503 db_not_configured) instead of
  // throwing at the router boundary. Production must bind it.
  DB?: D1Database;
  // Per-country D1 bindings (scale/isolation architecture): when a country
  // outgrows the shared database it gets its own D1 (DB_<CC>) and
  // dbForCountry() routes to it with zero handler changes. All optional:
  // absent = shared DB. Split thresholds in docs/country-isolation-scale.md.
  DB_SA?: D1Database;
  DB_AE?: D1Database;
  DB_KW?: D1Database;
  DB_QA?: D1Database;
  DB_BH?: D1Database;
  DB_OM?: D1Database;
  DB_EG?: D1Database;
  MEDIA?: R2Bucket; // absent until R2 enabled + bucket created (owner step)
  CACHE?: KVNamespace; // shaary-cache (wrangler.toml [[kv_namespaces]])
  JOBS?: Queue; // shaary-jobs producer + consumer (queue-consumer.ts); absent = cron drains only
  CHAT_DO: DurableObjectNamespace;
  AUCTION_DO: DurableObjectNamespace;

  // Plain vars.
  ENVIRONMENT?: string; // 'dev' | 'staging' | 'production'
  BUILD_SHA?: string; // plain var planted at deploy: merged-main commit SHA, echoed sanitized by /health
  D1_READ_REPLICA?: string; // 'on' = public GETs read via D1 replica sessions (owner enables replication first)
  DEFAULT_COUNTRY?: string; // ISO alpha-2 fallback for guest browse
  LISTING_AUTO_APPROVE?: string; // 'on' = clean low-risk listings activate instantly (auto-approve.mjs); absent = manual review

  // Secrets / provider config — all optional, see providerFlags().
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REDIRECT_URI?: string;
  GOOGLE_NATIVE_CLIENT_IDS?: string; // comma list: iOS/Android OAuth client ids (native aud)
  APPLE_CLIENT_ID?: string;
  APPLE_TEAM_ID?: string;
  APPLE_KEY_ID?: string;
  APPLE_PRIVATE_KEY?: string;
  APPLE_REDIRECT_URI?: string;
  X_CLIENT_ID?: string;
  X_CLIENT_SECRET?: string;
  X_REDIRECT_URI?: string;
  SNAPCHAT_CLIENT_ID?: string;
  SNAPCHAT_CLIENT_SECRET?: string;
  SNAPCHAT_REDIRECT_URI?: string;
  EMAIL_OTP_FROM?: string;
  RESEND_API_KEY?: string;
  EMAIL_API_KEY?: string;
  TELEGRAM_BOT_TOKEN?: string; // secret
  TELEGRAM_BOT_USERNAME?: string; // public, no @ (bot-first OTP link)
  TELEGRAM_WEBHOOK_SECRET?: string; // secret, setWebhook secret_token
  PHONE_OTP_WEBHOOK_URL?: string; // owner SMS provider webhook; absent = no SMS proof
  PHONE_OTP_WEBHOOK_KEY?: string; // secret bearer for the SMS webhook
  SESSION_SIGNING_KEY?: string;
  // 'off' rejects the legacy full access token in WS query URLs;
  // scoped 60s tickets (POST /api/ws/ticket) keep working. Flip
  // only after web+mobile clients send tickets.
  WS_LEGACY_QUERY_TOKEN?: string;
  DEMAND_SIGNAL_SALT?: string; // secret; falls back to SESSION_SIGNING_KEY
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_ACCOUNT_ID?: string;

  // Gate-fix additions (2026-12-21): every keep/rename name from
  // docs/env-disposition.md not already declared above. All optional;
  // phase = first migration phase that needs it. No values in git.
  // Phase 1 auth/account (JWT_SECRET renamed to SESSION_SIGNING_KEY above;
  // SENDER_EMAIL renamed to EMAIL_OTP_FROM above).
  MFA_ENCRYPTION_KEY?: string; // secret
  MFA_ISSUER?: string;
  KYC_DOC_ENCRYPTION_KEY?: string; // secret
  KYC_ENABLED?: string; // 'true' only; badge activation owner/legal gated, default off
  // S30 regulated categories (U-078): absent = blocked, fail closed.
  // Plant 'true' ONLY after REGA platform registration/linkage,
  // Nafath advertiser verification and lawyer sign-off exist;
  // a declared licence number is never official verification.
  SA_REAL_ESTATE_REGA_COMPLIANT?: string; // 'true' only
  REGULATED_CATEGORY_SLUGS?: string; // comma list of extra gated slugs
  // Per-slug compliance flags REGULATED_CATEGORY_COMPLIANCE_<SLUG>
  // are read dynamically (regulated-gate.mjs); 'true' only.
  // Optional password mode (plan Phase 1): unset/'otp_only' (default on
  // Workers Free) = password routes answer 503 with OTP/social
  // alternatives; 'local_pbkdf2' = PBKDF2-100k in-Worker (Paid CPU);
  // 'external' = delegate to PASSWORD_VERIFIER_URL with bearer key.
  PASSWORD_AUTH_MODE?: string;
  PASSWORD_VERIFIER_URL?: string;
  PASSWORD_VERIFIER_KEY?: string; // secret
  ADMIN_EMAIL?: string;
  ADMIN_PASSWORD?: string; // secret, seed only
  ADMIN_MFA_REQUIRED?: string;
  APPLE_BUNDLE_ID?: string;
  CORS_ORIGINS?: string;
  CORS_ORIGIN_REGEX?: string;
  // Phase 2 listings/search/AI aids.
  GEMINI_API_KEY?: string; // secret
  EMERGENT_LLM_KEY?: string; // secret
  AI_PROVIDER_ORDER?: string;
  AUTOFILL_USER_MAX_PER_HOUR?: string;
  POSSESSION_OCR_URL?: string;
  POSSESSION_OCR_TOKEN?: string; // secret
  POSSESSION_OCR_REQUIRED?: string;
  // Phase 3 media (R2 + transitional Cloudinary).
  R2_BUCKET?: string;
  R2_ENDPOINT_URL?: string;
  R2_PUBLIC_BASE_URL?: string;
  // S19 discovery map basemap: MapLibre style URL (default
  // OpenFreeMap public instance; point at a self-hosted instance to
  // own the tile supply). tile.openstreetmap.org is rejected in
  // discovery.mjs mapStyleConfig -- not a production tile provider.
  MAP_STYLE_URL?: string;
  MAP_TILE_PROVIDER?: string; // display name only
  MEDIA_PRIMARY_PROVIDER?: string;
  MEDIA_STORAGE_MODE?: string;
  MEDIA_DUAL_FOLDERS?: string;
  CLOUDINARY_CLOUD_NAME?: string;
  CLOUDINARY_API_KEY?: string; // secret
  CLOUDINARY_API_SECRET?: string; // secret
  // Phase 4 calls. Dynamic Cloudflare TURN (turn.mjs): the Worker mints
  // short-lived (ttl 3600s) ICE credentials from the long-lived TURN
  // key; static credentials expire (<=48h) and silently rot.
  TURN_KEY_ID?: string; // Cloudflare Realtime TURN key id (uid)
  TURN_KEY_API_TOKEN?: string; // secret: TURN key secret shown once at
  // creation (server-only; NOT a Cloudflare account API token)
  TURN_ICE_SERVERS_JSON?: string; // secret, legacy fallback only
  // Monthly TURN egress guard (turn.mjs): active only when BOTH are
  // planted; at 995 GB/cycle (default) TURN stops, STUN-only remains.
  CLOUDFLARE_ACCOUNT_ID?: string; // plain var, account id (not secret)
  TURN_ANALYTICS_API_TOKEN?: string; // secret: Cloudflare API token
  // with Account Analytics Read only (reads TURN egressBytes)
  TURN_MONTHLY_EGRESS_LIMIT_GB?: string; // plain var; default '995',
  // '0' disables the guard (no cap, Cloudflare bills past 1,000 GB)
  TURN_BILLING_CYCLE_START_DAY?: string; // plain var 1-28, default '1'
  // Phase 5 trust/admin/ops (S06: no coin economy env).
  CRON_SECRET?: string; // secret
  FRAUD_LINKAGE_HASH_KEY?: string; // secret; absent = ephemeral per-isolate HMAC key (hashes never stored/returned)
  AI_USAGE_PRICES_JSON?: string;
  MONITORING_ALERT_EMAIL?: string;
  SENTRY_DSN?: string;
  SENTRY_TRACES_SAMPLE_RATE?: string;
  // Phase 6 notifications/push.
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string; // secret
  VAPID_CLAIM_EMAIL?: string;
  EXPO_ACCESS_TOKEN?: string; // secret
  // Phase 7 SEO/snapshots/app-links (SITE_URL/BACKEND_PUBLIC_URL/
  // SEO_FRONTEND_SHELL_URL renamed to PUBLIC_SITE_URL).
  PUBLIC_SITE_URL?: string;
  GOOGLE_INDEXING_SERVICE_ACCOUNT_JSON?: string; // secret
  BING_WEBMASTER_API_KEY?: string; // secret
  YANDEX_WEBMASTER_TOKEN?: string; // secret
  YANDEX_WEBMASTER_USER_ID?: string;
  YANDEX_WEBMASTER_HOST_ID?: string;
  ANDROID_APP_LINK_PACKAGE?: string;
  ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS?: string;
  IOS_BUNDLE_ID?: string;
  IOS_UNIVERSAL_LINK_APP_IDS?: string;
  CONTACT_EMAIL?: string;
  SUPPORT_EMAIL?: string;
  GOOGLE_PLAY_URL?: string;
  APPLE_APP_STORE_URL?: string;
  APPLE_APP_STORE_ID?: string; // numeric App Store id (smart banner / al:ios)
  APP_GALLERY_URL?: string;
  SEO_LANDING_MIN?: string;
  SEO_LANDING_MIN_SELLERS?: string;
  INDEXNOW_KEY?: string; // public IndexNow key (served at /api/seo/indexnow/key)
  // Scale guard (2026-12-22): per-IP per-minute per-isolate buckets;
  // unset = scale-guard defaults, '0' disables that class.
  RATE_LIMIT_READ_PER_MIN?: string;
  RATE_LIMIT_WRITE_PER_MIN?: string;
  RATE_LIMIT_AUTH_PER_MIN?: string;
  // Agent search + MCP per-IP per-minute cap; published in OpenAPI
  // x-rate-limit and enforced by rate-limit.ts agentRateLimit().
  RATE_LIMIT_AGENT?: string;
  // Staging-only test sign-in (2026-01-01, slice D1-c): staging
  // providers are all unconfigured by design, so no authenticated
  // journey could be proven there. This is the ONLY alternative and
  // it is impossible in production: the handler requires
  // ENVIRONMENT === 'staging' exactly, the explicit enable flag,
  // and owner-planted staging-only values (never in git/chat).
  // Absent/anything-else = disabled (404, indistinguishable from an
  // unbuilt route). Runbook: docs/STAGING-TEST-LOGIN-AR.md.
  STAGING_TEST_LOGIN_ENABLED?: string; // 'true' only, staging only
  STAGING_TEST_LOGIN_EMAIL?: string; // the one test account email
  STAGING_TEST_LOGIN_SECRET?: string; // secret, >= 32 chars, staging only
  STAGING_TEST_LOGIN_COUNTRY?: string; // supported country of the test account
}
