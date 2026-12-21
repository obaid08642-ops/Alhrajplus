// Type declarations for the Phase 2 social logic module (src/social.mjs).
export declare const FOLLOW_MAX_PER_USER: number;
export declare const FEED_MAX_LIMIT: number;
export declare const RECOMMENDED_TRENDING_WINDOW_MS: number;

export declare function parseFollowingParam(
  raw: string | null | undefined,
): boolean | null | 'invalid';
export declare function parseFeedLimit(
  raw: string | null | undefined,
): number | null;
export declare function recommendedSplit(
  limit: number,
  hasCategory: boolean,
): { category: number; trending: number };
export declare function parseCategoryName(raw: unknown): string | null;
export declare function isStoryAttrs(attrs: unknown): boolean;
export declare function storyAttrs(
  attrs: unknown,
): Record<string, unknown> & { listing_format: 'story' };

export interface CommentEditValue {
  body: string;
  moderation_state: 'approved' | 'pending';
}
export declare function validateCommentEditInput(
  body: unknown,
): { ok: boolean; errors: string[]; value?: CommentEditValue };
