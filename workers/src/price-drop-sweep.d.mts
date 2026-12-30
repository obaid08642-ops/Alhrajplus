// Type declarations for src/price-drop-sweep.mjs.
export declare const PRICE_DROP_SWEEP_LIMIT: number;
export declare const PRICE_DROP_NOTIFY_LIMIT: number;
export declare const PRICE_DROP_DEFER_MS: number;
export declare function nextScheduledPrice(
  priceMinor: unknown, pct: unknown, floorMinor: unknown,
): number | null;
export declare function priceDropPct(
  oldMinor: unknown, newMinor: unknown,
): number;
export interface PriceDropNotifyInput {
  userId: string; country: string; kind: string; category: string;
  params: {
    listing_id: string; seller_id: string; title: string; pct: number;
    old_price: number; new_price: number; target_price?: number;
    currency_code?: string;
  };
  deepLink: string; dedupeKey: string;
}
export interface PriceDropCounts {
  sent: number; duplicates: number; skipped: number;
  target_sent: number; target_duplicates: number; target_skipped: number;
}
export declare function notifyPriceDrop(
  db: unknown,
  notify: (input: PriceDropNotifyInput) =>
    Promise<{ status: string } | null>,
  input: {
    listingId: string; sellerId: string; country: string;
    title?: unknown; oldMinor: number; newMinor: number;
    currency?: unknown;
  },
): Promise<PriceDropCounts>;
export interface PriceDropSweepSummary {
  due: number; dropped: number; completed: number; paused: number;
  deferred: number; notified: number; skipped: number;
}
export declare function runPriceDropSweep(
  db: unknown,
  notify: (input: PriceDropNotifyInput) =>
    Promise<{ status: string } | null>,
  now?: number,
): Promise<PriceDropSweepSummary>;
