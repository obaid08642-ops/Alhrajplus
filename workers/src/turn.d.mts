import type { IceServer } from './chat.d.mts';

export declare const TURN_TTL_SECONDS: number;
export declare const TURN_CACHE_MS: number;
export declare const TURN_MONTHLY_EGRESS_LIMIT_GB: number;
export declare const TURN_USAGE_CACHE_MS: number;

export interface IceResolution {
  iceServers: IceServer[];
  turn_configured: boolean;
  source: 'cloudflare' | 'static' | 'stun_only';
  expires_at: number | null;
  ttl_seconds: number | null;
  note: string | null;
  turn_usage_bytes: number | null;
  turn_limit_bytes: number | null;
  error: 'turn_credentials_unavailable'
    | 'turn_monthly_limit_reached'
    | 'turn_usage_guard_unavailable'
    | null;
}

export declare function sanitizeIceServers(input: unknown): {
  iceServers: IceServer[];
  turn_configured: boolean;
};

export declare function turnEgressLimitBytes(env: unknown): number | null;

export declare function turnUsagePeriod(
  nowMs: number,
  startDayRaw: unknown,
): { from: string; to: string };

export declare function createIceResolver(deps?: {
  fetchImpl?: typeof fetch;
  now?: () => number;
}): {
  resolve: (env: unknown) => Promise<IceResolution>;
  guardStatus: (env: unknown) => Promise<TurnGuardStatus>;
};

export interface TurnGuardStatus {
  guard_state: 'inactive' | 'ok' | 'exceeded' | 'unavailable';
  usage_bytes: number | null;
  limit_bytes: number | null;
  dynamic_configured: boolean;
  account_id_set: boolean;
  analytics_token_set: boolean;
}

export declare function turnGuardStatus(
  env: unknown,
): Promise<TurnGuardStatus>;

export declare function resolveIceServers(env: unknown): Promise<IceResolution>;
