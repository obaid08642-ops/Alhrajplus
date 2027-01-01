// Type declarations for src/public-cache.mjs (public-read CDN policy).
export declare const CACHE_TIERS: Readonly<{
  listings: string;
  taxonomy: string;
  meta: string;
}>;
export declare const SUPPORTED_COUNTRIES: readonly string[];
export declare const SUPPORTED_LANGS: readonly string[];
export declare const MAX_CACHE_KEY_PARAMS: number;
export declare const MAX_CACHE_KEY_LENGTH: number;
export declare function isPreciseGeoSearch(
  pathname: string,
  searchParams: { get(name: string): string | null } | null | undefined,
): boolean;
export declare function normalizeCacheKey(
  rawUrl: string, languageHeader?: string | null,
): string | null;
export declare function isPrivateCachePath(pathname: string): boolean;
export declare function cacheTagsFor(pathname: string, country?: string | null): string[];
export declare function purgeTagsForMutation(
  method: string,
  pathname: string,
  known?: { country?: string | null; id?: string | null } | null,
): string[];
export declare function localInvalidationKeys(origin: string, listingId: string): string[];
export declare function seoPathCountry(pathname: string): string | null;
export declare function seoLocalInvalidationKeys(
  origin: string, countries: string[],
): string[];
export declare function etagMatches(
  ifNoneMatch: string | null | undefined, etag: string,
): boolean;
export interface SemiStaticPolicy {
  freshSeconds: number;
  staleSeconds: number;
  countryIndependent: boolean;
  kv: boolean;
}
export declare function semiStaticPolicy(
  pathname: string,
): SemiStaticPolicy | null;
export declare const SEMI_STATIC_KEY_PREFIX: string;
export declare function semiStaticCacheKey(
  pathname: string, canonicalUrl: string,
): string | null;
export declare function semiStaticInvalidationPrefixes(
  method: string, pathname: string,
): string[];
export declare function isD1LimitError(err: unknown): boolean;
export declare function d1LimitRetryAfterSeconds(nowMs?: number): number;
