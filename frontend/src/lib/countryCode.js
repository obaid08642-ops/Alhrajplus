// CountryContext exposes `country` as a string code ("EG"), while some
// API payloads carry {code}/{country_code} objects. Pages that read
// country?.code silently fell back to Saudi Arabia for every user
// (country-isolation defect). Normalize both shapes here, and return
// "" while the country is still resolving instead of guessing SA.
const SUPPORTED_CC = ["SA", "AE", "KW", "QA", "BH", "OM", "EG"];
export function resolvePageCountry(country) {
    const raw = typeof country === "string" ? country
        : (country?.code || country?.country_code || "");
    const cc = String(raw || "").trim().toUpperCase();
    return SUPPORTED_CC.includes(cc) ? cc : "";
}
