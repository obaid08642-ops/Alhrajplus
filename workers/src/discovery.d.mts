export const COLLECTION_MAX_ITEMS: number;
export const COLLECTION_MAX_MEMBERS: number;
export const MAP_MAX_LIMIT: number;
export interface MapBounds { min_lat: number | null; max_lat: number | null; min_lng: number | null; max_lng: number | null }
export function parseMapBounds(params: URLSearchParams | Record<string, string | null>): { bounds: MapBounds } | { error: string };
export function parseMapLimit(raw: string | null): number | null;
export function roundCoord(n: number | null | undefined): number | null;
export function validateCollectionInput(body: unknown): { title: string; listingIds: string[] } | { error: string };
export function validateListingIdInput(body: unknown): string | null;
export function formatMinor(minor: number, currency?: string | null): string;
export interface ShareListing {
  id: string; slug: string | null; title: string; country_code: string;
  price_minor: number | null; currency_code: string;
  city_name_ar?: string | null; category_name_ar?: string | null;
}
export function sharePack(input: { siteUrl: string; listing: ShareListing }): Record<string, unknown>;
export function aiPriceSuggestBody(country: string, currencyCode: string | null): Record<string, unknown>;
export function aiValuationBody(country: string, currencyCode: string | null, listingId?: string | null): Record<string, unknown>;
export function aiDescriptionBody(country: string): Record<string, unknown>;
export function cleanAutofillResult(raw: unknown, categories: { slug: string; children: string[] }[]): Record<string, unknown>;
export function validateAiInput(body: unknown): { value: Record<string, unknown> } | { error: string };
export function geoDetectBody(cfCountry: unknown): Record<string, unknown>;
export function parseReverseParams(params: URLSearchParams): { lat: number; lng: number; lang: string } | { error: string };
export function geoReverseBody(): Record<string, unknown>;
export function validateSeedPack(pack: unknown): string[];
