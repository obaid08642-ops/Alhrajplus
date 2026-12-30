// Type declarations for the Phase 2 search-expansion module
// (src/search-expand.mjs): search_synonyms wiring, Arabic light
// stemming, FTS5-safe MATCH construction.
export declare const MAX_QUERY_TOKENS: number;
export declare const MAX_EXPANSIONS_PER_TOKEN: number;
export declare const MAX_SYNONYM_PHRASE_WORDS: number;

export type SynonymMap = Map<string, string[]>;
export interface SynonymRow {
  country_code?: string | null;
  term_norm?: string | null;
  expansion_norm?: string | null;
  term?: string | null;
  expansion?: string | null;
}
export interface ExpandOptions {
  country?: unknown;
  synonyms?: SynonymMap | undefined;
  prefixLast?: boolean;
}
/** Minimal D1-shaped handle loadSynonymMap needs (a real D1Database
 *  satisfies this structurally; rows are validated at runtime). */
export interface SynonymDb {
  prepare(sql: string): {
    bind(...values: never[]): {
      all(): Promise<{ results?: unknown[] } | unknown[]>;
    };
  };
}

export declare function stemArabicToken(raw: unknown): string;
export declare function stemVariants(raw: unknown): string[];
export declare function buildSynonymMap(
  rows: SynonymRow[] | unknown,
  country: unknown,
): SynonymMap;
export declare function defaultSynonymMap(country: unknown): SynonymMap;
export declare function mergeSynonymMaps(...maps: SynonymMap[]): SynonymMap;
export declare function loadSynonymMap(
  db: SynonymDb | null | undefined,
  country: unknown,
  options?: { includeDefaults?: boolean },
): Promise<SynonymMap>;
export declare function expandToken(raw: unknown, options?: ExpandOptions): string[];
export declare function expandQueryTerms(
  query: unknown,
  options?: ExpandOptions,
): { token: string; alternatives: string[] }[];
export declare function escapeFtsTerm(term: unknown): string;
export declare function expandedFtsQuery(
  query: unknown,
  options?: ExpandOptions,
): string | null;
export declare function editDistance(
  a: unknown, b: unknown, maxDistance?: number,
): number;
export declare function fuzzyCandidates(
  token: unknown,
  vocabulary: Iterable<string | { term?: unknown; doc?: unknown }> | null | undefined,
  limit?: number,
): { term: string; distance: number; doc: number }[];
