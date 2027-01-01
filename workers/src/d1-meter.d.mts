// Type declarations for src/d1-meter.mjs (D1 usage meter).
export interface D1MeterSnapshot {
  statements: number;
  rows_read: number;
  rows_written: number;
  unmetered: number;
}
export interface D1Meter {
  record(result: unknown): void;
  recordUnmetered(): void;
  snapshot(): D1MeterSnapshot;
}
export declare function createD1Meter(): D1Meter;
export declare function wrapD1<T>(db: T, meter: D1Meter): T;
