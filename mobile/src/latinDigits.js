const OTHER_DIGIT_ZEROES = [
  0x0966, 0x09e6, 0x0a66, 0x0ae6, 0x0b66, 0x0be6, 0x0c66, 0x0ce6,
  0x0d66, 0x0e50, 0x0ed0, 0x0f20, 0x1040, 0x17e0, 0x1810,
];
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
  return String(value).replace(
    /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u066a-\u066c\u0660-\u0669\u06f0-\u06f9\uff10-\uff19\u0966-\u096f\u09e6-\u09ef\u0a66-\u0a6f\u0ae6-\u0aef\u0b66-\u0b6f\u0be6-\u0bef\u0c66-\u0c6f\u0ce6-\u0cef\u0d66-\u0d6f\u0e50-\u0e59\u0ed0-\u0ed9\u0f20-\u0f29\u1040-\u1049\u17e0-\u17e9\u1810-\u1819]/g,
    (digit) => {
      const code = digit.charCodeAt(0);
      if (code === 0x066a) return "%";
      if (code === 0x066b) return ".";
      if (code === 0x066c) return ",";
      const arabicIndex = EASTERN_ARABIC_DIGITS.indexOf(digit);
      if (arabicIndex >= 0) return String(arabicIndex);
      const persianIndex = PERSIAN_DIGITS.indexOf(digit);
      if (persianIndex >= 0) return String(persianIndex);
      if (code >= 0xff10 && code <= 0xff19) return String(code - 0xff10);
      for (const zero of OTHER_DIGIT_ZEROES) {
        if (code >= zero && code <= zero + 9) return String(code - zero);
      }
      return ""; // bidi/zero-width control: never render in a numeric slot
    },
  );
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
    let usableOptions = null;
    try {
      if (options && typeof options === "object" && !Array.isArray(options)) {
        usableOptions = options;
      }
    } catch (_) { usableOptions = null; }
    if (usableOptions) {
      for (const key of DATE_OPTION_KEYS) {
        try {
          const v = usableOptions[key];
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
  patchNumberLocaleMethod(Number.prototype, "toLocaleString");
  try { patchNumberLocaleMethod(BigInt.prototype, "toLocaleString"); } catch (_) {}
  patchGregorianDateLocaleMethod(Date.prototype, "toLocaleString");
  patchGregorianDateLocaleMethod(Date.prototype, "toLocaleDateString");
  patchGregorianDateLocaleMethod(Date.prototype, "toLocaleTimeString");
  // Mark installed only after patching was attempted, so a failure above
  // does not permanently block a later retry.
  try { globalThis.__hpLatinDigitsPolicyInstalled = true; } catch (_) {}
}
