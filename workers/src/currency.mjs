// ISO 4217 minor-unit exponents (S17). price_minor and every
// *_minor column store TRUE ISO minor units: KWD/BHD/OMR have
// three fraction digits (1.234 KWD = 1234 minor), SAR/AED/QAR/EGP
// two. Migration 0062 scaled pre-S17 centi-unit rows in KW/BH/OM
// by x10 so stored values match this contract. Every major<->minor
// conversion must go through here with the record's own currency
// (or its country, which determines the currency); a bare /100 or
// *100 is a bug for three-digit currencies.
const THREE_DIGIT = new Set(['KWD', 'BHD', 'OMR', 'JOD', 'IQD', 'LYD', 'TND']);
const ZERO_DIGIT = new Set([
  'JPY', 'KRW', 'VND', 'CLP', 'ISK', 'UGX', 'XAF', 'XOF', 'XPF',
]);

export const COUNTRY_CURRENCY = Object.freeze({
  SA: 'SAR', AE: 'AED', KW: 'KWD', QA: 'QAR',
  BH: 'BHD', OM: 'OMR', EG: 'EGP',
});

function cleanCode(raw) {
  return typeof raw === 'string' && /^[A-Za-z]{3}$/.test(raw.trim())
    ? raw.trim().toUpperCase() : null;
}

/** ISO exponent for a currency code; unknown/malformed -> 2 only
 *  when the code is a plausible ISO code, else null (fail closed:
 *  callers must not invent a scale for a currency they cannot name). */
export function currencyExponent(raw) {
  const code = cleanCode(raw);
  if (code === null) return null;
  if (THREE_DIGIT.has(code)) return 3;
  if (ZERO_DIGIT.has(code)) return 0;
  return 2;
}

export function currencyForCountry(country) {
  return typeof country === 'string' &&
    Object.prototype.hasOwnProperty.call(COUNTRY_CURRENCY, country)
    ? COUNTRY_CURRENCY[country] : null;
}

/** Exponent resolved from a currency code or, failing that, a
 *  supported country code. Null when neither names a currency. */
export function exponentFor(currencyOrCountry) {
  const byCurrency = currencyExponent(currencyOrCountry);
  if (byCurrency !== null) return byCurrency;
  const byCountry = currencyForCountry(currencyOrCountry);
  return byCountry === null ? null : currencyExponent(byCountry);
}

export function minorToMajor(minor, currencyOrCountry) {
  const exp = exponentFor(currencyOrCountry);
  if (exp === null || typeof minor !== 'number' ||
      !Number.isFinite(minor) || minor < 0) return null;
  return minor / (10 ** exp);
}


// Exact decimal half-up at the ISO scale (web/mobile mirror):
// Math.round(1.005 * 100) is 100, not the documented half-up 101,
// because the binary float sits below the half.
function decimalMinor(text, exp) {
  const m = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);
  if (!m) return null;
  const digits = (m[2] + (m[3] || '')).replace(/^0+(?=\d)/, '');
  const scale = exp - (m[3] || '').length + Number(m[4] || 0);
  let q;
  if (scale >= 0) {
    q = BigInt(digits) * 10n ** BigInt(scale);
  } else {
    const divisor = 10n ** BigInt(-scale);
    q = BigInt(digits) / divisor;
    const rem = BigInt(digits) % divisor;
    if (rem * 2n >= divisor) q += 1n;
  }
  return Number(m[1] === '-' ? -q : q);
}

/** Major (float) -> integer minor, rounding half up at the ISO
 *  scale. Null for non-finite/negative/unnamed-currency input. */
export function majorToMinor(major, currencyOrCountry) {
  const exp = exponentFor(currencyOrCountry);
  if (exp === null || typeof major !== 'number' ||
      !Number.isFinite(major) || major < 0) return null;
  const minor = decimalMinor(String(major), exp) ??
    Math.round(major * (10 ** exp));
  return Number.isSafeInteger(minor) ? minor : null;
}

/** Display string at exactly the ISO scale, trailing zeros trimmed
 *  (1234 KWD minor -> "1.234", 1200 -> "1.200", 1000 -> "1"). */
export function formatMinor(minor, currencyOrCountry) {
  const exp = exponentFor(currencyOrCountry);
  if (exp === null || !Number.isInteger(minor) || minor < 0) return '';
  if (exp === 0) return String(minor);
  const scale = 10 ** exp;
  const whole = Math.trunc(minor / scale);
  const frac = String(minor % scale).padStart(exp, '0');
  // Preserve the pre-S17 display law generalized to ISO scale:
  // whole amounts print bare, fractional amounts print at exactly
  // the currency exponent (10.50 EGP, 1.200 KWD).
  return minor % scale === 0 ? String(whole) : `${whole}.${frac}`;
}
