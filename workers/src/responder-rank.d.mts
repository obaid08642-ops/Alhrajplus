// Type declarations for src/responder-rank.mjs.
export declare const FASTEST_RESPONSE_SORT: string;
export declare const RESPONDER_MIN_SAMPLES: number;
export declare const RESPONDER_POOL_LIMIT: number;
export declare function cleanMedian(
  value: unknown, samples: unknown,
): number | null;
export declare function rankFastestResponse<T extends {
  seller_id?: unknown; sort_at?: unknown; // S06: no boost input
  id?: unknown;
}>(
  rows: T[],
  medians: Map<string, { median_minutes: number; samples: number } | null>,
): T[];
