// Type declarations for the Phase 2 listings logic module (src/listings.mjs).
export declare const LISTING_TTL_MS: number;
export declare const REVEAL_LIMIT_PER_HOUR: number;
export declare const LISTING_STATUSES: readonly string[];
export declare const SYNONYM_GROUPS: readonly {
  countries: 'all' | readonly string[];
  terms: readonly string[];
}[];
export declare function expandTokenForCountry(token: string, country: unknown): string[];
export declare function searchFtsQuery(query: unknown, country: unknown): string | null;
export declare function suggestFtsQuery(query: unknown, country: unknown): string | null;
export declare function encodeCursor(input: {
  kind: string;
  country: string;
  sig: string;
  key: number;
  id: string;
  sort?: number;
  boost?: number;
  fq?: string;
  tie?: number;
}): string;
export interface ListingCursor {
  v: 1;
  kind: string;
  country: string;
  sig: string;
  key: number;
  id: string;
  sort?: number;
  boost?: number;
  fq?: string;
  tie?: number;
}
export declare function decodeCursor(
  raw: unknown,
  expected: { kind: string; country: string; sig: string },
): ListingCursor | null;
export declare function filterSignature(parts: unknown[]): string;
export interface ListingInputValue {
  title?: string;
  description?: string;
  category_id?: string;
  city_id?: string;
  district_id?: string | null;
  price_type?: string;
  price_minor?: number | null;
  condition?: string | null;
  attrs?: Record<string, unknown>;
  lat?: number | null;
  lng?: number | null;
  contact_hidden?: number;
  show_phone?: number;
  draft?: boolean;
  client_id?: string;
}
export declare function deriveListingCondition(
  attrsCondition: unknown): string | null;
export declare function validateListingInput(
  body: unknown,
  options?: { partial?: boolean },
): { ok: boolean; errors: string[]; value: ListingInputValue };
export declare function ownerTransition(status: string, action: string): string | null;
export declare function moderatorTransition(status: string, decision: string): string | null;
export declare function isEditableStatus(status: string): boolean;
export declare function statusAfterEdit(status: string, changedFields: string[]): string;
export declare function nextExpiryMs(nowMs: number): number;
export declare function renewGate(
  row: { status?: string; sort_at?: number | null; expires_at?: number | null },
  nowMs: number,
): { due: boolean; next_renew_at: number | null };
export declare function isExpiredAt(
  row: { expires_at?: number | null },
  nowMs: number,
): boolean;
export declare function isPubliclyVisible(
  row: { status: string; deleted_at?: number | null; expires_at?: number | null },
  nowMs: number,
): boolean;
export interface ListingDbRow {
  id: string;
  country_code: string;
  seller_id: string;
  category_id: string;
  city_id: string;
  region_id?: string | null;
  district_id?: string | null;
  slug: string | null;
  title: string;
  description: string;
  price_minor: number | null;
  currency_code: string;
  price_type: string;
  condition: string | null;
  status: string;
  attrs_json: string;
  lat: number | null;
  lng: number | null;
  view_count: number;
  favorite_count: number;
  comment_count: number;
  click_count: number;
  contact_hidden: number;
  show_phone: number;
  seller_has_phone?: number;
  boosted_until?: number | null;
  boost_kind?: string | null;
  boost_strength?: number | null;
  category_slug?: string | null;
  subcategory_slug?: string | null;
  city_name?: string | null;
  city_name_en?: string | null;
  city_level?: string | null;
  region_name?: string | null;
  region_name_en?: string | null;
  region_level?: string | null;
  district_name?: string | null;
  district_name_en?: string | null;
  district_level?: string | null;
  sort_at: number;
  published_at: number | null;
  renewed_at: number | null;
  expires_at: number | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
  version: number;
  availability_confirmed_at?: number | null;
  is_demo?: number | null;
}
export interface PublicListing {
  id: string;
  country_code: string;
  seller_id: string;
  category_id: string;
  city_id: string;
  region_id?: string | null;
  district_id?: string | null;
  slug: string | null;
  title: string;
  description: string;
  price_minor: number | null;
  currency_code: string;
  price_type: string;
  condition: string | null;
  status: string;
  attrs: Record<string, unknown>;
  captions_url: string | null;
  video_captions: (string | null)[];
  lat: number | null;
  lng: number | null;
  view_count: number;
  favorite_count: number;
  comment_count: number;
  click_count: number;
  contact_hidden: boolean;
  has_phone: boolean;
  published_at: number | null;
  renewed_at: number | null;
  expires_at: number | null;
  created_at: number;
  updated_at: number;
  version: number;
  is_boosted?: boolean;
  boost_kind?: string | null;
  boosted_until?: string | null;
  boost_badge?: {
    kind: string; label_key: string; earned_only: boolean; until: string;
  } | null;
  availability_confirmed_at?: string | null;
  confirmed_available_at?: string | null;
  user_id: string;
  category: string | null;
  subcategory: string | null;
  city: string | null;
  region: string | null;
  district: string | null;
  price: number | null;
  currency: string;
  views: number;
  favorites: number;
  custom_fields: Record<string, unknown>;
  location_id: string;
  location_path_ids: string[];
  location_path: Array<{ id: string; kind: string | null; level: string | null;
    name_ar: string; name_en: string | null }>;
  post_type: string | null;
  seller_type: string | null;
  listing_format: string;
  listing_mode: string;
  barter: Record<string, unknown> | null;
  rental_terms: Record<string, unknown> | null;
  short_video: Record<string, unknown> | null;
  defects_declaration: Record<string, unknown> | null;
  defects_declared_at: string | null;
  disclosure: {
    required: boolean;
    status: string;
    items: Array<{ code: string | null; note: string }>;
    declared_by_seller: boolean;
    verified: boolean;
    declared_at: string | null;
  };
  disclosure_incomplete: boolean;
  re_license: {
    number: string;
    type: string;
    country_code: string;
    verified: boolean;
    source: string;
    label_ar: string;
    label_en: string;
  } | null;
  auction_end_at: string | null;
  seller_type_declared_trader: boolean;
  seo_available_languages: string[];
}
export declare function publicListing(row: ListingDbRow): PublicListing;
export declare function slimCardListing<T>(item: T): T;
export declare const CONTACT_ATTR_KEYS: readonly string[];
export declare function stripContactAttrs<T>(value: T): T;
export declare function contactPhoneFromAttrs(attrsJson: string | null | undefined): string | null;

export declare function isoOrNull(ms: unknown): string | null;
export declare function confirmedAvailableAt(
  row: Record<string, unknown>, nowMs: number): string | null;
export declare function sellerVacationBlock(
  record: unknown, nowMs: number):
  { ends_at: string; message: string } | null;
export declare function sellerVerificationBlock(
  seller: Record<string, unknown>): Record<string, unknown>;
export declare function confirmedSoldPrice(
  deal: unknown): Record<string, unknown> | null;
export declare function carFileSummary(
  car: unknown, records: unknown, nowMs: number):
  Record<string, unknown> | null;
export declare function declaredTraderBasis(
  attrs: Record<string, unknown>): string[];
export declare function sellerTypeBasis(
  attrs: Record<string, unknown>, seller: Record<string, unknown>,
  activeCount: number): string[];
export declare function conditionBlock(
  attrs: Record<string, unknown>, categorySlug: string | null):
  { items: Array<{ key: string; value: string | number; tone: string }>;
    grade: string | null; badges: string[]; signals: number;
    declared_not_verified: boolean };

export declare function pricePercentileBlock(
  price: unknown, comparablePrices: unknown, scope: string,
  computedAt: string | null): Record<string, unknown> | null;
export declare function parsePricePercentileSnapshot(
  raw: unknown): Record<string, unknown> | null;
export declare function normalizeImei(value: unknown): string | null;
export declare function maskImei(digits: string): string;
export declare function normalizeVin(value: unknown): string | null;
export declare function maskVin(vin: string): string;
export declare function identifierRecord(
  kind: string, normalized: string, hash: string):
  Record<string, unknown>;
export declare function publicIdentifiers(
  stored: unknown): Record<string, unknown>;
export declare function savedSearchMatches(
  saved: Record<string, unknown>,
  listing: Record<string, unknown>,
  options?: { country?: string; synonyms?: Map<string, string[]> | undefined }): boolean;
export declare function legacyValueAliasTarget(
  fieldKey: string, value: unknown): string | boolean | null;
export declare function isOptionLabelKey(value: unknown): boolean;
export declare function customFieldMatchValues(
  fieldKey: string, value: unknown): unknown[];
export declare function disclosureRequired(
  category: unknown, subcategory: unknown,
  postType: unknown): boolean;
export declare function computeRisk(
  signals: Record<string, unknown>): {
    score: number;
    level: 'low' | 'medium' | 'high';
    reasons: Array<{ code: string }>;
    routes_to_review: boolean;
  } | null;
export declare function riskPublicSummary(
  score: unknown, level: unknown, reasonsJson: unknown,
  sameSellerPhotoReuse?: unknown): {
    score: number | null;
    level: 'low' | 'medium' | 'high' | null;
    reasons: Array<{ code: string }>;
    routes_to_review: boolean | null;
    same_seller_photo_reuse?: boolean;
  };
export declare function sanitizeModerationFlags(
  flagsJson: unknown): string[] | null;
export declare function riskModerationFlags(
  score: unknown, level: unknown,
  reasonsJson: unknown): string[] | null;
export declare function mergeModerationFlags(
  existingJson: unknown, added: unknown): string[];
export declare function withoutRiskFlags(
  existingJson: unknown): string[] | null;
export declare function hasRiskHoldFlag(
  flagsJson: unknown): boolean;
export declare function statusAfterRiskHold(
  status: string, held: boolean): string;
export declare const SYSTEM_ATTRS_KEYS: ReadonlySet<string>;
export declare function validateAttrsAgainstSchema(
  fields: unknown, attrs: unknown, subcategory: unknown,
): { ok: boolean; errors: string[] };
export declare function schemaFieldsOf(
  attrsSchemaJson: unknown): Array<Record<string, unknown>>;
export declare function equivalentFieldKeys(fieldKey: string): string[];
export declare function pruneInapplicableAttrs(
  fields: unknown, attrs: Record<string, unknown>, subcategory: unknown,
): string[];
export declare function canonicalizeAttrsAgainstSchema(
  fields: unknown, attrs: unknown, subcategory: unknown,
  dbOptionAliases?: Record<string, Record<string, string>>,
): Record<string, unknown>;
