// Type declarations for src/price-drop-digest.mjs.
export declare const PRICE_DROP_MIN_DROPS: number;
export declare const PRICE_DROP_WINDOW_HOURS: number;
export declare const PRICE_DROP_MAX_ROWS: number;
export declare const PRICE_DROP_MAX_USERS_PER_SWEEP: number;
export declare const PRICE_DROP_KINDS: string[];
export declare const PRICE_DROP_DIGEST_TEMPLATES:
  Record<string, [string, string]>;
export interface PriceDropSummary {
  user_id: string; country_code: string; count: number;
  top_pct: number; listing_ids: string[];
}
export interface PriceDropNotifyInput {
  userId: string; country: string; kind: string; category: string;
  params: { count: number; top_pct: number; listing_ids: string[] };
  deepLink: string; dedupeKey: string;
}
export declare function aggregatePriceDrops(
  rows: unknown, now?: number, minDrops?: number,
): PriceDropSummary[];
export declare function priceDropDigestDedupeKey(
  userId: string, countryCode: string, now: number,
): string;
export declare function runPriceDropDigest(
  db: unknown,
  notify: (input: PriceDropNotifyInput) =>
    Promise<{ status: string } | string>,
  now?: number, options?: { limit?: number },
): Promise<number>;
