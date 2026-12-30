// Type declarations for src/seller-ops.mjs (seller trust/ops helpers).
export interface DuplicateCandidate {
  id: string;
  title: string;
  similarity: number;
  reasons: string[];
  status: string;
}
export interface ProfileCompleteness {
  score: number;
  max_score: number;
  items: Array<{ key: string; points: number; done: boolean }>;
  missing: string[];
}
export declare function duplicateTokens(text: unknown): Set<string>;
export declare function duplicateCandidates(
  draft: unknown, ownListings: unknown, limit?: number,
): DuplicateCandidate[];
export declare function profileCompleteness(
  user: unknown,
): ProfileCompleteness;
export declare function attentionReasons(
  listing: unknown, nowMs: unknown,
): string[];
