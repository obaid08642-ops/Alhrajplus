// Type declarations for src/monitoring-alerts.mjs (operational
// monitoring / health alert wiring for scheduled ticks).
export declare const MONITORING_COOLDOWN_SECONDS: number;
export declare function parseSentryDsn(raw: unknown): {
  host: string;
  projectId: string;
  publicKey: string;
} | null;
export declare function monitoringAlertConfig(env: unknown): {
  emailConfigured: boolean;
  sentryConfigured: boolean;
  configured: boolean;
  email: string;
  from: string;
  resendKey: string;
  sentry: { host: string; projectId: string; publicKey: string } | null;
};
export declare function evaluateCronIssues(summary: unknown): string[];
export declare function fingerprintIssues(issues: string[]): string;
export declare function dispatchMonitoringAlert(
  env: unknown,
  summary: unknown,
  deps?: {
    now?: number;
    fetchImpl?: typeof fetch;
    kv?: unknown;
  },
): Promise<{
  status: string;
  issues: string[];
  fingerprint: string;
  channels: { email: boolean; sentry: boolean };
  provider_ids?: { email: string | null; sentry: string | null };
}>;
export declare function monitoringAlertStatus(env: unknown): {
  email_configured: boolean;
  sentry_configured: boolean;
  configured: boolean;
};
export declare function sendMonitoringTestAlert(
  env: unknown,
  deps?: { now?: number; fetchImpl?: typeof fetch },
): Promise<{
  status: string;
  channels: { email: boolean; sentry: boolean };
}>;
