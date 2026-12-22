// Type declarations for src/scale-guard.mjs (pure-JS guardrails).
export type RateClass = 'read' | 'write' | 'auth';
export declare function rateClass(method: string, pathname: string): RateClass;
export declare const RATE_DEFAULTS: Readonly<Record<RateClass, number>>;
export interface RateLimitEnv {
  RATE_LIMIT_READ_PER_MIN?: string;
  RATE_LIMIT_WRITE_PER_MIN?: string;
  RATE_LIMIT_AUTH_PER_MIN?: string;
}
export declare function rateLimitFor(env: RateLimitEnv | null | undefined, cls: RateClass): number;
export declare class TokenBucketLimiter {
  constructor(maxBuckets?: number);
  take(key: string, limit: number, nowMs: number): { allowed: boolean; retryAfterSeconds: number };
}
export declare function bodyLimitBytes(pathname: string, contentType: string | null): number;
export declare function bodyTooLarge(pathname: string, headers: Headers): boolean;
export declare function cacheableRequest(method: string, headers: Headers): boolean;
export declare function cacheableResponse(status: number, headers: Headers): boolean;
export declare const CORS_ALLOWED_HEADERS: readonly string[];
export declare function corsAllowHeaders(requested: string | null): string;
export declare const DO_QUEUE_MAX_PENDING: number;
export declare const WS_MESSAGE_MAX_BYTES: number;
