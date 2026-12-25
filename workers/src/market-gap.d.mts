export interface GapRow {
  country_code: string; category: string; city: string;
  zero_searches: number; buy_requests: number; demand: number;
  active_listings: number; gap_score: number; action: string;
}
export function scoreGaps(
  demandRows: unknown, supplyRows: unknown,
  minDemand?: number, limit?: number,
): GapRow[];
