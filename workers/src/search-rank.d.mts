export declare function modelLadder(raw: unknown): string[];
export declare function modelFamilyTier(
  baseModel: unknown, candidateModel: unknown): number | null;
export declare function relaxedModelQueries(query: unknown): string[];
export declare function diversifyBySeller<T>(
  items: T[], limit: number, maxPerSeller?: number): T[];
export declare function freshnessBucket(sortAt: unknown, now: number): number;
