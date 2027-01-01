// Type declarations for the Phase 2 jobs logic module (src/jobs.mjs).
export declare const MAX_SCREENING_QUESTIONS: number;
export declare const APPLICATION_STATUSES: readonly string[];
export declare const STATUS_LABELS_AR: Readonly<Record<string, string>>;
export declare const OPEN_STATUSES: readonly string[];
export declare const PUBLIC_JOB_ATTRS: readonly string[];
export declare const ENTITY_KINDS: readonly string[];
export declare const ENTITY_MIN_LISTINGS: number;
export declare const ENTITY_MIN_SELLERS: number;

export declare function normalizeApplicationStatus(raw: unknown): string;
export declare function parseApplicationStatus(raw: unknown): string | null;
export declare function canTransitionStatus(current: unknown, next: string): boolean;
export declare function canWithdrawStatus(current: unknown): boolean;
export declare function maskContactInfo(text: unknown): string;
export declare function validateResumeUrl(raw: unknown): string | null;
export declare function safeResumeUrl(raw: unknown): string | null;

export interface ResumeInputValue {
  url: string;
  file_name: string;
  mime_type: string;
}
export declare function validateResumeInput(
  body: unknown,
): { ok: boolean; errors: string[]; value?: ResumeInputValue };

export interface ApplicationInputValue {
  cover_note: string;
  resume_url: string | null;
  resume_file_name: string;
  screening_answers: string[];
  country_code: string | null;
}
export declare function validateApplicationInput(
  body: unknown,
): { ok: boolean; errors: string[]; value?: ApplicationInputValue };

export declare function cleanScreeningQuestions(
  raw: unknown,
): { ok: boolean; errors: string[]; questions: string[] };
export declare function screeningQuestionsOf(row: {
  screening_questions?: unknown;
  screening_questions_json?: string | null;
} | null | undefined): string[];

export interface JobListingLike {
  category_slug?: string | null;
  category?: string | null;
  subcategory?: string | null;
  attrs?: Record<string, unknown> | null;
  custom_fields?: Record<string, unknown> | null;
  attrs_json?: string | null;
  title?: string | null;
  description?: string | null;
  price_minor?: number | null;
  price?: number | null;
  city_id?: string | null;
  city?: string | null;
}
export declare function parseAttrs(
  row: JobListingLike | null | undefined,
): Record<string, unknown>;
export declare function isJobOffer(listing: JobListingLike): boolean;
export declare function isJobSeeker(listing: JobListingLike): boolean;
export declare function jobFeeRequest(text: unknown): boolean;
export interface NoFeeJobResult {
  ok: boolean;
  problems: string[];
  badge: string | null;
  label_ar: string;
}
export declare function validateNoFeeJob(listing: JobListingLike): NoFeeJobResult;
export declare function applicationDeadlinePassed(
  listing: JobListingLike,
  nowMs?: number,
): boolean;

export declare function publicJobAttrs(
  attrs: Record<string, unknown> | null | undefined,
): Record<string, string | number | boolean>;

export interface EmployerProfileInputValue {
  company_name: string;
  about: string;
  employer_type: string | null;
  company_size: string | null;
  sector: string | null;
  logo_url: string | null;
  city_id: string | null;
}
export declare function validateEmployerProfileInput(
  body: unknown,
): { ok: boolean; errors: string[]; value?: EmployerProfileInputValue };

export interface EmployerUserRow {
  id: string;
  country_code: string;
  display_name?: string | null;
  created_at: number;
  email_verified_at?: number | null;
  phone_verified_at?: number | null;
}
export interface EmployerProfileRow extends EmployerProfileInputValue {
  user_id?: string;
  country_code?: string;
}
export interface EmployerJobRow extends JobListingLike {
  id: string;
  slug?: string | null;
  title: string;
  city_id: string;
  city_name?: string | null;
  country_code: string;
  currency_code: string;
  created_at: number;
}
export declare function employerProfileBody(input: {
  user: EmployerUserRow;
  profile: EmployerProfileRow | null;
  jobs: EmployerJobRow[];
  jobs_total?: number;
  jobs_limit?: number;
  jobs_offset?: number;
  jobs_has_more?: boolean;
  city_name?: string | null;
}): Record<string, unknown>;

export declare function entitySlug(name: unknown): string;
export interface EntityCapsule {
  listing_count: number;
  distinct_sellers: number;
  priced_count: number;
  median_asking_price_minor: number | null;
  gated: boolean;
  label_ar: string;
}
export declare function entityCapsule(
  rows: { price_minor?: number | null; price?: number | null;
          seller_id?: string | null; user_id?: string | null }[],
): EntityCapsule;

export interface JobApplicationRow {
  id: string;
  listing_id: string;
  applicant_id: string;
  owner_id: string;
  country_code: string;
  resume_url: string | null;
  resume_file_name: string;
  cover_note: string;
  screening_questions_json: string;
  screening_answers_json: string;
  status: string;
  status_history_json: string;
  created_at: number;
  updated_at: number;
}
export declare function publicApplication(
  row: JobApplicationRow,
  extra?: Record<string, unknown>,
): Record<string, unknown>;

export declare function encodeApplicationCursor(input: {
  kind: string;
  country: string;
  created_at: number;
  id: string;
}): string;
export interface ApplicationCursor {
  v: 1;
  kind: string;
  country: string;
  created_at: number;
  id: string;
}
export declare function decodeApplicationCursor(
  raw: unknown,
  expected: { kind: string; country: string },
): ApplicationCursor | null;
export declare function parseApplicationPage(
  params: URLSearchParams | Record<string, string | null>,
  options: { kind: string; country: string; cap?: number },
): { limit: number; offset: number; cursor: ApplicationCursor | '' | null }
  | { error: string };
