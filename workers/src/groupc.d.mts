// Type declarations for the Phase 2 group C logic module (src/groupc.mjs).
export declare const AUTO_REPLY_MAX: number;
export declare const BULK_MAX_ROWS: number;
export declare const BULK_MAX_TEXT: number;
export declare const MAX_SEARCH_LOCATIONS: number;
export declare const LOCATE_MAX_KM: number;

export declare function cleanText(value: unknown, limit: number): string;

export interface AutoReplyValue { enabled: boolean; template: string }
export declare function validateAutoReply(
  body: unknown,
): { value: AutoReplyValue } | { error: string };
export declare function renderAutoReply(
  template: unknown,
  listing?: { title?: string; price?: number | string | null; city?: string },
): string;

export interface BulkRow {
  index: number;
  external_id: string;
  action: string;
  title: string;
  description: string;
  price: number | null;
  category: string;
  subcategory: string | null;
  city: string | null;
  district: string | null;
  images: string[];
  custom_fields: Record<string, unknown>;
  errors: string[];
  valid: boolean;
}
export declare function parseBulkFeed(
  body: unknown,
): { rows: Record<string, unknown>[] } | { error: string };
export declare function validateBulkRow(row: unknown, index: number): BulkRow;
export declare function bulkPreview(rows: unknown[]): {
  rows: BulkRow[];
  total: number;
  valid: number;
  invalid: number;
  duplicate_external_ids: string[];
};

export declare function parseMultiLocations(
  raw: unknown,
): { places: string[] } | { error: string };

export declare function validateSchedule(
  runAt: unknown,
  nowMs?: number,
): { value: number } | { error: string };

export interface SellerEvent {
  kind: string;
  count?: number;
  created_at: number;
}
export declare function dailySeries(
  events: SellerEvent[],
  days: number,
  nowMs?: number,
): { date: string; impressions: number; views: number; contacts: number }[];

export declare function qualityScore(row: {
  title?: string;
  description?: string;
  price_minor?: number | null;
  media_count?: number;
  attrs_json?: string;
  lat?: number | null;
  lng?: number | null;
}): number;

export interface ResponseMessage {
  conversation_id: string;
  sender_id: string;
  created_at: number;
}
export declare function firstResponseMinutes(
  messages: ResponseMessage[],
  sellerId: string,
  participantsByConvo: Map<string, string[]>,
): number[];
export declare function responseTimeSummary(samples: number[]): {
  median_minutes: number;
  bucket: string;
  samples: number;
} | null;

export declare function priceBadge(
  priceMinor: number | null,
  sampleMinor: number[], currency?: string | null,
): Record<string, unknown>;

export declare const TRANSLATE_LANGS: readonly string[];
export declare function validateTranslateInput(body: unknown): {
  value: { text: string; targetLang: string };
} | { error: string };
export declare function validateSuggestCategoryInput(body: unknown): {
  value: { title: string };
} | { error: string };
export declare function validateImageSearchInput(body: unknown): {
  value: { mime: string; sizeBytes: number };
} | { error: string };

export interface CategoryLite {
  id: string;
  parent_id: string | null;
  slug: string;
  name_ar: string;
  name_en: string | null;
}
export declare function suggestCategory(
  title: string,
  categories: CategoryLite[],
  country: string,
): { category: string; subcategory: string; confidence: number | null };

export interface LocationRow {
  id: string;
  country_code: string;
  parent_id: string | null;
  level: string;
  slug: string;
  name_ar: string;
  name_en: string | null;
  lat: number | null;
  lng: number | null;
  sort_order: number;
  is_active: number;
}
export declare function locationView(
  row: LocationRow,
  pathIds: string[],
  lang?: string,
): Record<string, unknown>;
export declare function haversineKm(
  lat1: number, lng1: number, lat2: number, lng2: number,
): number;
export declare function parseLocateParams(params: URLSearchParams): {
  value: { lat: number; lng: number; lang: string };
} | { error: string };

export declare function looksLikePii(query: unknown): boolean;
export declare function validateEmptySearch(body: unknown): {
  value: {
    term: string; resultCount: number;
    category: string | null; city: string | null;
  };
} | { error: string };
export declare function dialectSuggestions(term: string, country: string): string[];
export declare function validateSearchLog(body: unknown): {
  value: { query: string; results: number | null };
} | { error: string };

export interface UnitListingRow {
  id: string;
  seller_id: string;
  city_id: string;
  title: string;
  price_minor: number | null;
  currency_code: string;
  attrs_json: string;
}
export declare function groupUnits(rows: UnitListingRow[]): Record<string, unknown>[];

export interface CarRow {
  brand: string | null;
  model: string | null;
  trim: string | null;
  year: number | null;
  color: string | null;
  fuel_type: string | null;
  transmission: string | null;
  mileage_km: number | null;
  country_code: string;
  documents_json: string;
}
export interface CarRecordRow {
  kind: string;
  title: string;
  record_date: string;
  mileage_km: number | null;
  notes: string | null;
  severity: string | null;
}
export declare function carReportView(
  car: CarRow,
  records: CarRecordRow[],
): Record<string, unknown>;

export declare function lifecycleBody(country: string): Record<string, unknown>;
export declare function carModels(brand: string): string[];
export declare function carTrims(brand: string, model: string): string[];
export declare function phoneModels(brand: string): string[];
export declare function phoneVariants(
  brand: string, model: string,
): { storage: string[]; color: string[] };
export declare function catalogPayload(
  name: string,
  options?: {
    lang?: string;
    brand?: string | null;
    model?: string | null;
    country?: string;
  },
): Record<string, unknown> | null;
export declare function optionRowsToEntries(
  rows: unknown,
  country: string,
  lang?: string,
): Array<Record<string, unknown>>;
export declare function optionSetKeysForCatalog(
  name: string,
  brand?: string | null,
  model?: string | null,
): string[];
export declare function catalogParentValue(
  name: string,
  brand?: string | null,
  model?: string | null,
): string | null;
export declare function catalogPayloadFromRows(
  name: string,
  rowsBySet: Record<string, unknown>,
  options?: {
    lang?: string;
    brand?: string | null;
    model?: string | null;
    country?: string;
  },
): Record<string, unknown> | null;
export declare function legacyMapPayload(): Record<string, unknown>;
