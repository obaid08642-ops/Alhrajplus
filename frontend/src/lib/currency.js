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

const CODE_TO_SYMBOL = Object.freeze(Object.fromEntries(
    Object.values(COUNTRY_CURRENCY).map(({ code, symbol }) => [code, symbol]),
));

function cleanString(value) {
    return typeof value === "string" && value.trim() ? value.trim() : "";
}

export function currencyForCountry(countryCode) {
    const code = cleanString(countryCode).toUpperCase();
    return COUNTRY_CURRENCY[code] || null;
}

// ISO code for schema/URLs, or null when the record carries neither a
// usable code nor a supported country (callers omit the field).
export function currencyCodeFor(record) {
    if (!record || typeof record !== "object") return null;
    const explicit = cleanString(record.currency_code).toUpperCase();
    if (/^[A-Z]{3}$/.test(explicit)) return explicit;
    const label = cleanString(record.currency).toUpperCase();
    if (/^[A-Z]{3}$/.test(label)) return label;
    return currencyForCountry(record.country_code)?.code || null;
}

// Display label (symbol when known), or "" to omit.
export function currencyLabelFor(record) {
    if (!record || typeof record !== "object") return "";
    const explicit = cleanString(record.currency);
    if (explicit) return CODE_TO_SYMBOL[explicit.toUpperCase()] || explicit;
    const code = currencyCodeFor(record);
    return (code && CODE_TO_SYMBOL[code]) || "";
}
