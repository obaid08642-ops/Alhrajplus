// Type declarations for the Phase 1 sessions/profile/linking core
// (src/session-account.mjs), so the TypeScript Worker and the plain-node
// tests share one implementation. Handler results are { status, body }
// with the legacy envelope; the route layer only serializes them.
import type { ProviderFlagsEnv } from './logic.d.mts';
import type { SessionClaims } from './auth.d.mts';

export declare const ACCESS_TTL_SECONDS: number;
export declare const REFRESH_TTL_SECONDS: number;
export declare const REFRESH_REUSE_GRACE_MS: number;
export declare const SOCIAL_PROVIDERS: readonly ['google', 'apple', 'snapchat', 'x'];
export declare const PRESENCE_VISIBILITIES: readonly ['everyone', 'contacts', 'nobody'];
export declare const PROFILE_COLUMNS: readonly string[];

export interface UserRow {
  id: string;
  country_code: string;
  display_name: string;
  email: string | null;
  phone_e164: string | null;
  avatar_media_id?: string | null;
  locale: string;
  role: string;
  status: string;
  email_verified_at: number | null;
  phone_verified_at: number | null;
  last_seen_at?: number | null;
  presence_visibility: string;
  profile_json?: string;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
  [key: string]: unknown;
}

export interface SessionRow {
  id: string;
  user_id: string;
  token_hash: string;
  refresh_hash: string | null;
  device_label: string | null;
  platform: string | null;
  ip_hash: string | null;
  created_at: number;
  last_used_at: number | null;
  expires_at: number;
  revoked_at: number | null;
  mfa_verified_at?: number | null;
}

export interface IdentityRow {
  id: string;
  user_id: string;
  provider: string;
  provider_subject: string;
  email: string | null;
  phone_e164: string | null;
  linked_at: number;
  last_used_at: number | null;
}

/** Store contract; see the header of session-account.mjs for atomicity. */
export interface SessionAccountStore {
  getUserById(id: string): Promise<UserRow | null>;
  findUserByEmail(email: string): Promise<UserRow | null>;
  findUserByPhone(phoneE164: string): Promise<UserRow | null>;
  updateUserProfile(
    userId: string,
    patch: Record<string, string>,
    nowMs: number,
  ): Promise<UserRow | null>;
  getSessionById(id: string): Promise<SessionRow | null>;
  getSessionByRefreshHash(hash: string): Promise<SessionRow | null>;
  listSessionsByUser(userId: string): Promise<SessionRow[]>;
  createSession(row: SessionRow): Promise<SessionRow>;
  rotateSession(input: {
    oldSessionId: string;
    nowMs: number;
    newSession: SessionRow;
  }): Promise<boolean>;
  revokeSessionOwned(input: {
    sessionId: string;
    userId: string;
    nowMs: number;
  }): Promise<'revoked' | 'already_revoked' | 'not_found'>;
  revokeAllSessions(userId: string, nowMs: number): Promise<number>;
  listIdentities(userId: string): Promise<IdentityRow[]>;
  getMfaEnabled?(userId: string): Promise<boolean>;
  getIdentityByProviderSubject(
    provider: string,
    subject: string,
  ): Promise<IdentityRow | null>;
  insertIdentity(row: IdentityRow): Promise<void>;
  linkContact(input: {
    userId: string;
    kind: 'email' | 'phone';
    value: string;
    nowMs: number;
    identity: IdentityRow | null;
  }): Promise<void>;
  unlinkIdentity(input: {
    userId: string;
    identityId: string;
    clearEmail: boolean;
    nowMs: number;
  }): Promise<'unlinked' | 'last_method' | 'not_found'>;
  requestAccountDeletion(input: {
    userId: string;
    nowMs: number;
  }): Promise<number>;
}

export interface SessionAccountDeps {
  store: SessionAccountStore;
  signingKey?: string;
  adminMfaRequired?: boolean;
  consumeOtpChallenge?: (input: {
    channel: 'email' | 'phone' | 'telegram';
    destination: string;
    code: string;
    purpose: 'verify_contact';
    nowMs: number;
  }) => Promise<{ ok: boolean; reason?: string }>;
  verifyDeletionReauth?: (input: {
    userId: string;
    body: Record<string, unknown>;
    nowMs: number;
  }) => Promise<boolean>;
  newId?: () => string;
  accessTtlSeconds?: number;
  refreshTtlSeconds?: number;
}

export interface HandlerResult {
  status: number;
  body: Record<string, unknown>;
}

export interface AuthContext {
  user: UserRow;
  session: SessionRow;
  claims: SessionClaims;
}

export type AuthenticateResult =
  | ({ ok: true } & AuthContext)
  | ({ ok: false } & HandlerResult);

export declare function issueSession(
  deps: SessionAccountDeps,
  input: {
    user: UserRow;
    nowMs: number;
    deviceLabel?: string;
    platform?: string;
    ipHash?: string;
    mfaVerifiedAt?: number;
  },
): Promise<{
  session: SessionRow;
  access_token: string;
  refresh_token: string;
  token_type: 'Bearer';
  expires_in: number;
}>;

export declare function authenticate(
  deps: SessionAccountDeps,
  accessToken: unknown,
  nowMs: number,
): Promise<AuthenticateResult>;

export declare function handleRefresh(
  deps: SessionAccountDeps,
  input: unknown,
  nowMs: number,
): Promise<HandlerResult>;
export declare function handleLogout(
  deps: SessionAccountDeps,
  auth: AuthContext,
  nowMs: number,
): Promise<HandlerResult>;
export declare function handleLogoutAll(
  deps: SessionAccountDeps,
  auth: AuthContext,
  nowMs: number,
): Promise<HandlerResult>;
export declare function presentSession(
  row: SessionRow,
  currentSessionId: string,
): Record<string, unknown>;
export declare function handleListSessions(
  deps: SessionAccountDeps,
  auth: AuthContext,
  nowMs: number,
): Promise<HandlerResult>;
export declare function handleRevokeSession(
  deps: SessionAccountDeps,
  auth: AuthContext,
  sessionId: unknown,
  nowMs: number,
): Promise<HandlerResult>;

export interface MeExtras {
  avatar_url?: string | null;
  bio?: string;
  city?: string | null;
  coins_balance?: number;
  coins_level?: number;
  referral_code?: string | null;
  referred_by?: string | null;
  trust_score?: number;
  linked_providers?: string[];
}
export declare function presentMe(
  user: UserRow,
  extras?: MeExtras,
): Record<string, unknown>;
export declare function handleGetMe(
  deps: SessionAccountDeps,
  auth: AuthContext,
): Promise<HandlerResult>;
export declare function handleUpdateProfile(
  deps: SessionAccountDeps,
  auth: AuthContext,
  input: unknown,
  nowMs: number,
): Promise<HandlerResult>;

export declare function handleLinkContact(
  deps: SessionAccountDeps,
  auth: AuthContext,
  input: unknown,
  nowMs: number,
): Promise<HandlerResult>;
/** provider_subject MUST be caller-verified with the provider first. */
export declare function handleLinkSocial(
  deps: SessionAccountDeps,
  auth: AuthContext,
  input: unknown,
  nowMs: number,
): Promise<HandlerResult>;
export declare function handleUnlinkIdentity(
  deps: SessionAccountDeps,
  auth: AuthContext,
  input: unknown,
  nowMs: number,
): Promise<HandlerResult>;
export declare function handleListIdentities(
  deps: SessionAccountDeps,
  auth: AuthContext,
): Promise<HandlerResult>;

export declare function handleRequestAccountDeletion(
  deps: SessionAccountDeps,
  auth: AuthContext,
  input: unknown,
  nowMs: number,
): Promise<HandlerResult>;
export declare function handleProvidersStatus(env?: ProviderFlagsEnv): HandlerResult;

export declare const SQL: Record<string, string>;

/** Minimal structural D1 surface the adapter uses (prepare/bind/batch). */
export interface D1Like {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      first<T = Record<string, unknown>>(): Promise<T | null>;
      all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
      run(): Promise<{ meta: { changes?: number } }>;
    };
  };
  batch?(
    statements: unknown[],
  ): Promise<Array<{ meta: { changes?: number } }>>;
}
export declare function createD1Store(db: D1Like): SessionAccountStore;
