export declare const ENTITY_KINDS: readonly string[];
export declare const ENTITY_ROLES: readonly string[];
export declare const ENTITY_MAX_PER_USER: number;
export declare const ENTITY_MAX_MEMBERS: number;
export declare const ENTITY_CATEGORIES_MAX: number;
export declare const ENTITY_FORBIDDEN_FIELDS: readonly string[];
export interface EntityFields {
  kind: string; name: string; description: string;
  city: string | null; categories: string[];
}
export declare function validateEntity(
  raw: unknown, categoryKeys?: Set<string> | string[] | null,
): { ok: true; fields: EntityFields } | { ok: false; code: string };
export declare function entityCan(role: unknown, action: string): boolean;
export declare function entityPublicView(
  row: Record<string, unknown>,
  counts?: { member_count?: number; listing_count?: number },
): Record<string, unknown>;
export declare function entitySlug(name: unknown): string;
export declare const GIVEAWAY_KINDS: readonly string[];
export declare const GIVEAWAY_CONDITIONS: readonly string[];
export declare const GIVEAWAY_BLOCKED_CATEGORIES: readonly string[];
export declare const GIVEAWAY_MAX_ACTIVE_PER_USER: number;
export declare const GIVEAWAY_MAX_CLAIMS_PER_MONTH: number;
export declare const GIVEAWAY_RELIST_BLOCK_DAYS: number;
export interface GiveawayFields {
  kind: string; condition: string; pickup_only: boolean;
  no_resale_pledge: true; state: string;
}
export declare function validateGiveaway(
  raw: unknown, category: unknown, title?: string, description?: string,
): { ok: true; fields: GiveawayFields } | { ok: false; code: string };
export declare function giveawayPublicBlock(
  row: Record<string, unknown>,
): Record<string, unknown> | null;
export declare function normalizeTitle(text: unknown): string;
export declare function relistBlocked(
  newTitle: unknown, claimedTitles: unknown,
): boolean;
export declare function meetingPointsPayload(
  countryCode: string,
): Record<string, unknown>;
export declare function inspectionTemplate(
  category: unknown,
): Record<string, unknown>;
export declare const CHECKLIST_CATEGORIES: readonly string[];
