# Env / secrets disposition — Phase 0 gate fix (2026-12-21)

Every env var read by production backend code (`backend/*.py`, tests excluded),
extracted programmatically: `os.environ.get` / `os.getenv` / `os.environ[...]`
/ `_env*` helpers (168 names) plus indirect reads through `env.get(...)` /
`_env(env, ...)` / module constants (23 names) = **191 named vars**, plus two
dynamic families at the end. Each is classified **keep** (same name on
Workers), **rename** (Workers name differs — value carries over), or **drop**
(no Workers equivalent; replaced by bindings/DO/KV/Cron/code config), with the
migration phase that first needs it and secret-vs-var. No values anywhere.

Summary: **keep 68, rename 6, drop 117** (of 191). Kept/renamed names are
declared as optional fields in `src/env.ts` (secrets via `wrangler secret put`
by the owner; vars via wrangler.toml `[vars]` when wired).

Critical renames: `JWT_SECRET` → `SESSION_SIGNING_KEY` (value must carry over
or every live session invalidates), `SENDER_EMAIL` → `EMAIL_OTP_FROM`,
`APP_ENV` → `ENVIRONMENT`, `SITE_URL`/`BACKEND_PUBLIC_URL`/
`SEO_FRONTEND_SHELL_URL` → `PUBLIC_SITE_URL`.

Open owner decision: Twilio trio is classified **drop (proposed)** because
phone verification is superseded by email/Telegram OTP; if phone verify must
survive, flip the three rows to keep/phase 1 and declare them in env.ts.

Workers-new names (not read by legacy backend, already in env.ts):
`DEFAULT_COUNTRY`, `EMAIL_OTP_FROM` (rename target), `EMAIL_API_KEY`,
`TELEGRAM_BOT_TOKEN`, `SESSION_SIGNING_KEY` (rename target),
`X_REDIRECT_URI`, `SNAPCHAT_REDIRECT_URI`.

| Env var | Disposition | Phase | Secret/var | Note |
|---|---|---|---|---|

| `ADMIN_EMAIL` | keep | 1 | var | canonical admin seed/identity |
| `ADMIN_MFA_REQUIRED` | keep | 1 | var | S07 enforced: `true`/`1`/`on`/`yes` = admin staff privilege only via MFA-verified session (migration 0051 stamp); owner activates after enrolling MFA + planting `MFA_ENCRYPTION_KEY`, else admins downgrade to user on staff routes |
| `ADMIN_PASSWORD` | keep | 1 | secret | seed only; rotate after first seed, never a login backdoor |
| `AI_PROVIDER_ORDER` | keep | 2 | var |  |
| `AI_USAGE_PRICES_JSON` | keep | 5 | var |  |
| `ANDROID_APP_LINK_PACKAGE` | keep | 7 | var | assetlinks.json (app parity P8 dependency) |
| `ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS` | keep | 7 | var | assetlinks.json |
| `APPLE_BUNDLE_ID` | keep | 1 | var | native Sign in with Apple audience |
| `APPLE_CLIENT_ID` | keep | 1 | var |  |
| `APPLE_KEY_ID` | keep | 1 | var |  |
| `APPLE_PRIVATE_KEY` | keep | 1 | secret |  |
| `APPLE_REDIRECT_URI` | keep | 1 | var |  |
| `APPLE_TEAM_ID` | keep | 1 | var |  |
| `APP_ENV` | rename | 0 | var | duplicate of ENVIRONMENT → ENVIRONMENT |
| `AUTOFILL_USER_MAX_PER_HOUR` | keep | 2 | var |  |
| `BACKEND_PUBLIC_URL` | rename | 7 | var | duplicate → PUBLIC_SITE_URL |
| `BACKGROUND_WORKER_MODE` | drop | 0 | — | background loops → CF Cron Triggers/Queues |
| `BING_WEBMASTER_API_KEY` | keep | 7 | secret |  |
| `CACHE_FILL_LEASE_S` | drop | 0 | — | in-process cache stampede lease obsolete |
| `CACHE_FILL_WAIT_S` | drop | 0 | — | in-process cache stampede wait obsolete |
| `CF_API_TOKEN` | drop | 7 | — | edge purge unnecessary: Workers cache API / same-zone; also duplicate of CLOUDFLARE_API_TOKEN |
| `CF_PURGE_COALESCE_S` | drop | 7 | — | purge coalescing obsolete on Workers |
| `CF_PURGE_PREFIXES` | drop | 7 | — | purge config obsolete on Workers |
| `CF_PURGE_TAGS` | drop | 7 | — | purge config obsolete on Workers |
| `CF_ZONE_ID` | drop | 7 | — | duplicate of CLOUDFLARE_ZONE_ID; not needed on Workers |
| `CLOUDFLARE_API_TOKEN` | drop | 7 | — | duplicate of CF_API_TOKEN; purge not needed on Workers |
| `CLOUDFLARE_ZONE_ID` | drop | 7 | — | not needed on Workers |
| `CLOUDINARY_API_KEY` | keep | 3 | secret | legacy media transitional |
| `CLOUDINARY_API_SECRET` | keep | 3 | secret | legacy media transitional |
| `CLOUDINARY_CLOUD_NAME` | keep | 3 | var | legacy media, transitional until R2 migration completes |
| `CLOUDINARY_QUOTA_BYTES` | drop | 3 | — | quota tuning → dashboard/config constant |
| `CLOUDINARY_USED_BYTES` | drop | 3 | — | manual usage counter → provider API/dashboard |
| `CONTACT_EMAIL` | keep | 7 | var |  |
| `CORS_ORIGINS` | keep | 1 | var |  |
| `CORS_ORIGIN_REGEX` | keep | 1 | var |  |
| `COUNTER_BATCH_MAX_DISTINCT` | drop | 0 | — | counter batcher → outbox/DO config |
| `COUNTER_BATCH_MAX_EVENTS` | drop | 0 | — | counter batcher → outbox/DO config |
| `COUNTER_BATCH_MS` | drop | 0 | — | counter batcher → outbox/DO config |
| `CRON_SECRET` | keep | 5 | secret | manual cron-trigger endpoints; CF Cron Triggers replace scheduled invocation |
| `DB_NAME` | drop | 0 | — | Mongo database name; D1 binding replaces |
| `EMERGENT_LLM_KEY` | keep | 2 | secret | legacy LLM gateway key; keep until provider replaced |
| `ENVIRONMENT` | keep | 0 | var | canonical env name on Workers |
| `EXPO_ACCESS_TOKEN` | keep | 6 | secret | Expo push |
| `GEMINI_API_KEY` | keep | 2 | secret | AI listing aids (P2) / provider admin (P5) |
| `GOOGLE_CLIENT_ID` | keep | 1 | var |  |
| `GOOGLE_CLIENT_SECRET` | keep | 1 | secret |  |
| `GOOGLE_INDEXING_SERVICE_ACCOUNT_JSON` | keep | 7 | secret |  |
| `GOOGLE_PLAY_URL` | keep | 7 | var |  |
| `GOOGLE_REDIRECT_URI` | keep | 1 | var |  |
| `INDEXNOW_BATCH_S` | drop | 7 | — | batch tuning → outbox/cron config constant |
| `IOS_BUNDLE_ID` | keep | 7 | var | apple-app-site-association |
| `IOS_UNIVERSAL_LINK_APP_IDS` | keep | 7 | var | apple-app-site-association |
| `JOB_QUEUE_BULK_SHED_RATIO` | drop | 0 | — | job queue → CF Queues/Cron config |
| `JOB_QUEUE_FAIRNESS_PRESSURE_RATIO` | drop | 0 | — | job queue → CF Queues/Cron config |
| `JOB_QUEUE_INLINE_WORKER` | drop | 0 | — | job queue → CF Queues/Cron config |
| `JOB_QUEUE_MAXLEN` | drop | 0 | — | job queue → CF Queues/Cron config |
| `JOB_QUEUE_MAX_ATTEMPTS` | drop | 0 | — | job queue → CF Queues/Cron config |
| `JOB_QUEUE_MEMORY_CAP` | drop | 0 | — | job queue → CF Queues/Cron config |
| `JOB_QUEUE_MODE` | drop | 0 | — | job queue → CF Queues/Cron config |
| `JOB_QUEUE_NORMAL_SHED_RATIO` | drop | 0 | — | job queue → CF Queues/Cron config |
| `JOB_QUEUE_PRESSURE_LOG_S` | drop | 0 | — | job queue → CF Queues/Cron config |
| `JOB_QUEUE_TENANT_SHARE_CAP` | drop | 0 | — | job queue → CF Queues/Cron config |
| `JOB_WORKER_CONCURRENCY` | drop | 0 | — | job queue → CF Queues/Cron config |
| `JWT_SECRET` | rename | 1 | secret | → SESSION_SIGNING_KEY (already declared in env.ts); value must carry over or all sessions invalidate |
| `KYC_DOC_ENCRYPTION_KEY` | keep | 1 | secret | KYC document encryption (user submit P1, admin decrypt P5); losing it destroys stored docs |
| `K_SERVICE` | drop | 0 | — | Cloud Run injected |
| `LISTING_ARCHIVE_INTERVAL_S` | drop | 5 | — | archive loop → CF Cron Trigger schedule |
| `LOG_FORMAT` | drop | 0 | — | Workers logs / tail |
| `MAX_INFLIGHT_PER_WORKER` | drop | 0 | — | admission control obsolete on Workers |
| `MAX_INFLIGHT_WRITE_RESERVE` | drop | 0 | — | admission control obsolete on Workers |
| `MEDIA_DUAL_FOLDERS` | keep | 3 | var |  |
| `MEDIA_ORPHAN_GRACE_HOURS` | drop | 3 | — | sweep tuning → cron config constant |
| `MEDIA_ORPHAN_SWEEP` | drop | 3 | — | background sweep → CF Cron Trigger config |
| `MEDIA_ORPHAN_SWEEP_BATCH` | drop | 3 | — | sweep tuning → cron config constant |
| `MEDIA_PRIMARY_PROVIDER` | keep | 3 | var |  |
| `MEDIA_STORAGE_MODE` | keep | 3 | var |  |
| `MFA_ENCRYPTION_KEY` | keep | 1 | secret | encrypts TOTP secrets at rest; losing it locks MFA users |
| `MFA_ISSUER` | keep | 1 | var |  |
| `MIGRATION_MODE` | drop | 0 | — | legacy deploy mode flag |
| `MONGO_COMPRESSORS` | drop | 0 | — | Mongo connection/pool; D1 binding replaces |
| `MONGO_MAX_POOL_SIZE` | drop | 0 | — | Mongo connection/pool; D1 binding replaces |
| `MONGO_MIN_POOL_SIZE` | drop | 0 | — | Mongo connection/pool; D1 binding replaces |
| `MONGO_READ_POOL_SIZE` | drop | 0 | — | Mongo connection/pool; D1 binding replaces |
| `MONGO_READ_PREFERENCE` | drop | 0 | — | Mongo connection/pool; D1 binding replaces |
| `MONGO_READ_URL` | drop | 0 | — | Mongo connection/pool; D1 binding replaces |
| `MONGO_URL` | drop | 0 | — | Mongo connection/pool; D1 binding replaces |
| `MONGO_WAIT_QUEUE_MS` | drop | 0 | — | Mongo connection/pool; D1 binding replaces |
| `MONITORING_ALERT_EMAIL` | keep | 5 | var |  |
| `PORT` | drop | 0 | — | Workers has no listen port |
| `POSSESSION_OCR_REQUIRED` | keep | 2 | var |  |
| `POSSESSION_OCR_TOKEN` | keep | 2 | secret |  |
| `POSSESSION_OCR_URL` | keep | 2 | var |  |
| `PUBLIC_SITE_URL` | keep | 7 | var | canonical public origin |
| `R2_ACCESS_KEY_ID` | keep | 3 | secret | presigned uploads; binding covers server-side R2 |
| `R2_ACCOUNT_ID` | keep | 3 | var |  |
| `R2_BUCKET` | keep | 3 | var |  |
| `R2_ENDPOINT_URL` | keep | 3 | var |  |
| `R2_PUBLIC_BASE_URL` | keep | 3 | var |  |
| `R2_QUOTA_BYTES` | drop | 3 | — | quota tuning → config constant |
| `R2_SECRET_ACCESS_KEY` | keep | 3 | secret |  |
| `R2_USED_BYTES` | drop | 3 | — | manual counter → CF dashboard |
| `RATE_LIMIT_ADJACENT` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_ADMIN` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_ADS` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_ADS_EVENT` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_AGENT` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_AI` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_AI_ANON` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_ANALYTICS` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_AUTH` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_BUY_REQUEST` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_CHAT_READ` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_CHAT_WRITE` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_CONTACT` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_CRON` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_EMPLOYERS` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_FOLLOW` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_GEO` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_INTERNAL` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_JOBS` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_LISTINGS` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_LISTING_EVENT` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_LOCATION_SHARE` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_MASKED_CALL` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_META` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_NOVEL2` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_OG` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_PRICE_STATS` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_PRIVATE_READ` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_PRIVATE_WRITE` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_PUBLIC_READ` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_PUSH_TEST` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_PUSH_WRITE` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_RISK_PREVIEW` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_SEARCH_LOG` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_SEO_DATA` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_SEO_PAGE` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_SUPPORT` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_TRUST_SWEEP` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_USER_DELETE` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_VERIFY` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_VIEWINGS` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_VOICE` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `RATE_LIMIT_WATCHES` | drop | 0 | — | per-route limit → code/config table in its phase, not an env var (44 vars collapse to one config) |
| `REDIS_CHAT_MAX_CONNECTIONS` | drop | 4 | — | chat hub → ChatDO |
| `REDIS_MAX_CONNECTIONS` | drop | 0 | — | Redis pool obsolete |
| `REDIS_URL` | drop | 4 | — | Redis → Durable Objects/KV |
| `RESEND_API_KEY` | keep | 1 | secret | email OTP + notifications (P1/P6) |
| `SCALE_CACHE_MAX_ENTRIES` | drop | 0 | — | scale layer (Redis/cache) obsolete on CF |
| `SCALE_CACHE_TTL` | drop | 0 | — | scale layer (Redis/cache) obsolete on CF |
| `SCALE_RATE_LIMIT` | drop | 0 | — | → per-route rate-limit config (see RATE_LIMIT_*) |
| `SCALE_REDIS_COOLDOWN_S` | drop | 0 | — | scale layer (Redis/cache) obsolete on CF |
| `SCALE_TIER` | drop | 0 | — | scale-layer tiering obsolete on CF |
| `SELLER_EVENTS_COALESCE` | drop | 2 | — | batcher tuning → outbox config |
| `SELLER_EVENTS_RETENTION_DAYS` | drop | 2 | — | retention → cron config constant |
| `SELLER_SIGNALS_TTL` | drop | 2 | — | in-process cache TTL obsolete |
| `SENDER_EMAIL` | rename | 1 | var | → EMAIL_OTP_FROM (already declared in env.ts) |
| `SENTRY_DSN` | keep | 5 | var | DSN is semi-public; stored as var, not secret |
| `SENTRY_TRACES_SAMPLE_RATE` | keep | 5 | var |  |
| `SEO_FRONTEND_SHELL_URL` | rename | 7 | var | → PUBLIC_SITE_URL (Pages shell is same origin) |
| `SEO_LANDING_MIN` | keep | 7 | var |  |
| `SEO_LANDING_MIN_SELLERS` | keep | 7 | var |  |
| `SERVICE_ROLE` | drop | 0 | — | split-service role; single Worker + DOs |
| `SITE_CONTROL_CACHE_S` | drop | 5 | — | in-process cache TTL → KV/D1 read pattern |
| `SITE_URL` | rename | 7 | var | duplicate → PUBLIC_SITE_URL |
| `SLOW_REQUEST_MS` | drop | 0 | — | observability tuning → code constant |
| `SNAPCHAT_CLIENT_ID` | keep | 1 | var |  |
| `SNAPCHAT_CLIENT_SECRET` | keep | 1 | secret |  |
| `SUPPORT_EMAIL` | keep | 7 | var |  |
| `TRUSTED_PROXY_HOPS` | drop | 0 | — | CF-Connecting-IP is authoritative on Workers; no proxy-hop parsing |
| `TURN_ICE_SERVERS_JSON` | keep | 4 | secret | contains TURN credentials for calls |
| `TWILIO_ACCOUNT_SID` | drop | 1 | — | PROPOSED drop: phone verify superseded by email/Telegram OTP — owner keep/drop decision still owed |
| `TWILIO_AUTH_TOKEN` | drop | 1 | — | PROPOSED drop: see TWILIO_ACCOUNT_SID |
| `TWILIO_VERIFY_SERVICE_SID` | drop | 1 | — | PROPOSED drop: see TWILIO_ACCOUNT_SID |
| `VAPID_CLAIM_EMAIL` | keep | 6 | var |  |
| `VAPID_PRIVATE_KEY` | keep | 6 | secret |  |
| `VAPID_PUBLIC_KEY` | keep | 6 | var |  |
| `WEB_CONCURRENCY` | drop | 0 | — | uvicorn workers; Workers scales itself |
| `WELCOME_COINS_BONUS` | keep | 5 | var | economy config; may move to D1 economy_config in P5 |
| `WS_BUS_SHARDS` | drop | 4 | — | WS bus → per-conversation DO |
| `WS_MAX_CONNS_GLOBAL` | drop | 4 | — | connection caps → DO/Worker limits config |
| `WS_MAX_CONNS_PER_USER` | drop | 4 | — | connection caps → DO config constant |
| `WS_PRESENCE_DIRECTED` | drop | 4 | — | presence fan-out → DO |
| `WS_PRESENCE_TTL_S` | drop | 4 | — | presence → DO state/alarm config |
| `WS_SEND_TIMEOUT_S` | drop | 4 | — | send timeout → DO code constant |
| `WS_SEPARATED` | drop | 4 | — | separate WS service obsolete; ChatDO in same Worker |
| `X_CLIENT_ID` | keep | 1 | var |  |
| `X_CLIENT_SECRET` | keep | 1 | secret |  |
| `YANDEX_WEBMASTER_HOST_ID` | keep | 7 | var |  |
| `YANDEX_WEBMASTER_TOKEN` | keep | 7 | secret |  |
| `YANDEX_WEBMASTER_USER_ID` | keep | 7 | var |  |

## Dynamic families (not single names)

| Pattern | Disposition | Phase | Secret/var | Note |
|---|---|---|---|---|
| `FEATURE_FLAG_<NAME>` | rename | 5 | var | → D1 site_config/feature-flag rows (admin-editable); env pinning dropped |
| `<PREFIX>_API_KEY` (AI providers, prefix from `AI_PROVIDER_ORDER`) | keep | 2 | secret | e.g. `GEMINI_API_KEY`; one secret per configured provider |
| `<PREFIX>_AI_KIND` / `_MODEL` / `_BASE_URL` / `_ENABLED` / `_WEIGHT` / `_DAILY_LIMIT` / `_MONTHLY_LIMIT` / `_RPM_LIMIT` / `_RPD_LIMIT` / `_TPM_LIMIT` | keep | 2 | var | provider tuning; may collapse to D1 ai config in phase 5 |

Phase 0 in the Phase column = cross-cutting/platform (needed from first
deploy or dropped as platform plumbing), not a route-owning phase.


## S25 addendum (2026-12-30): Workers-new names classified

Every `src/env.ts` field must appear here or in the table above;
`tools/s25/env-disposition-check.mjs` fails otherwise, and also fails
if a secret-bearing name is planted as a plain wrangler var. Names
only -- values are owner-planted via `wrangler secret put`, never git.

- `BUILD_SHA` — var (deploy-planted commit echo on /health)
- `D1_READ_REPLICA` — var (owner flips after enabling D1 replication)
- `DEFAULT_COUNTRY` — var
- `LISTING_AUTO_APPROVE` — var
- `GOOGLE_NATIVE_CLIENT_IDS` — var (public OAuth client ids)
- `X_REDIRECT_URI` — var
- `SNAPCHAT_REDIRECT_URI` — var
- `EMAIL_OTP_FROM` — var (rename target of SENDER_EMAIL)
- `EMAIL_API_KEY` — secret
- `TELEGRAM_BOT_TOKEN` — secret
- `TELEGRAM_BOT_USERNAME` — var (public)
- `TELEGRAM_WEBHOOK_SECRET` — secret
- `PHONE_OTP_WEBHOOK_URL` — var (owner SMS provider endpoint)
- `PHONE_OTP_WEBHOOK_KEY` — secret
- `SESSION_SIGNING_KEY` — secret (rename target of JWT_SECRET)
- `DEMAND_SIGNAL_SALT` — secret (falls back to SESSION_SIGNING_KEY)
- `KYC_ENABLED` — var (stays off until legal/provider decision, S09)
- `PASSWORD_AUTH_MODE` — var
- `PASSWORD_VERIFIER_URL` — var
- `PASSWORD_VERIFIER_KEY` — secret
- `MAP_STYLE_URL` — var (OpenFreeMap style; see licenses doc)
- `MAP_TILE_PROVIDER` — var
- `TURN_KEY_ID` — secret
- `TURN_KEY_API_TOKEN` — secret
- `CLOUDFLARE_ACCOUNT_ID` — var (public account identifier)
- `TURN_ANALYTICS_API_TOKEN` — secret (Account Analytics Read only)
- `TURN_MONTHLY_EGRESS_LIMIT_GB` — var
- `TURN_BILLING_CYCLE_START_DAY` — var
- `APPLE_APP_STORE_URL` — var
- `APPLE_APP_STORE_ID` — var
- `APP_GALLERY_URL` — var
- `INDEXNOW_KEY` — secret (owner-generated)
- `RATE_LIMIT_READ_PER_MIN` — var
- `RATE_LIMIT_WRITE_PER_MIN` — var
- `RATE_LIMIT_AUTH_PER_MIN` — var
- `CORS_ORIGINS` — var
- `R2_BUCKET` — var
- `R2_PUBLIC_BASE_URL` — var
- `MEDIA_PRIMARY_PROVIDER` — var
- `MEDIA_STORAGE_MODE` — var
- `IOS_UNIVERSAL_LINK_APP_IDS` — var (public app identifiers)
- `SA_REAL_ESTATE_REGA_COMPLIANT` — var (owner plants 'true' only after REGA compliance; absent/other = fail-closed gate, regulated-gate.mjs)
- `REGULATED_CATEGORY_SLUGS` — var (comma list of extra regulated category slugs gated until compliance)
- `FRAUD_LINKAGE_HASH_KEY` — secret (fraud account-linking HMAC; absent = ephemeral per-isolate key, hashes never stored/returned)
