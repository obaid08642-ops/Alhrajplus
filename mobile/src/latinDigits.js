const EASTERN_ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

const MAX_LATIN_DIGITS_CHARS = 4096;
const MAX_LATIN_DIGITS_BIGINT = (() => {
  try { return BigInt("1" + "0".repeat(MAX_LATIN_DIGITS_CHARS)); } catch (_) { return null; }
})();

export function toLatinDigits(value) {
  // Presentation helper for text/numbers only: booleans/objects must not
  // render as "true"/"[object Object]" in numeric UI slots.
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint") return "";
  // Fail closed on oversized/non-finite input instead of scanning or
  // stringifying an unbounded value into a numeric UI slot.
  if (typeof value === "string" && value.length > MAX_LATIN_DIGITS_CHARS) return "";
  if (typeof value === "number" && !Number.isFinite(value)) return "";
  if (typeof value === "bigint" && MAX_LATIN_DIGITS_BIGINT !== null && (value >= MAX_LATIN_DIGITS_BIGINT || value <= -MAX_LATIN_DIGITS_BIGINT)) return "";
  return String(value).replace(/[\u0660-\u0669\u06f0-\u06f9\uff10-\uff19]/g, (digit) => {
    const arabicIndex = EASTERN_ARABIC_DIGITS.indexOf(digit);
    if (arabicIndex >= 0) return String(arabicIndex);
    const persianIndex = PERSIAN_DIGITS.indexOf(digit);
    if (persianIndex >= 0) return String(persianIndex);
    return String(digit.charCodeAt(0) - 0xFF10);
  });
}

function deviceLocale() {
  try {
    return Intl?.DateTimeFormat?.().resolvedOptions?.().locale || undefined;
  } catch (_) {
    return undefined;
  }
}

function patchNumberLocaleMethod(prototype, method) {
  let original;
  try {
    original = prototype?.[method];
    if (typeof original !== "function" || original.__hpLatinDigitsPatched) return;
  } catch (_) { return; }
  const wrapped = function patchedNumberLocaleMethod(...args) {
    return toLatinDigits(original.apply(this, args));
  };
  Object.defineProperty(wrapped, "__hpLatinDigitsPatched", { value: true });
  try {
    Object.defineProperty(prototype, method, { configurable: true, writable: true, value: wrapped });
  } catch (_) {}
}

const DATE_OPTION_KEYS = [
  "weekday", "era", "year", "month", "day", "hour", "minute", "second",
  "hourCycle", "hour12", "timeZone", "timeZoneName", "formatMatcher",
  "dateStyle", "timeStyle", "dayPeriod", "fractionalSecondDigits",
];

function patchGregorianDateLocaleMethod(prototype, method) {
  let original;
  try {
    original = prototype?.[method];
    if (typeof original !== "function" || original.__hpGregorianDatePatched) return;
  } catch (_) { return; }
  const wrapped = function patchedGregorianDateLocaleMethod(_locales, options) {
    // Copy only known Intl keys, each read guarded: a throwing getter or a
    // huge options object must not crash or stall every date render.
    const safeOptions = {};
    if (options && typeof options === "object" && !Array.isArray(options)) {
      for (const key of DATE_OPTION_KEYS) {
        try {
          const v = options[key];
          if (v !== undefined) safeOptions[key] = v;
        } catch (_) {}
      }
    }
    let formatted;
    try {
      formatted = original.call(this, deviceLocale(), {
        ...safeOptions,
        calendar: "gregory",
        numberingSystem: "latn",
      });
    } catch (_) {
      formatted = original.call(this, deviceLocale(), {
        calendar: "gregory",
        numberingSystem: "latn",
      });
    }
    return toLatinDigits(formatted);
  };
  Object.defineProperty(wrapped, "__hpGregorianDatePatched", { value: true });
  try {
    Object.defineProperty(prototype, method, { configurable: true, writable: true, value: wrapped });
  } catch (_) {}
}

/** Installs before the navigation tree mounts and covers legacy formatters too. */
export function installLatinDigitsPolicy() {
  try {
    if (globalThis.__hpLatinDigitsPolicyInstalled) return;
  } catch (_) {}
  patchNumberLocaleMethod(Number.prototype, "toLocaleString");
  patchGregorianDateLocaleMethod(Date.prototype, "toLocaleString");
  patchGregorianDateLocaleMethod(Date.prototype, "toLocaleDateString");
  patchGregorianDateLocaleMethod(Date.prototype, "toLocaleTimeString");
  // Mark installed only after patching was attempted, so a failure above
  // does not permanently block a later retry.
  try { globalThis.__hpLatinDigitsPolicyInstalled = true; } catch (_) {}
}
