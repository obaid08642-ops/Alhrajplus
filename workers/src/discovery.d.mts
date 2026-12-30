export const COLLECTION_MAX_ITEMS: number;
export const COLLECTION_MAX_MEMBERS: number;
export const MAP_MAX_LIMIT: number;
export interface MapBounds { min_lat: number | null; max_lat: number | null; min_lng: number | null; max_lng: number | null }
export function parseMapBounds(params: URLSearchParams | Record<string, string | null>): { bounds: MapBounds } | { error: string };
export function parseMapLimit(raw: string | null): number | null;
export function roundCoord(n: number | null | undefined): number | null;
export const MAP_STYLE_DEFAULT_URL: string;
export const MAP_STYLE_ATTRIBUTION: string;
export interface MapStyleConfig { provider: string; style_url: string | null; attribution: string; configured: boolean; reason?: string; self_hostable: boolean }
export function mapStyleConfig(env?: Record<string, unknown>): MapStyleConfig;
export const COUNTRY_CENTERS: Readonly<Record<string, { lat: number; lng: number; zoom: number; city_ar: string }>>;
export function countryCenter(country: string): { lat: number; lng: number; zoom: number; city_ar: string; source: string } | null;
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number;
export function parseNearParams(get: (name: string) => string | null): { near: { lat: number; lng: number; radius_km: number } | null } | { error: string };
export function parsePriceRange(get: (name: string) => string | null): { min_price_minor: number | null; max_price_minor: number | null } | { error: string };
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
