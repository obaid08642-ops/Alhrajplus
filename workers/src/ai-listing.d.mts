export const AI_IMAGE_MAX_BYTES: number;
export const AI_IMAGE_MAX_DIM: number;
export const AI_IMAGE_MIN_DIM: number;
export const AI_AUTOFILL_DAILY_QUOTA: number;
export const AI_ASSISTANT_DAILY_QUOTA_USER: number;
export const AI_ASSISTANT_DAILY_QUOTA_GUEST: number;
export const AI_MODEL: string;
export interface AiImage { mime: string; data: string; width: number; height: number; sizeBytes: number }
export function parseAiImage(raw: unknown): AiImage | { error: string };
export function maskAiText(text: unknown): string | null;
export interface FieldSuggestion { key: string; value: unknown; confidence: number | null }
export function validateFieldSuggestions(suggestions: unknown, fieldDefs: unknown): FieldSuggestion[];
export interface NarrowingAttrs { brand: string | null; model: string | null; condition: string | null; year: number | null }
export function priceNarrowingAttrs(source: unknown): NarrowingAttrs;
export function narrowingKeys(attrs: NarrowingAttrs | null): string[];
export interface ImageQuality { width: number | null; height: number | null; brightness: number | null; blur_score: number | null; dhash: string | null; warnings: string[]; measured_on_device: boolean }
export function cleanImageQuality(raw: unknown, dims: { width: number; height: number } | null): ImageQuality;
