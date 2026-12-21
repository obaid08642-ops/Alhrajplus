const EASTERN_ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

export function toLatinDigits(value) {
  // Presentation helper for text/numbers only: booleans/objects must not
  // render as "true"/"[object Object]" in numeric UI slots.
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint") return "";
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
  const original = prototype?.[method];
  if (typeof original !== "function" || original.__hpLatinDigitsPatched) return;
  const wrapped = function patchedNumberLocaleMethod(...args) {
    return toLatinDigits(original.apply(this, args));
  };
  Object.defineProperty(wrapped, "__hpLatinDigitsPatched", { value: true });
  try {
    Object.defineProperty(prototype, method, { configurable: true, writable: true, value: wrapped });
  } catch (_) {}
}

function patchGregorianDateLocaleMethod(prototype, method) {
  const original = prototype?.[method];
  if (typeof original !== "function" || original.__hpGregorianDatePatched) return;
  const wrapped = function patchedGregorianDateLocaleMethod(_locales, options) {
    const safeOptions = options && typeof options === "object" ? options : {};
    const formatted = original.call(this, deviceLocale(), {
      ...safeOptions,
      calendar: "gregory",
      numberingSystem: "latn",
    });
    return toLatinDigits(formatted);
  };
  Object.defineProperty(wrapped, "__hpGregorianDatePatched", { value: true });
  try {
    Object.defineProperty(prototype, method, { configurable: true, writable: true, value: wrapped });
  } catch (_) {}
}

/** Installs before the navigation tree mounts and covers legacy formatters too. */
export function installLatinDigitsPolicy() {
  if (globalThis.__hpLatinDigitsPolicyInstalled) return;
  globalThis.__hpLatinDigitsPolicyInstalled = true;
  patchNumberLocaleMethod(Number.prototype, "toLocaleString");
  patchGregorianDateLocaleMethod(Date.prototype, "toLocaleString");
  patchGregorianDateLocaleMethod(Date.prototype, "toLocaleDateString");
  patchGregorianDateLocaleMethod(Date.prototype, "toLocaleTimeString");
}
