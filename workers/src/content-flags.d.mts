export declare const DETERMINISTIC_FLAGS: readonly string[];
export declare const DEFAULT_BANNED_WORDS: readonly string[];
export declare function foldContentText(
  text: unknown, squeeze?: boolean): string;
export declare function detectContentFlags(
  text: unknown, extraWords?: string[]): string[];
export declare function detectListingContentFlags(
  input: { title?: unknown; description?: unknown },
  extraWords?: string[]): string[];
export declare function loadCountryBannedWords(
  db: unknown, country: unknown,
): Promise<{ words: string[]; checked: boolean }>;
export declare function scanListingContent(
  db: unknown,
  input: { country?: unknown; title?: unknown;
    description?: unknown },
): Promise<{ flags: string[]; checked: boolean }>;
export declare function scanTextContent(
  db: unknown, country: unknown, text: unknown,
): Promise<{ flags: string[]; checked: boolean }>;
export declare function isDeterministicContentFlag(
  flag: unknown): boolean;
export declare function sanitizeStoredFlags(
  flagsJson: unknown): string[] | null;
export declare function mergeStoredFlags(
  existingJson: unknown, added: unknown): string[];
export declare function persistContentFlags(
  db: unknown,
  input: { id?: unknown; country?: unknown; flags?: unknown;
    checked?: unknown },
): Promise<boolean>;
