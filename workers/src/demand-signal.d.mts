// Type declarations for src/demand-signal.mjs.
export declare const DEMAND_MIN_DISTINCT: number;
export declare const DEMAND_WINDOW_DAYS: number;
export declare const DEMAND_COOLDOWN_DAYS: number;
export declare const DEMAND_MAX_SIGNALS: number;
export declare const DEMAND_MAX_DIGEST_ITEMS: number;
export interface DemandSignal {
  key: string; country_code: string; category: string;
  city: string | null; term: string; distinct_searchers: number;
  searches: number; strength: string; first_seen: number;
  last_seen: number;
}
export interface DemandDigestItem {
  key: string; category: string; city: string | null; term: string;
  distinct_searchers: number; searches: number; strength: string;
  cta_path: string;
}
export declare function normalizeDemandTerm(term: unknown): string;
export declare function demandSignalKey(
  country: string, category: string, city: string | null, term: string,
): string;
export declare function aggregateDemandSignals(
  events: unknown, now: number,
): DemandSignal[];
export declare function sellerDemandDigest(
  signals: DemandSignal[], countryCode: string,
  followedCategories: string[], lastSent: Map<string, number>,
  now: number,
): DemandDigestItem[];
