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


// Exact decimal half-up at the ISO scale. Math.round(n * 10 ** exp)
// misrounds typed prices whose binary float sits below the half:
// 1.005 SAR -> 100 (not 101), 1.015 SAR -> 101 (not 102). Parsing
// the decimal text with BigInt keeps web/mobile/server identical.
function decimalMinor(text, exp) {
  const m = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);
  if (!m) return null;
  const digits = (m[2] + (m[3] || "")).replace(/^0+(?=\d)/, "");
  const scale = exp - (m[3] || "").length + Number(m[4] || 0);
  let q;
  if (scale >= 0) {
    q = BigInt(digits) * 10n ** BigInt(scale);
  } else {
    const divisor = 10n ** BigInt(-scale);
    q = BigInt(digits) / divisor;
    const rem = BigInt(digits) % divisor;
    // Ties go up for positive, toward +Infinity for negative
    // (the Math.round direction callers already relied on).
    if (m[1] === "-" ? rem * 2n > divisor : rem * 2n >= divisor) q += 1n;
  }
  return Number(m[1] === "-" ? -q : q);
}

export function majorToMinor(major, codeOrCountry) {
  const exp = currencyExponent(codeOrCountry);
  const n = typeof major === "number" ? major : Number(major);
  if (exp === null || !Number.isFinite(n)) return null;
  const text = typeof major === "string" && major.trim() !== ""
    ? major.trim() : String(n);
  return decimalMinor(text, exp) ?? Math.round(n * 10 ** exp);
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
