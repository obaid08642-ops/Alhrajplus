// Type declarations for src/recommendations.mjs (pure ranking logic).
export interface AffinityProfile {
  categories: Map<string, number>;
  cities: Map<string, number>;
  regions: Map<string, number>;
  sellers: Map<string, number>;
  brands: Map<string, number>;
  models: Map<string, number>;
  followedCategories: Set<string>;
  interestCategories: Set<string>;
  followedSellers: Set<string>;
  followedLocations: Set<string>;
  savedSearches: Array<{
    categoryId: string | null; cityId: string | null;
    minPrice: number | null; maxPrice: number | null; tokens: string[];
  }>;
  seenListingIds: Set<string>;
  favoriteListingIds: Set<string>;
  homeCityId: string | null;
  signalCount: number;
}
export declare function decayWeight(
  ts: unknown, now: unknown, halfLifeDays: number,
): number;
export declare function buildAffinityProfile(
  signals: unknown, now: number,
): AffinityProfile;
export declare function qualityScore(row: unknown, now: number): number;
export declare function isBoostLive(row: unknown, now: number): boolean;
export declare function scoreRecommended(
  row: unknown, profile: AffinityProfile, now: number,
): { score: number; reasons: string[] };
export declare function diversify<T extends { row: unknown }>(
  ranked: T[], limit: number,
  options?: { maxPerSeller?: number; maxPerCategory?: number },
): T[];
export declare function haversineKm(
  lat1: unknown, lng1: unknown, lat2: unknown, lng2: unknown,
): number | null;
export declare function scoreSimilarWithinTier(
  input: unknown, now: number,
): number;
export declare function similarReasons(input: unknown): string[];
