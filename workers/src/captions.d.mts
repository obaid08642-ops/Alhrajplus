export const MAX_VIDEO_CAPTIONS: number;
export function sanitizeCaptionUrl(raw: unknown): string | null;
export function sanitizeVideoCaptions(raw: unknown): (string | null)[];
export function captionsFromAttrs(attrs: unknown): {
  captions_url: string | null;
  video_captions: (string | null)[];
};
export function applyCaptionsToAttrs(
  body: unknown,
  attrs: Record<string, unknown>,
): { error: string | null };
