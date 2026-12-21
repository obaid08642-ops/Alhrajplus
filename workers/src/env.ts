// Environment bindings for the Alhrajplus Worker.
//
// No external dependencies: the Cloudflare binding shapes are declared as
// minimal structural interfaces covering only what this codebase calls, so
// `tsc --strict` works without @cloudflare/workers-types. Widen these as
// phases land; never import a types package just for this file.
//
// Secrets are OPTIONAL strings: an unconfigured provider must report
// configured=false (see providerFlags in logic.mjs), not crash the Worker.
// Real secret values are set by the owner via `wrangler secret put` / the
// secure vault only — never in wrangler.toml, never in chat, never in git.

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean; meta: { changes: number } }>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch<T = Record<string, unknown>>(
    statements: D1PreparedStatementLike[],
  ): Promise<Array<{ results: T[] }>>;
}

export interface R2ObjectLike {
  key: string;
  size: number;
  httpEtag: string;
}

export interface R2BucketLike {
  head(key: string): Promise<R2ObjectLike | null>;
  delete(key: string): Promise<void>;
  // Signed direct-to-R2 uploads (Phase 3) use presigned URLs minted with
  // R2 S3 credentials held as secrets; the binding itself is for
  // server-side head/delete/orphan cleanup only.
}

export interface DurableObjectStubLike {
  fetch(request: Request): Promise<Response>;
}

export interface DurableObjectNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStubLike;
}

export interface Env {
  // Bindings (wrangler.toml; ids are OWNER_STEP placeholders until the
  // Cloudflare account, D1 database and R2 bucket exist).
  DB: D1DatabaseLike;
  MEDIA: R2BucketLike;
  CHAT_DO: DurableObjectNamespaceLike;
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
