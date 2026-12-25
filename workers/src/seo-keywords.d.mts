export interface ListingAttr { key: string; value: string }
export interface KeywordInput {
  title?: unknown; description?: unknown; condition?: unknown;
  categoryNameAr?: unknown; categoryNameEn?: unknown;
  categoryAr?: unknown; categoryEn?: unknown;
  cityNameAr?: unknown; cityNameEn?: unknown;
  cityAr?: unknown; cityEn?: unknown;
  attrs?: unknown; attrsJson?: unknown; attrs_json?: unknown;
}
export interface KeywordResult {
  ar: string[]; en: string[]; attrs: ListingAttr[];
  seoTitleAr: string; seoTitleEn: string; metaDescriptionAr: string;
  openingAr: string; openingEn: string;
  openingPhrases: { ar: string[]; en: string[] };
  expandedAr: string[]; expandedEn: string[];
  metaKeywords: string; searchBlob: string;
}
export declare const CONCEPTS: [string, string][];
export declare function normalizeArabic(text: unknown): string;
export declare function tokenize(text: unknown): string[];
export declare function cleanAttrs(raw: unknown): ListingAttr[];
export declare function extractKeywords(input?: KeywordInput): KeywordResult;
