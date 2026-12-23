const EASTERN_ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

/**
 * Keeps Arabic UI copy while guaranteeing that rendered numeric glyphs remain
 * Latin 0-9. This is presentation-only: numeric values and locale-specific
 * punctuation stay unchanged.
 */
// Numeric/date presentation slots are short; a huge string is malformed
// input, not copy to scan unboundedly on every render.
const MAX_TEXT_CHARS = 10000;
const DATE_OPTION_KEYS = [
  "weekday", "era", "year", "month", "day", "hour", "minute", "second",
  "timeZoneName", "formatMatcher", "hour12", "hourCycle", "timeZone",
  "dayPeriod", "dateStyle", "timeStyle", "fractionalSecondDigits",
];

export function toLatinDigits(value) {
  // Presentation helper for text/numbers only: booleans/objects must not
  // render as "true"/"[object Object]" in numeric UI slots, and a
  // non-finite number must not render as "NaN"/"Infinity" either.
  if (typeof value === "number" && !Number.isFinite(value)) return "";
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint") return "";
  const text = typeof value === "string" ? value : String(value);
  if (text.length > MAX_TEXT_CHARS) return "";
  return text.replace(/[\u0660-\u0669\u06f0-\u06f9\uff10-\uff19]/g, (digit) => {
    const arabicIndex = EASTERN_ARABIC_DIGITS.indexOf(digit);
    if (arabicIndex >= 0) return String(arabicIndex);
    const persianIndex = PERSIAN_DIGITS.indexOf(digit);
    if (persianIndex >= 0) return String(persianIndex);
    return String(digit.charCodeAt(0) - 0xFF10);
  });
}

function deviceLocale() {
  try {
    const locale = Intl?.DateTimeFormat?.().resolvedOptions?.().locale;
    return typeof locale === "string" && locale.length <= 64 ? locale : undefined;
  } catch (_) {
    return undefined;
  }
}

function readGuarded(object, key) {
  try { return object?.[key]; } catch (_) { return undefined; }
}

function patchNumberLocaleMethod(prototype, method) {
  const original = readGuarded(prototype, method);
  if (typeof original !== "function" || readGuarded(original, "__hpLatinDigitsPatched")) return;
  const wrapped = function patchedNumberLocaleMethod(...args) {
    return toLatinDigits(original.apply(this, args));
  };
  try {
    Object.defineProperty(wrapped, "__hpLatinDigitsPatched", { value: true });
    Object.defineProperty(prototype, method, { configurable: true, writable: true, value: wrapped });
  } catch (_) {
    // A locked runtime simply retains its native formatting; explicit helpers
    // can still use toLatinDigits at individual call sites.
  }
}

// Copy only known Intl date options, one guarded read each: spreading a
// caller object would run every getter (a throwing one crashed date
// formatting) and scan an unbounded key set.
function safeDateOptions(options) {
  const out = {};
  if (!options || typeof options !== "object" || Array.isArray(options)) return out;
  for (const key of DATE_OPTION_KEYS) {
    const value = readGuarded(options, key);
    if (typeof value === "string" && value.length <= 64) out[key] = value;
    else if (typeof value === "boolean") out[key] = value;
    else if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
  }
  return out;
}

function patchGregorianDateLocaleMethod(prototype, method) {
  const original = readGuarded(prototype, method);
  if (typeof original !== "function" || readGuarded(original, "__hpGregorianDatePatched")) return;
  const wrapped = function patchedGregorianDateLocaleMethod(_locales, options) {
    // Keep the device's ordering and punctuation, but always use Gregorian dates
    // and Latin digits. This avoids Hijri output even on an Arabic device whose
    // system calendar is set to Islamic.
    const formatted = original.call(this, deviceLocale(), {
      ...safeDateOptions(options),
      calendar: "gregory",
      numberingSystem: "latn",
    });
    return toLatinDigits(formatted);
  };
  try {
    Object.defineProperty(wrapped, "__hpGregorianDatePatched", { value: true });
    Object.defineProperty(prototype, method, { configurable: true, writable: true, value: wrapped });
  } catch (_) {
    // A locked runtime simply retains its native formatting.
  }
}

let installed = false;

/** Installs once before the app renders, covering all existing locale callers. */
export function installLatinDigitsPolicy() {
  if (installed || readGuarded(globalThis, "__hpLatinDigitsPolicyInstalled")) {
    installed = true;
    return;
  }
  installed = true;
  try { globalThis.__hpLatinDigitsPolicyInstalled = true; } catch (_) {}
  patchNumberLocaleMethod(Number.prototype, "toLocaleString");
  patchGregorianDateLocaleMethod(Date.prototype, "toLocaleString");
  patchGregorianDateLocaleMethod(Date.prototype, "toLocaleDateString");
  patchGregorianDateLocaleMethod(Date.prototype, "toLocaleTimeString");
}
