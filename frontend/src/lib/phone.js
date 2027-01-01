/**
 * Phone helpers — production-grade normalizer that handles every edge case:
 * - User typed "0510510455" with country "SA" → "+966510510455"
 * - User typed "+966 0510510455" → "+966510510455" (strip 0 after country code)
 * - User typed "+9660510510455" → "+966510510455"
 * - User typed "00966510510455" (international prefix) → "+966510510455"
 * - User typed "966510510455" (no plus) → "+966510510455"
 * - User typed "+966+966510510455" (double country code) → "+966510510455"
 * - Arabic-Indic digits "٠٥١٠٥١٠٤٥٥" → ascii first, then normalized
 * - Egypt: "01006979399" + country "EG" (+20) → "+201006979399"
 * - UAE: "0501234567" + country "AE" (+971) → "+971501234567"
 */

// Known dial codes for the markets we support — used to detect duplicates
// and to choose the right country code when only the local number was provided.
const COUNTRY_DIAL = Object.freeze({
    SA: "966",  // Saudi Arabia
    AE: "971",  // UAE
    KW: "965",  // Kuwait
    QA: "974",  // Qatar
    BH: "973",  // Bahrain
    OM: "968",  // Oman
    EG: "20",   // Egypt
    JO: "962",  // Jordan
    IQ: "964",  // Iraq
    YE: "967",  // Yemen
    SY: "963",  // Syria
    LB: "961",  // Lebanon
    MA: "212",  // Morocco
    DZ: "213",  // Algeria
    TN: "216",  // Tunisia
    LY: "218",  // Libya
    SD: "249",  // Sudan
    PS: "970",  // Palestine
    US: "1",
    GB: "44",
    TR: "90",
    IN: "91",
    PK: "92",
});

const DIAL_CODES = Object.values(COUNTRY_DIAL)
    .sort((a, b) => b.length - a.length);  // longest first (greedy match)

// Convert Arabic-Indic / Persian digits to ASCII
const ARABIC_DIGIT_MAP = Object.freeze({
    "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4",
    "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
    "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4",
    "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9",
});

// Decimal-digit blocks beyond Arabic/Persian/fullwidth (Devanagari,
// Bengali, Thai, mathematical digits, ...): each block is 0-9 in order.
const DIGIT_BLOCKS = [
    0x0660, 0x06f0, 0x07c0, 0x0966, 0x09e6, 0x0a66, 0x0ae6, 0x0b66,
    0x0be6, 0x0c66, 0x0ce6, 0x0d66, 0x0de6, 0x0e50, 0x0ed0, 0x0f20,
    0x1040, 0x1090, 0x17e0, 0x1810, 0x1946, 0x19d0, 0x1a80, 0x1a90,
    0x1b50, 0x1bb0, 0x1c40, 0x1c50, 0xa620, 0xa8d0, 0xa900, 0xa9d0,
    0xa9f0, 0xaa50, 0xabf0, 0xff10, 0x104a0, 0x10d30, 0x11066, 0x110f0,
    0x11136, 0x111d0, 0x112f0, 0x11450, 0x114d0, 0x11650, 0x116c0,
    0x11730, 0x118e0, 0x11950, 0x11c50, 0x11d50, 0x11da0, 0x11f50,
    0x16a60, 0x16ac0, 0x16b50, 0x1d7ce, 0x1d7d8, 0x1d7e2, 0x1d7ec,
    0x1d7f6, 0x1e140, 0x1e2f0,
];
function digitValue(ch) {
    if (ch in ARABIC_DIGIT_MAP) return ARABIC_DIGIT_MAP[ch];
    const code = ch.codePointAt(0);
    if (code >= 0x30 && code <= 0x39) return ch;
    for (const base of DIGIT_BLOCKS) {
        if (code >= base && code <= base + 9) return String(code - base);
    }
    return null;
}

function cleanRawPhone(raw) {
    if (typeof raw === "number") {
        // A decimal/negative number is not a phone number; harvesting
        // its digits dials a wrong subscriber.
        if (!Number.isInteger(raw) || raw < 0) return "";
        raw = String(raw);
    }
    if (typeof raw === "bigint") {
        if (raw < 0n || raw >= 10n ** 16n) return "";
        raw = String(raw);
    }
    if (typeof raw !== "string") return "";
    // Long pasted padding must not exhaust the length cap before the
    // number itself is even looked at.
    raw = raw.trim();
    if (!raw || raw.length > 128) return "";
    // Documented double country code "+966+966510510455": collapse a
    // repeated dial code written with its own plus.
    const compact = raw.replace(/[\s\-.()\u2010-\u2015]/g, "");
    const doubled = compact.match(/^\+(\d+)\+(\d+)$/);
    if (doubled && doubled[2].startsWith(doubled[1])
        && DIAL_CODES.includes(doubled[1])) {
        raw = "+" + doubled[2];
    }
    // A trailing extension ("... ext 123", "... <arabic-ext> 123") is not part of
    // the subscriber number; concatenating its digits dials a wrong number.
    const main = raw.replace(/(?:;ext=|ext\.?|extension|x|\u062a\u062d\u0648\u064a\u0644\u0629|\u062f\u0627\u062e\u0644\u064a)\s*[:#]?\s*[0-9\u0660-\u0669\u06f0-\u06f9\uff10-\uff19]+\s*$/i, "");
    // Anything beyond digits and plain phone punctuation means this is
    // not a plain phone number (vanity text, pasted labels, control
    // characters, "#" / "*" / ";" pause codes); never harvest its digits.
    // Pasted numbers arrive with newlines/unicode spaces/dashes; any
    // other character (or an unmapped decimal digit, whose value we
    // cannot know) means this is not a plain phone number.
    let depth = 0;
    for (const ch of main) {
        if (digitValue(ch) !== null) continue;
        if (/[\s\-.()+\u2010-\u2015]/.test(ch)) {
            if (ch === "(") depth += 1;
            if (ch === ")") depth -= 1;
            if (depth < 0) return "";
            continue;
        }
        return "";
    }
    if (depth !== 0) return "";
    // A "+" is only the international prefix: at most one, before any digit.
    const plusAt = main.indexOf("+");
    if (plusAt !== -1 && (main.indexOf("+", plusAt + 1) !== -1
        || [...main.slice(0, plusAt)].some((ch) => digitValue(ch) !== null))) return "";
    return main;
}

function digitsOnly(input) {
    let out = "";
    for (const ch of input) {
        const digit = digitValue(ch);
        if (digit !== null) out += digit;
    }
    return out;
}

/**
 * Returns a normalized phone like "+966510510455" or "" if it can't be normalized.
 *
 * @param {string} raw   The phone number, in any messy format.
 * @param {string} [countryCode]  ISO-2 country code (SA/EG/...) of the user — used
 *                                only when the raw number has no detectable dial code.
 */
export function normalizePhone(raw, countryCode = "") {
    const cleaned = cleanRawPhone(raw);
    if (!cleaned) return "";
    let digits = digitsOnly(cleaned);
    if (!digits) return "";

    // Step 1: strip international "00" prefix
    while (digits.startsWith("00")) digits = digits.slice(2);

    // Step 2: strip ALL duplicate dial codes at the start (e.g. "966966...")
    let changed = true;
    while (changed) {
        changed = false;
        for (const dc of DIAL_CODES) {
            // If the number starts with the SAME dial code TWICE, drop one
            if (digits.startsWith(dc + dc)) {
                digits = digits.slice(dc.length);
                changed = true;
                break;
            }
        }
    }

    // Step 3: detect whether digits ALREADY start with a known dial code.
    let detectedDial = "";
    let local = digits;
    // An explicit market country wins for numbers written without
    // an international prefix: an Egyptian mobile typed without
    // its trunk 0 ("1006979399") starts with the US dial code "1"
    // and was normalized to a wrong +1 number. Only a leading
    // +/00 (already stripped above, so re-check the cleaned raw)
    // or the country's own dial code overrides the market.
    const explicitDc = (() => {
        const cc = typeof countryCode === "string"
            ? countryCode.trim().toUpperCase() : "";
        return /^[A-Z]{2}$/.test(cc) ? COUNTRY_DIAL[cc] : undefined;
    })();
    const hadIntlPrefix = cleaned.trimStart().startsWith("+")
        || digitsOnly(cleaned).startsWith("00");
    if (explicitDc && !hadIntlPrefix
        && !digits.startsWith(explicitDc)) {
        detectedDial = explicitDc;
        local = digits;
    }
    for (const dc of detectedDial ? [] : DIAL_CODES) {
        if (digits.startsWith(dc)) {
            // Heuristic: rest must be 6-12 digits (real phone numbers)
            const rest = digits.slice(dc.length);
            if (rest.length >= 6 && rest.length <= 12) {
                detectedDial = dc;
                local = rest;
                break;
            }
        }
    }

    // Step 4: if no dial code detected, fall back to the user's country code
    if (!detectedDial && countryCode) {
        const cc = typeof countryCode === "string"
            ? countryCode.replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\u061c\ufeff]/g, "").trim()
            : "";
        const dc = cc.length <= 16 && /^[A-Za-z]{2}$/.test(cc)
            ? COUNTRY_DIAL[cc.toUpperCase()]
            : undefined;
        if (dc) {
            detectedDial = dc;
            // user typed local-only (with or without leading 0) — keep as is
        }
    }

    // Step 5: strip leading 0 from the local portion (trunk prefix, not part of E.164)
    while (local.startsWith("0")) local = local.slice(1);

    // Same 6-12 digit subscriber bound the dial-code heuristic uses, plus
    // the E.164 15-digit ceiling: a 3-digit local or a 40-digit paste must
    // not become a dialable-looking number.
    if (!detectedDial || local.length < 6 || local.length > 12) return "";
    if (detectedDial.length + local.length > 15) return "";
    return "+" + detectedDial + local;
}

/** wa.me link expects digits only, no + */
export function whatsappLink(rawPhone, message = "", countryCode = "") {
    const norm = normalizePhone(rawPhone, countryCode);
    if (!norm) return "";
    const digits = norm.replace(/^\+/, "");
    // Only a real string is a message. Collect at most 1000 code units
    // without scanning a huge paste whole, without splitting a
    // surrogate pair at the cap (encodeURIComponent threw URIError),
    // and without bidi/ALM/tag spoof chars; lone surrogates become
    // U+FFFD. ZWNJ/ZWJ/LRM/RLM stay (legitimate in RTL text).
    let text = "";
    if (typeof message === "string") {
        let scanned = 0;
        for (const ch of message) {
            if (text.length + ch.length > 1000 || scanned > 20000) break;
            scanned += ch.length;
            const code = ch.codePointAt(0);
            if (code >= 0xd800 && code <= 0xdfff) { text += "\ufffd"; continue; }
            if ((code < 0x20 && ch !== "\n" && ch !== "\t") || code === 0x7f) continue;
            if (/[\u200b\u202a-\u202e\u2066-\u2069\u061c\ufeff\u{e0000}-\u{e007f}]/u.test(ch)) continue;
            text += ch;
        }
    }
    const m = text ? `?text=${encodeURIComponent(text)}` : "";
    return `https://wa.me/${digits}${m}`;
}

/** tel: link expects E.164 with + */
export function telLink(rawPhone, countryCode = "") {
    const norm = normalizePhone(rawPhone, countryCode);
    return norm ? `tel:${norm}` : "";
}

export { COUNTRY_DIAL };
