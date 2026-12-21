// Environment bindings for the Alhrajplus Worker.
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

export interface Env {
  // Bindings (wrangler.toml; ids are OWNER_STEP placeholders until the
  // Cloudflare account, D1 database and R2 bucket exist).
  // DB is optional only for the Phase 0 skeleton: guest browse answers an
  // honest stub page while the D1 binding is unwired. Make it required and
  // delete the stub branch when Phase 2 lands.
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
  MEDIA: R2Bucket;
  CHAT_DO: DurableObjectNamespace;
  // AUCTION_DO arrives in Phase 4; declared then, not stubbed now.

  // Plain vars.
  ENVIRONMENT?: string; // 'dev' | 'staging' | 'production'
  DEFAULT_COUNTRY?: string; // ISO alpha-2 fallback for guest browse

  // Secrets / provider config — all optional, see providerFlags().
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REDIRECT_URI?: string;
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
  TELEGRAM_BOT_TOKEN?: string;
  SESSION_SIGNING_KEY?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_ACCOUNT_ID?: string;
}
