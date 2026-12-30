export declare const BUYING_AGENT_DISCLOSURE: Readonly<Record<string, unknown>>;
export declare function normalizeArabicForMatch(raw: unknown): string;
export declare function parseBuyingIntent(
  rawText: unknown, country: unknown,
): Record<string, unknown>;
export declare function searchParamsFor(
  filters: unknown, country: unknown,
): Record<string, string | number>;
export declare function cleanEditedFilters(
  raw: unknown,
): Record<string, unknown>;
export declare const CAR_CHECKLIST: readonly Record<string, string>[];
export declare const CAR_DECLARED_HISTORY_KEYS: readonly string[];
export declare function carDeclaredHistory(
  attrs: unknown,
): Record<string, unknown>;
export declare const SCREENING_TEMPLATES: readonly Record<string, string>[];
export declare function sectorPanel(
  sector: unknown, country: unknown, env?: Record<string, unknown> | null,
): Record<string, unknown> | null;
export declare function compareListings(
  items: unknown, filters: unknown,
): Record<string, unknown>[];
export declare function draftSellerMessage(
  input: unknown,
): Record<string, unknown>;
