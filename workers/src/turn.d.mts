import type { IceServer } from './chat.d.mts';

export declare const TURN_TTL_SECONDS: number;
export declare const TURN_CACHE_MS: number;

export interface IceResolution {
  iceServers: IceServer[];
  turn_configured: boolean;
  source: 'cloudflare' | 'static' | 'stun_only';
  expires_at: number | null;
  ttl_seconds: number | null;
  error: 'turn_credentials_unavailable' | null;
}

export declare function sanitizeIceServers(input: unknown): {
  iceServers: IceServer[];
  turn_configured: boolean;
};

export declare function createIceResolver(deps?: {
  fetchImpl?: typeof fetch;
  now?: () => number;
}): {
  resolve: (env: unknown) => Promise<IceResolution>;
};

export declare function resolveIceServers(env: unknown): Promise<IceResolution>;
