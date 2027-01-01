// Type declarations for taxonomy-scope.mjs (generated field contract).
export declare const TAXONOMY_SCOPE: Record<string, {
  subcategories: string[];
  fields: Array<Record<string, unknown> & { key: string }>;
}>;
export declare function taxonomyScopeFor(
  categoryKey: string,
): { subcategories: string[]; fields: Array<Record<string, unknown>> } | null;
export declare function applyTaxonomyScope<T extends Record<string, unknown>>(
  fields: T[] | unknown,
  categoryKey: string,
  subcategoryKey?: string,
  country?: string,
): T[];
export declare function fieldBelongsToSubcategory(
  field: unknown,
  subcategoryKey?: string | null,
): boolean;
