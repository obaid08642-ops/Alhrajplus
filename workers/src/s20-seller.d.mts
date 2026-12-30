export declare function wilsonInterval(
  successes: number, trials: number,
): {
  rate: number; ci_low: number; ci_high: number; sample: number;
  confidence: string; small_sample: boolean;
} | null;
export declare const FUNNEL_STAGES: string[];
export declare function funnelConversion(counts: Record<string, number>): {
  stages: Array<{ key: string; count: number }>;
  steps: Array<Record<string, unknown>>;
  overall_impression_to_deal: Record<string, unknown> | null;
};
export declare function comparePeriods(
  current: Record<string, number>, previous: Record<string, number>,
): Array<Record<string, unknown>>;
export declare function listingQuality(row: Record<string, unknown>): {
  score: number; grade: string; tips: string[]; basis: string;
};
export declare const QUALITY_TIP_AR: Record<string, string>;
export declare const TEAM_ROLES: string[];
export declare function teamCan(role: string, action: string): boolean;
export declare const LEAD_KINDS: string[];
export declare const LEAD_STATUSES: string[];
export declare function mergeLeads(
  leads: Array<Record<string, unknown>>, limit?: number,
): Array<Record<string, unknown>>;
export declare const BULK_RENEW_CAP: number;
export declare function bulkRenewPlan(
  rows: Array<Record<string, unknown>>, nowMs: number, cap?: number,
): {
  planned: Array<{ id: string; new_sort_at: number }>;
  skipped: Array<Record<string, unknown>>;
  cap: number;
};
