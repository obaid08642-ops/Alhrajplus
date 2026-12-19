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

export function validatePhone(rawPhone, countryCode = "SA") {
    // Arabic/Persian digits (Arabic keyboard, paste from contacts)
    // must survive: \D alone would strip them to an empty string.
    let digits = toLatinDigits(rawPhone || "").replace(/\D/g, "");
    if (!digits) return { ok: false, error: "أدخل رقم الجوال" };
    const rule = RULES[countryCode];
    // Pasted international form (+966…, 00966…) for the selected
    // country is the same subscriber number — strip the dial code
    // when what remains is a valid national length.
    if (digits.startsWith("00")) digits = digits.slice(2);
    if (rule && digits.startsWith(rule.dial)
        && rule.len.includes(digits.length - rule.dial.length)) {
        digits = digits.slice(rule.dial.length);
    }
    if (!rule) {
        // Fallback: 6-15 digits per ITU E.164 baseline.
        if (digits.length < 6 || digits.length > 15) {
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
    return RULES[countryCode]?.label || "";
}
