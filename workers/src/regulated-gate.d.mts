export declare const REAL_ESTATE_SLUGS: Set<string>;
export declare const LICENCE_ATTR_KEYS: string[];
export declare function declaredLicenceNumber(
  attrs: unknown,
): string | null;
export declare function regulatedGateDecision(input: {
  country?: unknown;
  categorySlug?: unknown;
  parentSlug?: unknown;
  attrs?: unknown;
  env?: Record<string, unknown> | null;
}): {
  blocked: boolean;
  regulated: boolean;
  code: string | null;
  missing: string[];
  licence_declared: boolean;
};
