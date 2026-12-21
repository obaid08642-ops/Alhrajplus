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
}
export declare function providerFlags(env?: ProviderFlagsEnv): {
  google: boolean;
  apple: boolean;
  x: boolean;
  snapchat: boolean;
  email_otp: boolean;
  telegram_otp: boolean;
  password_optional: boolean;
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
export declare function healthBody(now?: Date): {
  status: 'ok';
  service: 'alhrajplus-workers';
  time: string;
};
export declare function parseCountryCode(raw: unknown): string | null;
export declare function clampLimit(raw: unknown, fallback?: number, max?: number): number;
