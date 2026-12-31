// Pure helpers for the onboarding interest picker. Guests keep
// interests on-device (per browse country, slugs only); signed-in
// users persist them on the account (PUT /users/me/interests).
// Interests feed recommendations only — they are NOT category
// follows and never subscribe anyone to alerts. No imports:
// unit-testable in plain Node, mirrored from web lib.

export const INTERESTS_MAX = 12;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const COUNTRY_RE = /^[A-Z]{2}$/;

export function cleanInterestSlugs(raw) {
    const list = Array.isArray(raw) ? raw
        : typeof raw === "string" ? raw.split(",") : [];
    const out = [];
    for (const value of list.slice(0, 64)) {
        const slug = typeof value === "string" ? value.trim() : "";
        if (SLUG_RE.test(slug) && !out.includes(slug)) out.push(slug);
        if (out.length >= INTERESTS_MAX) break;
    }
    return out;
}

const countryOf = (country) => {
    const cc = typeof country === "string"
        ? country.trim().toUpperCase() : "";
    return COUNTRY_RE.test(cc) ? cc : "";
};

export const interestsStorageKey = (country) =>
    `shaary_interests_${countryOf(country) || "XX"}`;
export const interestsDoneKey = (country) =>
    `shaary_interests_done_${countryOf(country) || "XX"}`;

export function readGuestInterests(storage, country) {
    try {
        const raw = storage?.getItem(interestsStorageKey(country));
        return cleanInterestSlugs(raw ? JSON.parse(raw) : []);
    } catch (_) {
        return [];
    }
}

export function writeGuestInterests(storage, country, slugs) {
    try {
        storage?.setItem(interestsStorageKey(country),
            JSON.stringify(cleanInterestSlugs(slugs)));
    } catch (_) { /* private mode: interests just stay session-local */ }
}

export function interestsPickerDone(storage, country) {
    try {
        return storage?.getItem(interestsDoneKey(country)) === "1";
    } catch (_) {
        return false;
    }
}

export function markInterestsPickerDone(storage, country) {
    try {
        storage?.setItem(interestsDoneKey(country), "1");
    } catch (_) { /* private mode */ }
}

/** Show the picker once: never after skip/save on this device, and
 *  never to a signed-in user who already has account interests.
 *  accountSlugs null = not loaded yet (wait, do not flash). */
export function shouldShowInterestsPicker({
    storage, country, user, accountSlugs,
} = {}) {
    if (!countryOf(country)) return false;
    if (interestsPickerDone(storage, country)) return false;
    if (user) {
        if (!Array.isArray(accountSlugs)) return false;
        return accountSlugs.length === 0;
    }
    return readGuestInterests(storage, country).length === 0;
}
