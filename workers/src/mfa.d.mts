// Type declarations for the Phase 1 MFA core (src/mfa.mjs), so the
// TypeScript Worker and the plain-node tests share one implementation.
export declare const TOTP_PERIOD_SECONDS: 30;
export declare const TOTP_DIGITS: 6;
export declare const TOTP_SECRET_BYTES: 20;
export declare const TOTP_WINDOW_STEPS: 1;
export declare const MFA_MAX_FAILED_ATTEMPTS: 5;
export declare const MFA_LOCKOUT_MS: number;
export declare const MFA_PENDING_TTL_MS: number;
export declare const MFA_CHALLENGE_TTL_SECONDS: number;
export declare const RECOVERY_CODE_COUNT: 10;
export declare const MFA_ISSUER_DEFAULT: string;

export type TotpAlgorithm = 'SHA1' | 'SHA256' | 'SHA-1' | 'SHA-256';

export declare function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean;
export declare function base32Encode(bytes: Uint8Array): string;
export declare function base32Decode(raw: unknown): Uint8Array | null;
export declare function generateTotpSecret(): string;
export declare function hotp(
  secret: string | Uint8Array,
  counter: number | bigint,
  options?: { digits?: number; algorithm?: TotpAlgorithm },
): Promise<string | null>;
export declare function totpCounter(nowMs: number, periodSeconds?: number): number | null;
export declare function totp(
  secret: string | Uint8Array,
  nowMs: number,
  options?: { digits?: number; algorithm?: TotpAlgorithm; periodSeconds?: number },
): Promise<string | null>;
export declare function normalizeTotpCode(raw: unknown, digits?: number): string | null;

export interface VerifyTotpResult {
  ok: boolean;
  reason: 'ok' | 'malformed' | 'bad_secret' | 'mismatch' | 'replay';
  counter: number | null;
}
export declare function verifyTotp(input: {
  secret: string | Uint8Array;
  code: unknown;
  nowMs: number;
  lastCounter?: number | null;
  windowSteps?: number;
  digits?: number;
  algorithm?: TotpAlgorithm;
  periodSeconds?: number;
}): Promise<VerifyTotpResult>;

export declare function buildOtpauthUri(input: {
  secretBase32: string;
  account: string;
  issuer?: string;
  algorithm?: TotpAlgorithm;
  digits?: number;
  periodSeconds?: number;
}): string | null;

export declare class MfaConfigError extends Error {
  code: 'mfa_encryption_unavailable';
  status: 503;
}
export declare function parseMfaEncryptionKey(raw: unknown): Uint8Array | null;
export declare function isMfaEncryptionConfigured(raw: unknown): boolean;
export declare function encryptTotpSecret(
  secretBase32: string,
  rawKey: string | undefined,
  options?: { userId?: string },
): Promise<string | null>;
export declare function decryptTotpSecret(
  stored: unknown,
  rawKey: string | undefined,
  options?: { userId?: string },
): Promise<string | null>;

export interface RecoveryCodeRecord {
  id: string;
  user_id: string;
  code_hash: string;
  used_at: number | null;
  created_at: number | null;
}
export declare function normalizeRecoveryCode(raw: unknown): string | null;
export declare function generateRecoveryCodes(
  userId: string,
  options?: { count?: number; nowMs?: number },
): Promise<{ codes: string[]; records: RecoveryCodeRecord[] }>;
export declare function verifyRecoveryCode(input: {
  records: RecoveryCodeRecord[];
  userId: string;
  code: unknown;
  nowMs: number;
}): Promise<{
  ok: boolean;
  reason: string;
  records: RecoveryCodeRecord[];
  recordId: string | null;
}>;
export declare function regenerateRecoveryCodes(input: {
  userId: string;
  nowMs: number;
  previousRecords?: RecoveryCodeRecord[];
}): Promise<{ codes: string[]; records: RecoveryCodeRecord[]; invalidatedCount: number }>;

export interface UserMfaRecord {
  user_id: string;
  secret_encrypted: string;
  enabled_at: number | null;
  last_counter: number | null;
  failed_attempts: number;
  locked_until: number | null;
  created_at: number;
  updated_at: number;
}

export interface MfaVerdict {
  ok: boolean;
  status: number;
  reason: string;
  record: UserMfaRecord | null;
  failedAttempts?: number;
  attemptsRemaining?: number;
  lockedUntil?: number | null;
  counter?: number;
  method?: 'totp' | 'recovery' | null;
  recoveryRecords?: RecoveryCodeRecord[];
  recoveryRecordId?: string | null;
  action?: 'delete' | null;
}

export declare function beginMfaEnrollment(input: {
  userId: string;
  accountLabel: string;
  encryptionKey: string | undefined;
  nowMs: number;
  issuer?: string;
  existingRecord?: UserMfaRecord | null;
}): Promise<{
  ok: boolean;
  status: number;
  reason: string;
  secretBase32?: string;
  otpauthUri?: string | null;
  record?: UserMfaRecord;
}>;

export declare function confirmMfaEnrollment(input: {
  record: UserMfaRecord | null;
  code: unknown;
  encryptionKey: string | undefined;
  nowMs: number;
}): Promise<MfaVerdict & { recoveryCodes?: string[]; recoveryRecords?: RecoveryCodeRecord[] }>;

export declare function verifyMfaCode(input: {
  record: UserMfaRecord | null;
  code: unknown;
  encryptionKey: string | undefined;
  nowMs: number;
}): Promise<MfaVerdict>;

export declare function verifyLoginMfa(input: {
  record: UserMfaRecord | null;
  recoveryRecords?: RecoveryCodeRecord[];
  code: unknown;
  encryptionKey: string | undefined;
  nowMs: number;
}): Promise<MfaVerdict>;

export declare function disableMfa(input: {
  record: UserMfaRecord | null;
  recoveryRecords?: RecoveryCodeRecord[];
  code: unknown;
  encryptionKey: string | undefined;
  nowMs: number;
}): Promise<MfaVerdict>;

export interface MfaChallengeClaims {
  typ: 'mfa_challenge';
  sub: string;
  intent: string;
  sid: string | null;
  jti: string;
  iat: number;
  exp: number;
}
export declare function createMfaChallengeToken(input: {
  userId: string;
  intent: string;
  sessionId?: string | null;
  signingKey: string | undefined;
  nowMs: number;
  ttlSeconds?: number;
}): Promise<{
  ok: boolean;
  status: number;
  reason: string;
  token?: string;
  claims?: MfaChallengeClaims;
  expiresAtMs?: number;
}>;
export declare function verifyMfaChallengeToken(
  token: unknown,
  signingKey: string | undefined,
  options: {
    nowMs: number;
    expectedUserId?: string;
    expectedIntent?: string;
    expectedSessionId?: string | null;
  },
): Promise<{ ok: boolean; status: number; reason: string; claims: MfaChallengeClaims | null }>;
