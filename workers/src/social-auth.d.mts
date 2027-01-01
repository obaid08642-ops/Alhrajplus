// Type declarations for the Phase 1 social OAuth slice (src/social-auth.mjs),
// so the TypeScript Worker and the plain-node tests share one implementation.
export declare const SOCIAL_PROVIDERS: readonly ['google', 'apple', 'snapchat', 'x'];
export declare const STATE_TTL_MS: number;
export declare const JWKS_CACHE_TTL_MS: number;
export declare const SNAPCHAT_APP_DISPLAY_NAME: 'Shaary';
export declare const SNAPCHAT_APP_DOMAIN: 'shaary.net';
export declare const SNAPCHAT_CANONICAL_REDIRECT_URI: 'https://api.shaary.net/api/auth/snapchat/callback';
export declare function isCanonicalSnapchatRedirectUri(raw: unknown): boolean;

export type SocialProvider = 'google' | 'apple' | 'snapchat' | 'x';

export interface ProviderMeta {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri?: string;
  issuers?: readonly string[];
  userinfoEndpoint?: string;
  scope: string;
  pkce: boolean;
  nonce: boolean;
  displayName?: string;
  domain?: string;
  canonicalRedirectUri?: string;
  envVars: readonly string[];
}
export declare const PROVIDER_META: Record<SocialProvider, ProviderMeta>;

export type SocialEnv = Record<string, string | undefined>;

export declare function isSocialProvider(raw: unknown): SocialProvider | null;

export interface ProviderConfig {
  provider: SocialProvider | null;
  configured: boolean;
  missing: string[];
  unknown?: boolean;
  clientId?: string | null;
  clientSecret?: string | null;
  redirectUri?: string | null;
  teamId?: string | null;
  keyId?: string | null;
  privateKey?: string | null;
  meta?: ProviderMeta;
}
export declare function providerConfig(env: SocialEnv, provider: string): ProviderConfig;
export declare function socialProviderFlags(
  env?: SocialEnv,
): Record<SocialProvider, boolean>;

export declare function sanitizeReturnTo(raw: unknown): string | null;
export declare function generateCodeVerifier(): string;
export declare function computeCodeChallenge(codeVerifier: string): Promise<string>;

export interface StatePayload {
  provider: SocialProvider;
  nonce: string | null;
  country: string | null;
  returnTo: string | null;
  codeVerifier: string | null;
  iat: number;
  exp: number;
}
export declare function createStateToken(input: {
  provider: SocialProvider;
  nonce: string;
  codeVerifier?: string | null;
  country?: string | null;
  returnTo?: string | null;
  signingKey: string;
  nowMs: number;
  ttlMs?: number;
}): Promise<
  | { ok: true; state: string; payload: Record<string, unknown> & { exp: number } }
  | { ok: false; code: string }
>;
export declare function verifyStateToken(
  state: unknown,
  options: { signingKey: string; nowMs: number; expectedProvider?: SocialProvider | null },
): Promise<{ ok: boolean; reason: string; payload: StatePayload | null }>;

export type AuthorizationUrlResult =
  | {
      ok: true;
      provider: SocialProvider;
      url: string;
      state: string;
      nonce: string;
      country: string | null;
      expiresAtMs: number;
    }
  | {
      ok: false;
      status: number;
      code: string;
      provider: SocialProvider | null;
      missing?: string[];
    };
export declare function buildAuthorizationUrl(input: {
  env?: SocialEnv;
  provider: string;
  country?: string | null;
  returnTo?: string | null;
  nowMs: number;
  nonce?: string | null;
  codeVerifier?: string | null;
}): Promise<AuthorizationUrlResult>;

export declare function createAppleClientSecret(
  env: SocialEnv,
  options: { nowMs: number; ttlSeconds?: number },
): Promise<
  | { ok: true; clientSecret: string; claims: Record<string, unknown> }
  | { ok: false; status: number; code: string; missing?: string[] }
>;

export interface ProviderTokens {
  accessToken: string;
  idToken: string | null;
  refreshToken: string | null;
  expiresIn: number | null;
  scope: string | null;
}
export type ExchangeResult =
  | { ok: true; provider: SocialProvider; tokens: ProviderTokens }
  | {
      ok: false;
      status: number;
      code: string;
      provider?: SocialProvider;
      missing?: string[];
      providerStatus?: number;
      providerError?: string | null;
    };
export declare function exchangeCode(input: {
  env?: SocialEnv;
  provider: string;
  code: string | null;
  codeVerifier?: string | null;
  nowMs: number;
  fetchImpl?: typeof fetch;
}): Promise<ExchangeResult>;

export interface JwksCache {
  getKey(uri: string, kid: string, nowMs: number): Promise<Record<string, unknown> | null>;
}
export declare function createJwksCache(options?: {
  fetchImpl?: typeof fetch;
  ttlMs?: number;
}): JwksCache;

export declare function verifyIdToken(input: {
  provider: string;
  idToken: string | null;
  clientId: string;
  nonce?: string | null;
  nowMs: number;
  fetchImpl?: typeof fetch;
  jwksCache?: JwksCache | null;
  jwksUri?: string | null;
}): Promise<{ ok: boolean; reason: string; claims: Record<string, unknown> | null }>;

export interface SocialProfile {
  provider: SocialProvider;
  subject: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  avatar: string | null;
}
export declare function normalizeProfile(
  provider: string,
  source?: Record<string, unknown>,
  extra?: { appleUser?: { name?: { firstName?: string; lastName?: string } } | null },
): SocialProfile | null;
export declare function fetchUserProfile(input: {
  env?: SocialEnv;
  provider: string;
  accessToken: string;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; provider: SocialProvider; profile: SocialProfile }
  | { ok: false; status: number; code: string; provider: SocialProvider | null }
>;

export interface AccountUser {
  id: string;
  countryCode?: string;
  country_code?: string;
  status?: string;
}
export type AccountPlan =
  | {
      action: 'login';
      userId: string;
      homeCountry: string | null;
      countryMismatch: boolean;
      profile: SocialProfile;
    }
  | {
      action: 'link_and_login';
      userId: string;
      homeCountry: string | null;
      profile: SocialProfile;
    }
  | {
      action: 'create_user';
      homeCountry: string;
      profile: SocialProfile;
      email: string | null;
      emailVerified: boolean;
    }
  | { action: 'conflict'; code: string; profile: SocialProfile }
  | {
      action: 'needs_country';
      code: string;
      supportedCountries: string[];
      profile: SocialProfile;
    }
  | { action: 'reject'; code: string; supportedCountries?: string[]; profile?: SocialProfile };
export declare function resolveAccountPlan(input: {
  profile: SocialProfile;
  identityUser?: AccountUser | null;
  emailUser?: AccountUser | null;
  requestedCountry?: string | null;
}): AccountPlan;

export interface SocialAuthDeps {
  fetchImpl?: typeof fetch;
  nowMs?: number | (() => number);
  jwksCache?: JwksCache | null;
  findIdentityUser?: (
    provider: SocialProvider,
    subject: string,
  ) => Promise<AccountUser | null> | AccountUser | null;
  findUserByEmail?: (email: string) => Promise<AccountUser | null> | AccountUser | null;
  linkIdentity?: (userId: string, profile: SocialProfile) => Promise<void> | void;
  createUser?: (plan: AccountPlan) => Promise<AccountUser> | AccountUser;
  issueSession?: (
    user: AccountUser | null,
    plan: AccountPlan,
  ) => Promise<unknown> | unknown;
}
export declare function handleSocialAuthStart(
  request: Request,
  env: SocialEnv,
  provider: string,
  deps?: SocialAuthDeps,
): Promise<Response>;
export declare function handleSocialAuthCallback(
  request: Request,
  env: SocialEnv,
  provider: string,
  deps?: SocialAuthDeps,
): Promise<Response>;
export declare function handleSocialAuthRequest(
  request: Request,
  env?: SocialEnv,
  deps?: SocialAuthDeps,
): Promise<Response | null>;
