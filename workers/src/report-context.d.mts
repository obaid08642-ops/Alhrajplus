export declare function maskSnapshotText(
  value: unknown, max: number): string;
export declare function sanitizeReportContext(
  raw: unknown): Record<string, unknown> | null;
export declare function reportContextJson(
  raw: unknown, now?: number): string | null;
export declare function parseReportContext(
  stored: unknown): Record<string, unknown> | null;
