// Type declarations for fraud-linkage.mjs (fraud account linkage,
// human review only, D1-available signals).
export const REVIEW_THRESHOLD: number;
export const LINK_DECISIONS: string[];
export const SIGNALS_NOT_COMPUTED: string[];
export const LINK_SIGNALS: Record<string, [number, string, string]>;
export function signalHash(
  kind: string, canonical: string, plantedKey?: string | null,
): Promise<string>;
export function canonicalPhone(
  value: unknown, countryCode?: unknown,
): string | null;
export function canonicalEmail(value: unknown): string | null;
export function listingFingerprint(
  listing: Record<string, unknown> | null | undefined,
  mediaIdentities?: Iterable<string>,
): Promise<string | null>;
export function linkAccounts(
  db: D1Database,
  input: {
    country: string; userId: string; hashKey?: string | null;
    threshold?: number; limit?: number;
  },
): Promise<Record<string, unknown> | null>;
export function pairKey(
  country: string, a: string, b: string,
): Promise<string>;
export function enqueueLinkReviews(
  db: D1Database,
  linkage: Record<string, unknown>,
  input: { country: string; createdBy: string; now?: number },
): Promise<Record<string, unknown>>;
export function listLinkReviews(
  db: D1Database,
  input: { country: string; status?: string; limit?: number },
): Promise<Record<string, unknown>>;
export function decideLinkReview(
  db: D1Database,
  reviewId: string,
  input: {
    country: string; decision: string; reason: string;
    adminId: string; now?: number;
  },
): Promise<Record<string, unknown> | null>;
