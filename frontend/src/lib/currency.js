// Country-isolated currency labelling (web).
//
// A listing/deal whose payload omits its currency must NEVER inherit
// another country's currency (the old `|| "ر.س"` fallback labelled // i18n-data: currency symbol (data, not UI copy)
// Egyptian/Gulf listings as Saudi riyals). Resolution order:
//   1. an explicit string currency label/code on the record,
//   2. the symbol for the record's own supported country_code,
//   3. "" (omit the label) — unknown stays unknown, never invented.
// Non-string values (object/array/number from a malformed payload)
// are rejected so they can never render as "[object Object]" or crash
// React as an object child.

export const COUNTRY_CURRENCY = Object.freeze({
    SA: { code: "SAR", symbol: "ر.س" }, // i18n-data: currency symbol
    AE: { code: "AED", symbol: "د.إ" }, // i18n-data: currency symbol
    KW: { code: "KWD", symbol: "د.ك" }, // i18n-data: currency symbol
    QA: { code: "QAR", symbol: "ر.ق" }, // i18n-data: currency symbol
    BH: { code: "BHD", symbol: "د.ب" }, // i18n-data: currency symbol
    OM: { code: "OMR", symbol: "ر.ع" }, // i18n-data: currency symbol
    EG: { code: "EGP", symbol: "ج.م" }, // i18n-data: currency symbol
});

for (const entry of Object.values(COUNTRY_CURRENCY)) Object.freeze(entry);

const CODE_TO_SYMBOL = Object.freeze(Object.fromEntries(
    Object.values(COUNTRY_CURRENCY).map(({ code, symbol }) => [code, symbol]),
));

function cleanString(value) {
    if (typeof value !== "string" || value.length > 128
        || /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/.test(value)) {
        return "";
    }
    return value.trim();
}

// Read each record field exactly once, guarded: a throwing getter or
// revoked Proxy must fall back to the remaining fields / omit the
// label, never crash rendering, and a flipping getter must not give
// currencyLabelFor one currency and currencyCodeFor another. Arrays
// are not records.
function snapshotRecord(record) {
    try {
        if (!record || typeof record !== "object" || Array.isArray(record)) {
            return null;
        }
    } catch (_) {
        return null;
    }
    const snap = {};
    for (const field of ["currency_code", "currency", "country_code"]) {
        try {
            snap[field] = record[field];
        } catch (_) {
            snap[field] = undefined;
        }
    }
    return snap;
}

export function currencyForCountry(countryCode) {
    const code = cleanString(countryCode).toUpperCase();
    return Object.prototype.hasOwnProperty.call(COUNTRY_CURRENCY, code)
        ? COUNTRY_CURRENCY[code] : null;
}

// ISO code for schema/URLs, or null when the record carries neither a
// usable code nor a supported country (callers omit the field).
function codeFromSnapshot(snap) {
    if (!snap) return null;
    const explicit = cleanString(snap.currency_code).toUpperCase();
    if (/^[A-Z]{3}$/.test(explicit)) return explicit;
    const label = cleanString(snap.currency).toUpperCase();
    if (/^[A-Z]{3}$/.test(label)) return label;
    return currencyForCountry(snap.country_code)?.code || null;
}

export function currencyCodeFor(record) {
    return codeFromSnapshot(snapshotRecord(record));
}

// Display label (symbol when known), or "" to omit.
export function currencyLabelFor(record) {
    const snap = snapshotRecord(record);
    if (!snap) return "";
    const explicit = cleanString(snap.currency);
    if (explicit && explicit.length <= 32) {
        const upper = explicit.toUpperCase();
        return Object.prototype.hasOwnProperty.call(CODE_TO_SYMBOL, upper)
            ? CODE_TO_SYMBOL[upper] : explicit;
    }
    const code = codeFromSnapshot(snap);
    return (code
        && Object.prototype.hasOwnProperty.call(CODE_TO_SYMBOL, code)
        && CODE_TO_SYMBOL[code]) || "";
}

// S17 ISO 4217 minor-unit exponents. KWD/BHD/OMR have THREE decimal
// places (1 dinar = 1000 fils); the rest of the supported set has
// two. Every major<->minor conversion must go through these -- a
// hardcoded x100 misprices Kuwait/Bahrain/Oman by 10x.
const THREE_DIGIT = new Set(["KWD", "BHD", "OMR", "JOD", "IQD", "LYD", "TND"]);
const ZERO_DIGIT = new Set([
    "JPY", "KRW", "VND", "CLP", "ISK", "UGX", "XAF", "XOF", "XPF",
]);

export function currencyExponent(codeOrCountry) {
    const raw = cleanString(codeOrCountry).toUpperCase();
    const code = /^[A-Z]{3}$/.test(raw)
        ? raw : currencyForCountry(raw)?.code;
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

// Format a major amount with the currency's own decimal places
// (trailing zeros trimmed, grouping kept).
export function formatMajor(major, codeOrCountry) {
    const exp = currencyExponent(codeOrCountry) ?? 2;
    const n = typeof major === "number" ? major : Number(major);
    if (!Number.isFinite(n)) return "";
    return n.toLocaleString("en-US", {
        minimumFractionDigits: 0, maximumFractionDigits: exp,
    });
}
