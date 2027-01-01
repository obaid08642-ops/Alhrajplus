// Type declarations for the Phase 1 auth core (src/auth.mjs), so the
// TypeScript Worker and the plain-node tests share one implementation.
export declare const OTP_CODE_LENGTH: 6;
export declare const OTP_TTL_MS: number;
export declare const OTP_MAX_ATTEMPTS: 5;
export declare const OTP_RESEND_COOLDOWN_MS: number;
export declare const OTP_MAX_PER_IDENTIFIER_PER_HOUR: number;
export declare const OTP_MAX_PER_IP_PER_HOUR: number;
export declare const SESSION_ACCESS_TTL_SECONDS: number;
export declare const SESSION_REFRESH_TTL_SECONDS: number;
export declare const OTP_CHANNELS: readonly ['email', 'telegram'];
export declare const SUPPORTED_COUNTRIES: readonly string[];

export type OtpChannel = 'email' | 'telegram';
// Challenge-hash channel material also covers phone verification
// ('phone_sms', auth-security audit 2027-01-01), which is not a login
// channel and must never enter OTP_CHANNELS / parseChannel.
export type OtpChallengeChannel = OtpChannel | 'phone_sms';

export declare function normalizeEmail(raw: unknown): string | null;
export declare function normalizePhoneE164(
  raw: unknown,
  defaultCallingCode?: string,
): string | null;
export declare function normalizeTelegramChatId(raw: unknown): string | null;
export declare function normalizeIdentifier(channel: string, raw: unknown): string | null;
export declare function maskDestination(channel: string, destination: string): string;
export declare function parseSupportedCountry(raw: unknown): string | null;

export declare function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean;
export declare function generateOtpCode(): string;
export declare function foldOtpDigits(raw: unknown): unknown;
export declare function isOtpCodeShape(raw: unknown): boolean;
export declare function sha256Hex(text: string): Promise<string>;

export interface OtpChallengeCreated {
  id: string;
  channel: OtpChallengeChannel;
  destination: string;
  purpose: string;
  code: string;
  codeHash: string;
  attempts: number;
  maxAttempts: number;
  createdAtMs: number;
  expiresAtMs: number;
}
export declare function createOtpChallenge(input: {
  channel: OtpChallengeChannel;
  destination: string;
  nowMs: number;
  purpose?: string;
}): Promise<OtpChallengeCreated>;

export interface OtpChallengeRow {
  channel: string;
  destination: string;
  codeHash: string;
  attempts: number;
  maxAttempts: number;
  expiresAtMs: number;
  consumedAtMs: number | null;
}
export type OtpVerifyReason =
  | 'ok'
  | 'not_found'
  | 'consumed'
  | 'locked'
  | 'expired'
  | 'mismatch';
export declare function verifyOtpChallenge(
  challenge: OtpChallengeRow | null,
  submittedCode: unknown,
  nowMs: number,
): Promise<{
  ok: boolean;
  reason: OtpVerifyReason;
  attempts: number;
  maxAttempts: number;
  attemptsRemaining: number;
}>;

export declare function otpRequestDecision(input: {
  nowMs: number;
  lastCreatedAtMs?: number | null;
  countLastHourForIdentifier?: number;
  countLastHourForIp?: number;
}): { allowed: boolean; reason: string; retryAfterSeconds: number };

export interface SessionClaims {
  sub: string;
  country: string;
  role: string;
  type: string;
  iat: number;
  exp: number;
  jti: string;
  sid?: string;
  [key: string]: unknown;
}
export declare function signSessionJwt(
  claims: {
    sub: string;
    country: string;
    role?: string;
    sid?: string | null;
    type?: string;
    scope?: string | null;
  },
  signingKey: string,
  options: { nowMs: number; ttlSeconds?: number },
): Promise<string>;
export declare function verifySessionJwt(
  token: unknown,
  signingKey: string | undefined,
  options: { nowMs: number; expectedType?: string },
): Promise<{ ok: boolean; reason: string; claims: SessionClaims | null }>;
export declare function bearerToken(authorizationHeader: string | null): string | null;

export type GuestGateClassification =
  | { access: 'guest'; action: null }
  | { access: 'auth'; action: string };
export declare function classifyGuestGate(
  method: string,
  pathname: string,
): GuestGateClassification;
export const PASSWORD_MIN_LENGTH: number;
export const PASSWORD_MAX_LENGTH: number;
export const PASSWORD_PBKDF2_ITERATIONS: number;
export function validatePassword(pw: unknown): string | null;
export const PASSWORD_POLICY: {
  min_length: number; max_length: number;
  requires_letter: boolean; requires_digit: boolean;
};
export function hashPassword(password: string, iterations?: number): Promise<string>;
export function verifyPassword(password: unknown, stored: unknown): Promise<boolean>;
export const DUMMY_PASSWORD_HASH: string;
export declare function passwordAuthMode(
  env: Record<string, string | undefined> | null | undefined,
): 'otp_only' | 'local_pbkdf2' | 'external';
