// i18n-data: digit glyph tables, not UI copy.
// Zero code points of the Unicode decimal-digit (Nd) blocks. The old
// table covered only Arabic-Indic, Persian and fullwidth, so a device
// or payload rendering Devanagari/Bengali/Thai/math digits leaked
// non-Latin glyphs straight through the "Latin 0-9" guarantee.
const DIGIT_ZEROS = [
  0x0030, 0x0660, 0x06f0, 0x07c0, 0x0966, 0x09e6, 0x0a66, 0x0ae6,
  0x0b66, 0x0be6, 0x0c66, 0x0ce6, 0x0d66, 0x0de6, 0x0e50, 0x0ed0,
  0x0f20, 0x1040, 0x1090, 0x17e0, 0x1810, 0x1946, 0x19d0, 0x1a80,
  0x1a90, 0x1b50, 0x1bb0, 0x1c40, 0x1c50, 0xa620, 0xa8d0, 0xa900,
  0xa9d0, 0xa9f0, 0xaa50, 0xabf0, 0xff10, 0x104a0, 0x10d30, 0x11066,
  0x110f0, 0x11136, 0x111d0, 0x112f0, 0x11450, 0x114d0, 0x11650,
  0x116c0, 0x11730, 0x118e0, 0x11950, 0x11c50, 0x11d50, 0x11da0,
  0x11f50, 0x16a60, 0x16ac0, 0x16b50, 0x1d7ce, 0x1d7d8, 0x1d7e2,
  0x1d7ec, 0x1d7f6, 0x1e140, 0x1e2f0, 0x1fbF0,
];
const MAX_BIGINT_MAGNITUDE = 10n ** 10001n;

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
  // Bound a BigInt before String(): converting 10n**10n**6 first and
  // measuring after allocates the huge string the cap exists to stop.
  if (typeof value === "bigint"
      && (value >= MAX_BIGINT_MAGNITUDE || value <= -MAX_BIGINT_MAGNITUDE)) return "";
  const text = typeof value === "string" ? value : String(value);
  if (text.length > MAX_TEXT_CHARS) return "";
  return text
    .replace(/\p{Nd}/gu, (digit) => {
      const cp = digit.codePointAt(0);
      for (const zero of DIGIT_ZEROS) {
        const offset = cp - zero;
        if (offset >= 0 && offset <= 9) return String(offset);
      }
      return digit;
    })
    // Lone surrogates render as replacement glyphs and break later
    // encodeURIComponent on the same slot; drop them.
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "");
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
  // Marker alone is spoofable on the native function; only our own
  // wrapper (marker + wrapper name) counts as already patched.
  if (typeof original !== "function"
      || (readGuarded(original, "__hpLatinDigitsPatched")
          && readGuarded(original, "name") === "patchedNumberLocaleMethod")) return;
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
  // No Array.isArray here: it throws on a revoked Proxy, and an
  // array carrying known option keys is a valid Intl options object.
  if (!options || typeof options !== "object") return out;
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
  if (typeof original !== "function"
      || (readGuarded(original, "__hpGregorianDatePatched")
          && readGuarded(original, "name") === "patchedGregorianDateLocaleMethod")) return;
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
  if (installed) return;
  installed = true;
  // The global flag is advisory only: another bundle (or a spoofed
  // flag) setting it must not leave this copy's prototypes unpatched.
  // The per-method markers make a genuine second install a no-op.
  try { globalThis.__hpLatinDigitsPolicyInstalled = true; } catch (_) {}
  patchNumberLocaleMethod(Number.prototype, "toLocaleString");
  // BigInt locale formatting bypassed the policy entirely:
  // (123456n).toLocaleString("ar-EG") rendered Arabic-Indic digits.
  if (typeof BigInt !== "undefined") {
    patchNumberLocaleMethod(BigInt.prototype, "toLocaleString");
  }
  patchGregorianDateLocaleMethod(Date.prototype, "toLocaleString");
  patchGregorianDateLocaleMethod(Date.prototype, "toLocaleDateString");
  patchGregorianDateLocaleMethod(Date.prototype, "toLocaleTimeString");
}
