// Type declarations for the pure-JS logic module (src/logic.mjs), so the
// TypeScript Worker and the plain-node tests share one implementation.
export declare function normalizeArabic(text: unknown): string;
export declare function tokenize(text: unknown): string[];
export declare function ftsQuery(
  query: unknown,
  expandToken?: (token: string) => string[],
): string | null;
export type RouteClassification =
  | { access: 'guest'; action: null }
  | { access: 'auth'; action: string };
export declare function classifyRoute(
  method: string,
  pathname: string,
): RouteClassification;
// The exact env keys providerFlags reads. Declaring them (instead of
// Record<string, unknown>) lets callers pass the typed Env directly with
// no cast, and catches renamed/misspelled keys at compile time.
export interface ProviderFlagsEnv {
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
  TELEGRAM_BOT_USERNAME?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  PASSWORD_AUTH_MODE?: string;
  PASSWORD_VERIFIER_URL?: string;
  PASSWORD_VERIFIER_KEY?: string;
  MFA_ENCRYPTION_KEY?: string;
}
export declare function normalizeTelegramBotUsername(
  value: unknown,
): string | null;
export declare function normalizeTrustedTelegramBotUsername(
  value: unknown,
): string | null;
export declare function telegramOtpReady(
  env?: ProviderFlagsEnv,
  usernameOverride?: unknown,
): boolean;
export declare function providerFlags(env?: ProviderFlagsEnv): {
  google: boolean;
  apple: boolean;
  x: boolean;
  snapchat: boolean;
  email_otp: boolean;
  telegram_otp: boolean;
  telegram_bot_username: string | null;
  password_optional: boolean;
  password: boolean;
  password_auth: boolean;
  password_login: boolean;
  password_register: boolean;
  password_reset: boolean;
  email_verification: boolean;
  mfa_user: boolean;
  sms_otp: boolean;
  whatsapp_otp: boolean;
};
export declare function errorBody(
  detail: string,
  code?: string,
  extra?: Record<string, unknown>,
): { detail: string; code?: string } & Record<string, unknown>;
export declare function authRequiredBody(
  action: string | null,
  returnTo: string | null,
): {
  detail: 'auth_required';
  code: 'auth_required';
  action: string | null;
  return_to: string | null;
};
export declare function sanitizeBuildSha(raw: unknown): string;
export declare function healthBody(now?: Date, buildSha?: unknown): {
  status: 'ok';
  service: 'shaary-workers';
  time: string;
  build: string;
};
export declare function parseCountryCode(raw: unknown): string | null;
export declare function clampLimit(raw: unknown, fallback?: number, max?: number): number;
export declare const SUPPORTED_COUNTRIES: readonly string[];
export declare function isSupportedCountry(raw: unknown): boolean;
export type CountryResolution =
  | { country: string; source: 'explicit' | 'stored' | 'detected' | 'default' }
  | { country: null; source: 'rejected' | 'none' };
export declare function resolveCountry(input?: {
  explicit?: unknown;
  stored?: unknown;
  detected?: unknown;
  fallback?: unknown;
}): CountryResolution;
export declare function scopedKey(country: unknown, kind: string, ...parts: unknown[]): string;
export declare function browseCacheKey(
  country: unknown,
  category?: unknown,
  city?: unknown,
  page?: unknown,
): string;
export declare function snapshotKey(country: unknown, name: unknown): string;
export declare function searchCacheKey(country: unknown, queryHash: unknown): string;
export declare function mediaKey(
  country: unknown,
  scope: unknown,
  ownerId: unknown,
  fileName: unknown,
): string;
export declare function doName(country: unknown, kind: 'chat' | 'auction', id: unknown): string;
export declare function dbBindingName(country: unknown): string;
export declare function dbForCountry(env: object, country: unknown): D1Database | undefined;
export declare function filterCountryRows<T extends { country_code?: unknown }>(
  rows: T[] | unknown,
  country: unknown,
): T[];
