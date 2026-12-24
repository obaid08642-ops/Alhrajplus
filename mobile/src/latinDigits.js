// Zero code point of every decimal numbering system Intl can emit
// (arab/arabext/fullwide handled in the replacer below), plus the
// mathematical digit blocks. The old list covered only 15 systems,
// so e.g. Javanese (nu-java), Adlam (nu-adlm), NKo (nu-nkoo) and
// Balinese (nu-bali) digits survived the Latin-digits policy intact
// in both toLatinDigits and patched Number#toLocaleString output.
const OTHER_DIGIT_ZEROES = [
  0x07c0, 0x0966, 0x09e6, 0x0a66, 0x0ae6, 0x0b66, 0x0be6, 0x0c66,
  0x0ce6, 0x0d66, 0x0de6, 0x0e50, 0x0ed0, 0x0f20, 0x1040, 0x1090,
  0x17e0, 0x1810, 0x1946, 0x19d0, 0x1a80, 0x1a90, 0x1b50, 0x1bb0,
  0x1c40, 0x1c50, 0xa620, 0xa8d0, 0xa900, 0xa9d0, 0xaa50, 0xabf0,
  0x104a0, 0x10d30, 0x11066, 0x110f0, 0x11136, 0x111d0, 0x112f0,
  0x114d0, 0x11650, 0x116c0, 0x11730, 0x118e0, 0x11c50, 0x11d50,
  0x11da0, 0x16a60, 0x16b50, 0x1d7ce, 0x1d7d8, 0x1d7e2, 0x1d7ec,
  0x1d7f6, 0x1e140, 0x1e2f0, 0x1e950,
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
    /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u2212\u066a-\u066c\u0660-\u0669\u06f0-\u06f9\uff05\uff0c\uff0e\uff10-\uff19\u07c0-\u07c9\u0966-\u096f\u09e6-\u09ef\u0a66-\u0a6f\u0ae6-\u0aef\u0b66-\u0b6f\u0be6-\u0bef\u0c66-\u0c6f\u0ce6-\u0cef\u0d66-\u0d6f\u0de6-\u0def\u0e50-\u0e59\u0ed0-\u0ed9\u0f20-\u0f29\u1040-\u1049\u1090-\u1099\u17e0-\u17e9\u1810-\u1819\u1946-\u194f\u19d0-\u19d9\u1a80-\u1a89\u1a90-\u1a99\u1b50-\u1b59\u1bb0-\u1bb9\u1c40-\u1c49\u1c50-\u1c59\ua620-\ua629\ua8d0-\ua8d9\ua900-\ua909\ua9d0-\ua9d9\uaa50-\uaa59\uabf0-\uabf9\u{104a0}-\u{104a9}\u{10d30}-\u{10d39}\u{11066}-\u{1106f}\u{110f0}-\u{110f9}\u{11136}-\u{1113f}\u{111d0}-\u{111d9}\u{112f0}-\u{112f9}\u{114d0}-\u{114d9}\u{11650}-\u{11659}\u{116c0}-\u{116c9}\u{11730}-\u{11739}\u{118e0}-\u{118e9}\u{11c50}-\u{11c59}\u{11d50}-\u{11d59}\u{11da0}-\u{11da9}\u{16a60}-\u{16a69}\u{16b50}-\u{16b59}\u{1d7ce}-\u{1d7ff}\u{1e140}-\u{1e149}\u{1e2f0}-\u{1e2f9}\u{1e950}-\u{1e959}]/gu,
    (digit) => {
      const code = digit.codePointAt(0);
      if (code === 0x066a || code === 0xff05) return "%";
      if (code === 0x066b || code === 0xff0e) return ".";
      if (code === 0x066c || code === 0xff0c) return ",";
      // Intl emits U+2212 as the minus sign (e.g. fa-IR); a numeric
      // slot must show the ASCII hyphen other locales produce.
      if (code === 0x2212) return "-";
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
    if (typeof original !== "function") return false;
    if (original.__hpLatinDigitsPatched) return true;
  } catch (_) { return false; }
  const wrapped = function patchedNumberLocaleMethod(...args) {
    return toLatinDigits(original.apply(this, args));
  };
  Object.defineProperty(wrapped, "__hpLatinDigitsPatched", { value: true });
  try {
    Object.defineProperty(prototype, method, { configurable: true, writable: true, value: wrapped });
  } catch (_) {}
  try { return prototype?.[method]?.__hpLatinDigitsPatched === true; }
  catch (_) { return false; }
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
    if (typeof original !== "function") return false;
    if (original.__hpGregorianDatePatched) return true;
  } catch (_) { return false; }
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
  try { return prototype?.[method]?.__hpGregorianDatePatched === true; }
  catch (_) { return false; }
}

/** Installs before the navigation tree mounts and covers legacy formatters too. */
export function installLatinDigitsPolicy() {
  const results = [
    patchNumberLocaleMethod(Number.prototype, "toLocaleString"),
  ];
  try { results.push(patchNumberLocaleMethod(BigInt.prototype, "toLocaleString")); }
  catch (_) { results.push(false); }
  results.push(patchGregorianDateLocaleMethod(Date.prototype, "toLocaleString"));
  results.push(patchGregorianDateLocaleMethod(Date.prototype, "toLocaleDateString"));
  results.push(patchGregorianDateLocaleMethod(Date.prototype, "toLocaleTimeString"));
  // Mark installed only when every patch actually landed: a frozen
  // prototype used to leave the flag true while numbers still
  // rendered non-Latin digits, and blocked any honest retry check.
  const installed = results.every(Boolean);
  try { globalThis.__hpLatinDigitsPolicyInstalled = installed; } catch (_) {}
  return installed;
}
