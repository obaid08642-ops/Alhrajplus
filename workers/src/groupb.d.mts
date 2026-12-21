// Type declarations for the Phase 2 group B logic module (src/groupb.mjs).
export declare function iso(ms: number | null | undefined): string | null;
export declare function majorFromMinor(
  minor: number | null | undefined,
): number | null;

export interface QualityComponent {
  key: string;
  points: number;
  max_points: number;
  status: string;
  tip_key?: string;
  count?: number;
  length?: number;
  price_mode?: string | null;
  filled?: number;
  total?: number;
  missing_required?: string[];
  declared?: boolean;
}
export interface QualityResult {
  score: number;
  grade: string;
  breakdown: QualityComponent[];
  tips: string[];
}
export declare const QUALITY_GRADES: readonly (readonly [number, string])[];
export declare function qualityScore(
  draft: Record<string, unknown>,
  fieldDefs?: Record<string, unknown>[],
): QualityResult;
export interface QualityInputValue {
  title: string;
  description: string;
  category: string;
  subcategory: string | null;
  city: string | null;
  district: string | null;
  region_id: string | null;
  city_id: string | null;
  district_id: string | null;
  location_id: string | null;
  post_type: string | null;
  condition: string | null;
  price_type: string | null;
  country_code: string | null;
  price: number | null;
  custom_fields: Record<string, unknown>;
  images: string[];
}
export declare function validateQualityInput(body: unknown): {
  ok: boolean; errors: string[]; value: Partial<QualityInputValue>;
};

export declare const RECONFIRM_AFTER_DAYS: number;
export declare const RECONFIRM_GRACE_DAYS: number;
export declare const EXPIRING_SOON_DAYS: number;
export declare function reconfirmDue(
  row: {
    status: string; deleted_at: number | null;
    expires_at: number | null;
    availability_confirmed_at: number | null; created_at: number;
  },
  nowMs: number,
): { due: boolean; reason: string | null; due_at: number | null };

export declare function validateShareInput(body: unknown): {
  ok: boolean; errors: string[];
  value: { client_share_id: string; channel: string;
    country_code: string | null };
};
export interface ShareRow {
  id: string; listing_id: string; country_code: string;
  sharer_id: string; channel: string; client_share_id: string;
  status: string; created_at: number;
}
export declare function publicShare(row: ShareRow): {
  id: string; listing_id: string; country_code: string;
  sharer_id: string; channel: string; client_share_id: string;
  status: string; created_at: string | null;
};

export declare function boostState(
  row: { boosted_until: number | null } | null,
  nowMs: number,
): { is_boosted: boolean; boost_until: string | null;
  already_featured: boolean };

export declare const CAR_TIMELINE_MAX_ENTRIES: number;
export declare const CAR_TIMELINE_MAX_TOTAL: number;
export interface CarTimelineEntry {
  date: string; odometer_km: number; kind: string;
}
export declare function validateCarTimelineInput(body: unknown): {
  ok: boolean; errors: string[];
  value: { entries: CarTimelineEntry[]; country_code?: string | null };
};
export declare function mergeCarTimeline(
  existing: CarTimelineEntry[] | null | undefined,
  incoming: CarTimelineEntry[] | null | undefined,
): CarTimelineEntry[];
export declare function odometerAnomalies(
  entries: CarTimelineEntry[] | null | undefined,
): { entries: CarTimelineEntry[];
  warnings: Record<string, unknown>[] };
export declare function carFingerprint(
  attrs: Record<string, unknown> | null | undefined,
  cityId: string | null | undefined,
): string | null;

export declare const MOVING_MAX_DAYS: number;
export declare const MOVING_MAX_DISCOUNT_PCT: number;
export declare function validateMovingInput(
  body: unknown, nowMs: number,
): {
  ok: boolean; errors: string[];
  value: { deadline: number | null; max_discount_pct: number | null;
    country_code?: string | null };
};
export interface MovingRow {
  started_at: number; deadline: number; max_discount_pct: number;
}
export declare function movingLabel(
  row: MovingRow | null,
  priceMinor: number | null | undefined,
  nowMs: number,
): {
  mode: string; deadline: string | null; current_discount_pct: number;
  max_discount_pct: number; effective_price?: number;
} | null;

export declare const POSSESSION_CODE_TTL_MINUTES: number;
export declare const POSSESSION_BADGE_DAYS: number;
export declare const POSSESSION_MAX_ATTEMPTS: number;
export declare const POSSESSION_DAILY_LIMIT: number;
export declare function newPossessionCode(
  randomBytes: (n: number) => Uint8Array,
): string;
export interface PossessionRow {
  photo_url: string | null; completed_at: number | null;
  badge_expires_at: number | null; basis: string | null;
}
export declare function possessionPublicBlock(
  row: PossessionRow | null, nowMs: number,
): {
  status: string; photo_url: string; completed_at: string | null;
  badge_expires_at: string | null; basis: string;
  platform_ocr_verified: boolean;
} | null;
export declare function validatePossessionCompleteInput(body: unknown): {
  ok: boolean; errors: string[];
  value: { code: string; photo_url: string };
};

export declare function validatePriceDropInput(
  body: unknown, currentPriceMinor: number | null | undefined,
): {
  ok: boolean; errors: string[];
  value: { pct: number | null; interval_days: number | null;
    floor_price_minor: number | null; country_code?: string | null };
};
export interface PriceDropRow {
  id: string; listing_id: string; country_code: string;
  pct: number; interval_days: number; floor_price_minor: number;
  status: string; pause_reason: string | null;
  next_drop_at: number | null; drops_json: string;
  created_at: number; updated_at: number;
}
export declare function priceDropView(
  row: PriceDropRow | null, owner: boolean,
): Record<string, unknown> | null;

export declare const PRICE_POSITION_MIN_SAMPLES: number;
export declare function computePricePosition(
  priceMinor: number | null | undefined,
  comparableMinors: number[],
  scope: string,
): {
  price: number | null; percentile: number; band: string;
  median: number | null; p25: number | null; p75: number | null;
  min: number | null; max: number | null; samples: number; scope: string;
} | null;

export declare const VOTE_VALUES: readonly string[];
export declare const VOTE_MIN_DISTINCT: number;
export declare const VOTE_MAX_PER_USER_DAY: number;
export declare const VOTE_MAX_PER_SELLER_DAY: number;
export declare const VOTE_PRICE_TOLERANCE: number;
export declare function voteWeight(
  accountCreatedAtMs: number | null | undefined, nowMs: number,
): number;
export interface PriceVoteRow {
  user_id: string; vote: string; weight: number;
  price_at_vote_minor: number;
}
export declare function priceVoteAggregate(
  votes: PriceVoteRow[],
  currentPriceMinor: number | null | undefined,
): {
  available: boolean; reason?: string;
  fair_pct?: number | null; expensive_pct?: number | null;
  distinct_voters?: number;
  gate: { min_distinct_voters: number; basis: string;
    price_tolerance_pct: number };
};

export declare const RESERVE_MIN_HOURS: number;
export declare const RESERVE_MAX_HOURS: number;
export declare const RESERVE_OPEN_CAP: number;
export declare function validateReserveInput(body: unknown): {
  ok: boolean; errors: string[];
  value: { hold_hours: number | null; message: string;
    country_code?: string | null };
};
export declare function validateTradeInInput(body: unknown): {
  ok: boolean; errors: string[];
  value: { trade_in_value_minor: number | null; trade_in_title: string;
    message: string; country_code?: string | null };
};
export declare function tradeInDifference(
  listingPriceMinor: number | null | undefined,
  tradeInValueMinor: number,
): {
  listing_price: number | null; trade_in_value_declared: number | null;
  estimated_difference: number | null; label: string;
} | null;

export declare const TRANSLATE_LANGS: Readonly<Record<string, string>>;
export declare function validateTranslateInput(body: unknown): {
  ok: boolean; errors: string[];
  value: { target_lang: string; country_code?: string | null };
};
