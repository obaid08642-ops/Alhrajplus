export declare const ACCESS_COOKIE: string;
export declare const REFRESH_COOKIE: string;
export declare const ACCESS_COOKIE_MAX_AGE: number;
export declare const REFRESH_COOKIE_MAX_AGE: number;
export declare function isWebClient(headers: Headers): boolean;
export declare function cookieValue(cookieHeader: string | null, name: string): string | null;
export declare function cookieDuplicated(cookieHeader: string | null, name: string): boolean;
export declare function legacyHostOnlyClearCookies(
  requestUrl: string, origin: string | null,
): string[];
export declare function sameSiteHosts(a: string | null, b: string | null): boolean;
export declare function sessionCookies(
  accessToken: unknown, refreshToken: unknown,
  requestUrl: string, origin: string | null,
): string[];
export declare function jwtExpired(token: unknown, nowMs?: number): boolean;
export declare function clearSessionCookies(
  requestUrl: string, origin: string | null,
): string[];
export declare function cookieAuthAllowed(args: {
  method: string; headers: Headers; requestUrl: string; originAllowed: boolean;
}): boolean;
