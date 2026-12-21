// Type declarations for the pure-JS logic module (src/logic.mjs), so the
// TypeScript Worker and the plain-node tests share one implementation.
export declare function normalizeArabic(text: unknown): string;
export declare function tokenize(text: unknown): string[];
export declare function ftsQuery(
  query: unknown,
  expandToken?: (token: string) => string[],
): string | null;
export declare function classifyRoute(
  method: string,
  pathname: string,
): { access: 'guest' | 'auth'; action: string | null };
export declare function providerFlags(env?: Record<string, unknown>): {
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
): Record<string, unknown>;
export declare function authRequiredBody(
  action: string | null,
  returnTo: string | null,
): Record<string, unknown>;
export declare function healthBody(now?: Date): {
  status: string;
  service: string;
  time: string;
};
export declare function parseCountryCode(raw: unknown): string | null;
export declare function clampLimit(raw: unknown, fallback?: number, max?: number): number;
