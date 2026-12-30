// Type declarations for the Phase 2 group A logic module (src/groupa.mjs).
export declare const MAX_CARS_PER_USER_COUNTRY: number;
export declare const MAX_RECORDS_PER_CAR: number;
export declare const CAR_REMINDER_WINDOW_DAYS: number;
export declare const MAX_CREATE_DRAFTS: number;
export declare const DRAFT_EXPIRY_DAYS: number;
export declare const DRAFT_TOMBSTONE_DAYS: number;
export declare const DRAFT_PUBLISH_LEASE_MS: number;
export declare const VACATION_MAX_DAYS: number;
export declare const POSSESSION_RENEWAL_WINDOW_DAYS: number;
export declare const DRAFT_FIELDS: string[];

export declare function iso(ms: unknown): string | null;
export declare function parseDateOnly(value: unknown): string | null;
export declare function cleanUrl(
  value: unknown, cap?: number,
): string | null | undefined;

export interface CarValue {
  brand?: string | null; model?: string | null; trim?: string | null;
  year?: number | null; color?: string | null; nickname?: string | null;
  photo_url?: string | null; plate?: string | null; vin?: string | null;
  mileage_km?: number | null; transmission?: string | null;
  fuel_type?: string | null;
  documents?: Record<string, { expiry: string | null }>;
  next_service_date?: string | null;
  next_service_mileage_km?: number | null;
}
export declare function sanitizeCar(
  payload: unknown, options?: { partial?: boolean },
): { ok: boolean; errors: string[]; value: CarValue };

export interface CarRecordValue {
  kind: string; date: string; title: string; notes: string | null;
  mileage_km: number | null; cost: number | null; currency: string | null;
  receipt_url: string | null; severity: string | null;
  client_id: string | null;
}
export declare function sanitizeCarRecord(
  payload: unknown, nowMs?: number,
): { ok: boolean; errors: string[]; value: CarRecordValue };

export interface CarRow {
  id: string; user_id: string; country_code: string;
  brand: string; model: string; trim: string | null; year: number;
  color: string | null; nickname: string | null; photo_url: string | null;
  plate: string | null; vin: string | null; mileage_km: number | null;
  transmission: string | null; fuel_type: string | null;
  documents: Record<string, { expiry: string | null }>;
  next_service_date: string | null; next_service_mileage_km: number | null;
  share_enabled: number; share_token_hash: string | null;
  share_expires_at?: number | null;
  // Transient only: raw token injected into the mint/rotate response
  // view; never a stored column (hash-only at rest).
  share_token?: string | null;
  listing_id: string | null; created_at: number; updated_at: number;
}
export interface CarRecordRow {
  id: string; car_id: string; country_code: string; kind: string;
  record_date: string; title: string; notes: string | null;
  mileage_km: number | null; cost: number | null; currency: string | null;
  receipt_url: string | null; severity: string | null; created_at: number;
}
export declare function carDocumentStatus(
  documents: unknown, nowMs?: number,
): Record<string, { expiry: string | null; status: string; days_left: number | null }>;
export declare function carReminders(
  car: CarRow, nowMs?: number,
): Array<Record<string, unknown>>;
export declare function carSummary(
  car: CarRow, records: CarRecordRow[], nowMs?: number,
): Record<string, unknown> & { records_count: number; service_records_count: number; accidents_count: number };
export declare function carRecordView(row: CarRecordRow): Record<string, unknown>;
export declare function carOwnerView(
  car: CarRow, records: CarRecordRow[], nowMs?: number,
): Record<string, unknown>;
export declare function carSummaryView(
  car: CarRow, records: CarRecordRow[], nowMs?: number,
): Record<string, unknown>;
export declare function carMedia(
  car: CarRow, records: CarRecordRow[],
): { images: string[]; videos: string[]; models: string[] };
export declare function sellDraftPayload(
  car: CarRow, records: CarRecordRow[], nowMs?: number,
): Record<string, unknown>;

export declare function sanitizeDraftPayload(
  payload: unknown,
): { ok: boolean; errors: string[]; value: Record<string, unknown> };

export interface DraftRow {
  id: string; user_id: string; country_code: string; kind: string;
  listing_id: string | null; client_draft_id: string | null;
  status: string; version: number; payload_json: string;
  publish_key: string | null; published_listing_id: string | null;
  publishing_started_at: number | null;
  base_listing_updated_at: number | null;
  last_publish_error: string | null;
  created_at: number; updated_at: number; expires_at: number;
}
export declare function draftView(row: DraftRow): Record<string, unknown>;
export declare function draftExpired(row: DraftRow, nowMs?: number): boolean;

export declare function possessionRenewalState(
  badgeExpiresAtMs: number | null, nowMs?: number,
): { state: string; renewal_due: boolean; badge_expires_at: string | null; days_left?: number };

export interface PriceDropRow {
  id: string; listing_id: string; country_code: string; pct: number;
  interval_days: number; floor_price_minor: number | null;
  status: string; pause_reason: string | null; next_drop_at: number | null;
  drops_json: string; created_at: number; updated_at: number;
}
export declare function priceDropView(row: PriceDropRow): Record<string, unknown>;

export declare function validateSearchEvent(
  body: unknown,
): { ok: boolean; errors: string[]; value: {
  query: string; category: string; city: string; results_count: number;
} };
export declare function containsContact(text: unknown): boolean;
export declare function maskContact(text: unknown): string;
export declare function storefrontSlug(name: unknown, userId: unknown): string;
export declare const STORE_DAYS: readonly string[];
export declare function isStoreTime(value: unknown): boolean;
export declare function normalizeBusinessHours(
  raw: unknown, options?: { strict?: boolean },
): { ok: boolean; value: Record<string, unknown> | null };
export declare function validateStorefrontInput(
  body: unknown,
): { ok: boolean; errors: string[]; value: Record<string, unknown> };

export interface StorefrontRow {
  user_id: string; country_code: string; store_name: string;
  store_slug: string; store_description: string;
  store_logo: string | null; store_cover: string | null;
  business_hours_json: string; created_at: number; updated_at: number;
}
export declare function storefrontView(row: StorefrontRow): Record<string, unknown>;

export declare function validateVacationInput(
  body: unknown, nowMs?: number,
): { ok: boolean; errors: string[]; value: {
  ends_at: number | null; message: string; pause_notifications: boolean;
} };

export interface VacationRow {
  user_id: string; country_code: string; active: number;
  starts_at: number | null; ends_at: number | null; message: string;
  pause_notifications: number; paused_count: number;
  ended_at: number | null; created_at: number; updated_at: number;
}
export declare function vacationActive(row: VacationRow | null, nowMs?: number): boolean;
export declare function vacationView(
  row: VacationRow | null, country: string, nowMs?: number,
): Record<string, unknown>;
