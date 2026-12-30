// Type declarations for the shared auction contract (auction-terms.mjs).
export interface AuctionTerms {
  start_price_minor: number;
  min_increment_minor: number;
  buy_now_price_minor: number | null;
  reserve_price_minor: number | null;
  starts_at: number;
  ends_at: number;
}
export declare function isAuctionPayload(
  body: unknown, attrs: unknown): boolean;
export declare function parseAuctionTerms(
  body: unknown, attrs: unknown, now: number,
  priceMinor: unknown, currency?: string | null,
): { terms: AuctionTerms } | { error: string } | null;
export declare function maskedBidderName(name: unknown): string;
