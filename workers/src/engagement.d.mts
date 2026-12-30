// Type declarations for the Phase 2 slice A engagement logic module
// (src/engagement.mjs).
export declare const COMMENT_MAX_LENGTH: number;
export declare const QUESTION_MAX_LENGTH: number;
export declare const RATING_BODY_MAX_LENGTH: number;
export declare const COMMENTS_PER_HOUR: number;
export declare const QUESTIONS_PER_HOUR: number;
export declare const SAVED_SEARCH_MAX_PER_USER: number;
export declare const SEARCH_HISTORY_MAX_PER_USER: number;
export declare const TRENDING_MIN_ACTORS: number;
export declare const TRENDING_WINDOW_MS: number;
export declare const COUNTER_WINDOW_MS: Readonly<{ view: number; click: number }>;

export declare function parseClientId(raw: unknown): string | null;
export declare function parseIdBatch(raw: unknown): string[] | null;
export declare function moderationStateForText(text: unknown): 'approved' | 'pending';
export declare function contentModerationStateForText(text: unknown): 'approved' | 'pending';

export interface CommentInputValue {
  body: string;
  client_id: string;
  parent_id: string | null;
  moderation_state: 'approved' | 'pending';
}
export declare function validateCommentInput(
  body: unknown,
): { ok: boolean; errors: string[]; value?: CommentInputValue };

export interface QuestionInputValue {
  question: string;
  client_id: string;
  moderation_state: 'approved' | 'pending';
}
export declare function validateQuestionInput(
  body: unknown,
): { ok: boolean; errors: string[]; value?: QuestionInputValue };

export declare function validateAnswerInput(
  body: unknown,
): { ok: boolean; errors: string[]; value?: { answer: string } };

export interface RatingInputValue {
  listing_id: string;
  stars: number;
  body: string;
  client_id: string | null;
}
export declare function validateRatingInput(
  body: unknown,
): { ok: boolean; errors: string[]; value?: RatingInputValue };

export interface RatingAggregate {
  count: number;
  average: number | null;
  distribution: Record<number, number>;
}
export declare function ratingAggregate(rows: { stars: unknown }[]): RatingAggregate;

export interface SavedSearchInputValue {
  name: string;
  q: string;
  q_norm: string;
  category_id: string | null;
  city_id: string | null;
  min_price_minor: number | null;
  max_price_minor: number | null;
  custom_fields: Record<string, unknown>;
  filters: Record<string, unknown>;
  legacy: { category: string | null; subcategory: string | null;
    city: string | null };
  signature: string;
}
export declare function validateSavedSearchInput(
  body: unknown, country?: string | null,
): { ok: boolean; errors: string[]; value?: SavedSearchInputValue };
export declare function savedSearchSignature(value: {
  q_norm?: string;
  category_id?: string | null;
  city_id?: string | null;
  min_price_minor?: number | null;
  max_price_minor?: number | null;
  custom_fields?: Record<string, unknown>;
  filters?: Record<string, unknown>;
}): string;
export declare function cleanSavedSearchFilters(
  raw: unknown, errors: string[]): Record<string, unknown>;
export declare function savedFiltersSignature(filters: unknown): string;
export declare function customFieldsSignature(
  custom: unknown): string;

export declare function normalizeSearchQuery(
  raw: unknown,
): { q: string; q_norm: string } | null;
export declare function counterWindowBucket(
  kind: string,
  nowMs: number,
): number | null;
export declare function parseOffset(raw: string | null | undefined): number | null;
