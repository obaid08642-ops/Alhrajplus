// Type declarations for src/account-erasure.mjs.
export declare const ERASURE_GRACE_MS: number;
export declare const ERASURE_SWEEP_LIMIT: number;
export interface ErasureEligibility {
  ok: boolean;
  code?: string;
  eligible_at?: number;
}
export declare function erasureEligibility(
  user: unknown, nowMs: number, force?: boolean,
): ErasureEligibility;
export interface EraseAccountInput {
  userId: string;
  country?: string | null;
  nowMs?: number;
  force?: boolean;
  actorId?: string | null;
  actorKind?: 'admin' | 'cron';
}
export interface EraseAccountResult {
  ok: boolean;
  code?: string;
  erased?: boolean;
  user_id?: string;
  country_code?: string;
  media_keys?: number;
  deleted_rows?: number;
  scrubbed_rows?: number;
  eligible_at?: number;
}
export declare function eraseAccount(
  db: unknown, bucket: unknown, input: EraseAccountInput,
): Promise<EraseAccountResult>;
export interface PendingErasure {
  id: string;
  country_code: string;
  role: string;
  deleted_at: number;
  eligible_at: number;
  eligible: boolean;
}
export declare function listPendingErasures(
  db: unknown, country: string, nowMs?: number, limit?: number,
): Promise<PendingErasure[]>;
export interface ErasureSweepSummary {
  due: number;
  erased: number;
  failed: number;
  skipped: number;
  error?: string;
}
export declare function runAccountErasureSweep(
  db: unknown, bucket: unknown, nowMs?: number, limit?: number,
): Promise<ErasureSweepSummary>;
