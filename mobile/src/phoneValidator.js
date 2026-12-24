// Lightweight per-country phone validation for the mobile app.
// Pure regex — no PII sent over the network.
import { toLatinDigits } from "./latinDigits";
// Returns { ok: boolean, normalized?: string, error?: string }.

const RULES = {
    // Saudi Arabia: 9 digits starting with 5 (mobile) OR full 0XXXXXXXXX
    SA: { dial: "966", len: [9, 10], re: /^(0?5\d{8})$/, label: "+966 5XXXXXXXX" },
    // UAE: 9 digits starting with 5 (mobile)
    AE: { dial: "971", len: [9, 10], re: /^(0?5\d{8})$/, label: "+971 5XXXXXXXX" },
    // Egypt: 10 digits starting with 10/11/12/15
    EG: { dial: "20", len: [10, 11], re: /^(0?1[0125]\d{8})$/, label: "+20 1XXXXXXXXX" },
    // Kuwait: 8 digits starting with 5/6/9
    KW: { dial: "965", len: [8], re: /^[569]\d{7}$/, label: "+965 XXXXXXXX" },
    // Qatar: 8 digits starting with 3/5/6/7
    QA: { dial: "974", len: [8], re: /^[3567]\d{7}$/, label: "+974 XXXXXXXX" },
    // Bahrain: 8 digits starting with 3/6
    BH: { dial: "973", len: [8], re: /^[36]\d{7}$/, label: "+973 XXXXXXXX" },
    // Oman: 8 digits starting with 7/9
    OM: { dial: "968", len: [8], re: /^[79]\d{7}$/, label: "+968 XXXXXXXX" },
};

function cleanCountryCode(countryCode) {
    // "sa"/" SA " is still Saudi Arabia; a non-string/empty code falls back
    // to the documented SA default instead of bypassing every country rule
    // through the loose E.164 fallback. A real unknown code ("FR") keeps it.
    // An overlong code is malformed storage/input, not a country: trimming
    // and upper-casing it is unbounded work, and it must not reach the
    // loose fallback either, so it takes the same SA default.
    if (typeof countryCode !== "string" || countryCode.length > 32) return "SA";
    const trimmed = countryCode.trim();
    if (!trimmed || trimmed.length > 8) return "SA";
    const upper = trimmed.toUpperCase();
    return /^[A-Z]{2,3}$/.test(upper) ? upper : "SA";
}

export function validatePhone(rawPhone, countryCode = "SA") {
    // Arabic/Persian digits (Arabic keyboard, paste from contacts)
    // must survive: \D alone would strip them to an empty string.
    let raw = rawPhone;
    if (typeof raw === "number") raw = Number.isSafeInteger(raw) ? String(raw) : "";
    if (typeof raw !== "string") raw = "";
    // A real number plus extension fits in 64 chars. Anything longer is
    // malformed paste/storage: the extension regex, digit conversion and
    // stripping below would scan/copy it unboundedly (the old repeated
    // "00" stripping was quadratic on "00"-repeated input), so fail with
    // the existing invalid-number errors instead of processing it.
    const oversized = raw.length > 64;
    if (oversized) raw = "";
    // Trailing extension digits are not part of the subscriber number.
    raw = raw.replace(/(?:ext\.?|extension|\u062a\u062d\u0648\u064a\u0644\u0629|\u062f\u0627\u062e\u0644\u064a)\s*[:#]?\s*[0-9\u0660-\u0669\u06f0-\u06f9\uff10-\uff19]+\s*$/i, "");
    const malformed = !/^[\s()\-.\d\u0660-\u0669\u06f0-\u06f9\uff10-\uff19+]*$/.test(raw)
        || (raw.includes("+") && !/^\s*\+[^+]*$/.test(raw));
    let digits = malformed ? "" : toLatinDigits(raw).replace(/\D/g, "");
    const rule = RULES[cleanCountryCode(countryCode)];
    if (oversized || malformed) digits = "0";
    if (!digits) return { ok: false, error: "أدخل رقم الجوال" }; // i18n-allow: pre-existing error copy, unchanged; surrounding validation hardened
    // Pasted international form (+966…, 00966…) for the selected
    // country is the same subscriber number — strip the dial code
    // when what remains is a valid national length.
    // Exactly one international prefix: "0000..." is malformed, not a
    // number to keep normalizing until it happens to validate.
    // "+0..." / "000..." is not a dialable international number (no
    // country code starts with 0), yet "+0512345678" validated as a
    // Saudi national number. National trunk form stays valid only
    // without an international prefix.
    const intlPrefix = /^\s*\+/.test(raw) || digits.startsWith("00");
    if (digits.startsWith("00")) digits = digits.slice(2);
    if (intlPrefix && digits.startsWith("0")) digits = "0";
    if (rule && digits.startsWith(rule.dial)
        && rule.len.includes(digits.length - rule.dial.length)) {
        digits = digits.slice(rule.dial.length);
        // "+966 0512345678" mixes dial code with national trunk 0;
        // it is not a real subscriber number and the backend would
        // store a normalized form that never matches the user.
        if (digits.startsWith("0")) digits = "0";
    }
    if (!rule) {
        // Fallback: 6-15 digits per ITU E.164 baseline. An E.164
        // number never starts with 0 (no country code does), so a
        // national-format number for an unsupported country
        // ("0612345678") or "+0..." is rejected instead of being
        // normalized into a dialable-looking string with no country
        // code that the backend would store as-is.
        if (digits.length < 6 || digits.length > 15 || digits.startsWith("0")) {
            return { ok: false, error: "رقم غير صحيح" };
        }
        return { ok: true, normalized: digits };
    }
    if (!rule.len.includes(digits.length)) {
        return { ok: false, error: `رقم غير صحيح — مثال: ${rule.label}` };
    }
    if (!rule.re.test(digits)) {
        return { ok: false, error: `رقم غير صحيح — مثال: ${rule.label}` };
    }
    // Strip leading 0 to produce a clean national subscriber number.
    return { ok: true, normalized: digits.replace(/^0/, "") };
}

export function phoneExampleFor(countryCode = "SA") {
    return RULES[cleanCountryCode(countryCode)]?.label || "";
}
