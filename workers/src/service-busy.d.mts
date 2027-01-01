export declare const SERVICE_BUSY_CODE: string;
export declare const SERVICE_BUSY_RETRY_AFTER_SECONDS: number;
export declare const SERVICE_BUSY_MESSAGE_AR: string;
export declare const SERVICE_BUSY_MESSAGE_EN: string;
export declare function isDbUnavailableError(err: unknown): boolean;
export declare function serviceBusyResponse(
  extra?: Record<string, unknown>,
): Response;
