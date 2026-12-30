// Type declarations for currency.mjs (S17 ISO 4217 minor units).
export declare const COUNTRY_CURRENCY: Readonly<Record<string, string>>;
export declare function currencyExponent(raw: unknown): number | null;
export declare function currencyForCountry(country: unknown): string | null;
export declare function exponentFor(currencyOrCountry: unknown): number | null;
export declare function minorToMajor(
  minor: unknown, currencyOrCountry: unknown): number | null;
export declare function majorToMinor(
  major: unknown, currencyOrCountry: unknown): number | null;
export declare function formatMinor(
  minor: unknown, currencyOrCountry: unknown): string;
