// Type declarations for media.mjs (Phase 3 R2 media pure logic).
export declare const SUPPORTED_COUNTRIES: readonly string[];
export declare function parseCountryCode(raw: unknown): string | null;
export declare function isSupportedCountry(raw: unknown): boolean;

export declare const MEDIA_CAPS: Readonly<{
  imageMaxBytes: number;
  videoMaxBytes: number;
  videoMaxDurationMs: number;
  audioMaxBytes: number;
  audioMaxDurationMs: number;
  documentMaxBytes: number;
  thumbMaxBytes: number;
  thumbMaxDim: number;
  maxDim: number;
  presignTtlSeconds: number;
  intentTtlMs: number;
  cleanupBatchMax: number;
}>;
export declare const IMAGE_MIME_EXT: Readonly<Record<string, string>>;
export declare const VIDEO_MIME_EXT: Readonly<Record<string, string>>;
export declare const AUDIO_MIME_EXT: Readonly<Record<string, string>>;
export declare const DOCUMENT_MIME_EXT: Readonly<Record<string, string>>;
export declare const DOCUMENT_MIME_CAPS: Readonly<Record<string, number>>;
export declare const KIND_MIME_EXT: Readonly<
  Record<'image' | 'video' | 'audio' | 'document', Readonly<Record<string, string>>>
>;
export declare const MEDIA_SCOPES: readonly string[];
export declare const MEDIA_KINDS: readonly string[];

export interface ThumbIntent {
  mime_type: string;
  ext: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  role: 'thumb' | 'poster';
}
export interface UploadIntent {
  country_code: string;
  kind: 'image' | 'video' | 'audio' | 'document';
  scope: string;
  mime_type: string;
  ext: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  listing_id: string | null;
  idempotency_key: string | null;
  sort_order: number;
  thumb: ThumbIntent | null;
}
export type IntentResult =
  | { ok: true; intent: UploadIntent }
  | { ok: false; code: string; field: string | null };

export declare function validateUploadIntent(body: unknown, country: unknown): IntentResult;
export declare function intentFingerprint(intent: UploadIntent): string;
export declare function mediaObjectKey(
  country: string, scope: string, ownerId: string, mediaId: string, role: string, ext: string,
): string;
export declare function countryMediaPrefix(country: string): string;

export interface ParsedMediaKey {
  country_code: string;
  scope: string;
  owner_id: string;
  media_id: string;
  role: string;
  ext: string;
}
export declare function parseMediaKey(key: unknown, expectedCountry?: string): ParsedMediaKey | null;

export interface R2PresignConfig {
  ok: true;
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  endpoint: string;
}
export type R2ConfigResult = R2PresignConfig | { ok: false; missing: string[] };
export declare function r2PresignConfig(env?: Record<string, unknown>): R2ConfigResult;
export declare function publicBaseUrl(env?: Record<string, unknown>): string | null;
export declare function mediaPublicUrl(env: Record<string, unknown>, key: string, expectedCountry?: string): string | null;

export interface PresignedPut {
  url: string;
  method: 'PUT';
  headers: { 'content-type': string; 'content-length': string };
  expires_at: number;
}
export declare function presignR2Put(
  config: R2ConfigResult,
  key: string,
  options: { contentType: string; contentLength: number; expiresSeconds?: number; nowMs?: number },
): Promise<PresignedPut>;

export interface LandedHead {
  size: number;
  etag?: string;
  httpMetadata?: { contentType?: string };
}
export type LandedResult =
  | { ok: true; size_bytes: number; etag: string | null }
  | { ok: false; code: string };
export declare function verifyLandedObject(
  declared: { size_bytes: number; mime_type: string },
  head: LandedHead | null,
): LandedResult;

export interface MediaRowLike {
  id: string;
  country_code: string;
  owner_id: string;
  listing_id: string | null;
  kind: string;
  scope: string;
  r2_key: string;
  thumb_r2_key: string | null;
  mime_type: string;
  size_bytes: number;
  thumb_size_bytes: number | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  sort_order: number;
  status: string;
  created_at: number;
  deleted_at: number | null;
  intent_expires_at: number | null;
}
export declare function freedBytes(row: Partial<MediaRowLike> | null | undefined): number;

export type AccessDecision =
  | { allow: true; as: 'owner' | 'admin' | 'public' }
  | { allow: false; status: number; code: string };
export declare function mediaAccessDecision(input: {
  row: MediaRowLike | null;
  actorId: string | null;
  actorCountry: string | null;
  actorRole: string | null;
  action: 'read' | 'complete' | 'delete';
  explicitCountry?: string | null;
}): AccessDecision;

export interface CleanupPlan {
  country_code: string;
  prefix: string;
  expired_intent_ids: string[];
  orphan_keys: string[];
}
export declare function planCleanup(input: {
  country: string;
  nowMs: number;
  rows: Array<Partial<MediaRowLike> & { id: string; country_code: string; status: string }>;
  listedKeys: string[];
  limit?: number;
}): CleanupPlan;

export interface MediaView {
  id: string;
  country_code: string;
  kind: string;
  scope: string;
  listing_id: string | null;
  status: string;
  mime_type: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  sort_order: number;
  url: string | null;
  thumb_url: string | null;
  created_at: number;
}
export declare function mediaView(env: Record<string, unknown>, row: MediaRowLike): MediaView;
export declare function sniffMediaBytes(
  rawBytes: unknown, mimeType: unknown,
): { ok: boolean; code: string | null };
