// S17 ISO 4217 minor-unit exponents (mobile mirror of web
// lib/currency.js and workers currency.mjs). KWD/BHD/OMR have
// THREE decimal places; a hardcoded x100 misprices them 10x.
const COUNTRY_CURRENCY = {
  SA: "SAR", AE: "AED", KW: "KWD", QA: "QAR",
  BH: "BHD", OM: "OMR", EG: "EGP",
};
const THREE_DIGIT = new Set(["KWD", "BHD", "OMR", "JOD", "IQD", "LYD", "TND"]);
const ZERO_DIGIT = new Set([
  "JPY", "KRW", "VND", "CLP", "ISK", "UGX", "XAF", "XOF", "XPF",
]);

export function currencyExponent(codeOrCountry) {
  const raw = typeof codeOrCountry === "string"
    ? codeOrCountry.trim().toUpperCase() : "";
  const code = /^[A-Z]{3}$/.test(raw) ? raw : COUNTRY_CURRENCY[raw];
  if (!code) return null;
  if (THREE_DIGIT.has(code)) return 3;
  if (ZERO_DIGIT.has(code)) return 0;
  return 2;
}

export function majorToMinor(major, codeOrCountry) {
  const exp = currencyExponent(codeOrCountry);
  const n = typeof major === "number" ? major : Number(major);
  if (exp === null || !Number.isFinite(n)) return null;
  return Math.round(n * 10 ** exp);
}

export function minorToMajor(minor, codeOrCountry) {
  const exp = currencyExponent(codeOrCountry);
  if (exp === null || typeof minor !== "number"
      || !Number.isFinite(minor)) return null;
  return minor / 10 ** exp;
}

export function formatMajor(major, codeOrCountry) {
  const exp = currencyExponent(codeOrCountry) ?? 2;
  const n = typeof major === "number" ? major : Number(major);
  if (!Number.isFinite(n)) return "";
  return n.toLocaleString("en-US", {
    minimumFractionDigits: 0, maximumFractionDigits: exp,
  });
}
