export declare const SITE_CONTROL_KEYS: string[];
export declare function validateSiteControl(
  key: string, value: unknown,
): Record<string, unknown> | null;
export declare function normalizeStoredControl(
  key: string, value: unknown,
): Record<string, unknown> | null;
export declare function readSiteControl(
  db: D1Database, country: string, key: string,
): Promise<Record<string, unknown> | null>;
export declare function readPausedCountries(
  db: D1Database,
): Promise<Set<string>>;
export declare function readWriteGateControls(
  db: D1Database, country: string,
): Promise<{ catalog: Record<string, unknown> | null; paused: Set<string> }>;
export declare function applyCatalogOverrides(
  roots: Array<Record<string, unknown>>, overrides: unknown,
): Array<Record<string, unknown>>;
export declare function moderationNeedsReview(
  settings: unknown,
  seller: {
    created_at?: unknown;
    approved_listings_count?: unknown;
    phone_verified?: unknown;
    trust_score?: unknown;
  },
  nowMs?: number,
): boolean;
export declare const LIFECYCLE_DEFAULTS: {
  lifetimes: Record<string, number>;
  default_lifetime_days: number;
  reminder_days: number;
};
export declare function maskedStatus(
  lifecycle: unknown, country: unknown,
): {
  available: boolean; enabled: boolean;
  provider_configured: boolean; countries: string[];
};
export declare function lifecycleView(
  stored: unknown, country: unknown,
): Record<string, unknown>;
