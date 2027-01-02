import { createContext, useContext, useEffect, useMemo, useRef, useState, useCallback } from "react";
import api from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
// Country-switch residue purge: cached browse/feed/search/listing data from
// the previous country must never render under the new one (strict
// isolation). Auth/session/language keys are preserved.
const RESIDUE_KEY = /(listing|feed|search|home|discovery|trending|recent|category|catalog|cache|browse|marketplace|nearby|recommend|compare)/i;
const RESIDUE_WORD = /(^|[_-])(ads|posts|geo)([_-]|$)/i;
const MAX_PURGE_SCAN = 10000;
export function purgeCountryResidue(storage, keepKeys = []) {
    if (!storage || typeof storage.key !== "function"
        || typeof storage.removeItem !== "function") return 0;
    const keep = new Set();
    try {
        if (Array.isArray(keepKeys)) {
            for (const k of keepKeys.slice(0, 100)) {
                if (typeof k === "string") keep.add(k);
            }
        }
    } catch (_) { /* hostile keepKeys: purge by pattern only */ }
    let total = 0;
    try {
        const len = storage.length;
        total = Number.isSafeInteger(len) && len > 0
            ? Math.min(len, MAX_PURGE_SCAN) : 0;
    } catch (_) { return 0; }
    const drop = [];
    const seen = new Set();
    for (let i = 0; i < total; i += 1) {
        let k = null;
        try { k = storage.key(i); } catch (_) { continue; }
        // Residue wins over keep-ish substrings: "user_listing_cache" or
        // "auth_feed_cache" is previous-country data, not a session key.
        // Real auth/lang/theme keys carry no residue word and survive;
        // exact keepKeys always survive.
        if (typeof k === "string" && k.length <= 512 && !seen.has(k)
            && (RESIDUE_KEY.test(k) || RESIDUE_WORD.test(k)) && !keep.has(k)) {
            seen.add(k);
            drop.push(k);
        }
    }
    let removed = 0;
    drop.forEach((k) => {
        try { storage.removeItem(k); removed += 1; } catch (_) {}
    });
    return removed;
}
const safeGet = (o, k) => { try { return o?.[k]; } catch (_) { return undefined; } };

/**
 * Global country filter.
 * - Persisted to localStorage under `hp_country` so it survives reloads.
 * - Anyone (logged-in or anonymous) can choose a country to filter listings.
 * - S10 (U-120): this is the BROWSING country only. Changing it never
 *   writes to the account (the old PUT /users/me silently moved the
 *   account country and cleared the saved city). Moving the account
 *   to another country is an explicit, warned action in Settings.
 * - When user logs in for the first time and has no localStorage value,
 *   we seed from user.country_code; otherwise localStorage wins.
 */

export const COUNTRIES = [
    { code: "SA", flag: "🇸🇦", name_ar: "السعودية", dial: "+966" },
    { code: "AE", flag: "🇦🇪", name_ar: "الإمارات", dial: "+971" },
    { code: "KW", flag: "🇰🇼", name_ar: "الكويت", dial: "+965" },
    { code: "QA", flag: "🇶🇦", name_ar: "قطر", dial: "+974" },
    { code: "BH", flag: "🇧🇭", name_ar: "البحرين", dial: "+973" },
    { code: "OM", flag: "🇴🇲", name_ar: "عُمان", dial: "+968" },
    { code: "EG", flag: "🇪🇬", name_ar: "مصر", dial: "+20" },
];
COUNTRIES.forEach((item) => Object.freeze(item));
Object.freeze(COUNTRIES);

const STORAGE_KEY = "hp_country";

// Only a trimmed 2-letter string is a country code. Anything else (number,
// array, object, padded garbage) is malformed and must never be coerced
// into a supported code or silently move the user to another country.
function normalizeCountryCode(value) {
    if (typeof value !== "string" || value.length > 16) return "";
    const code = value.trim().toUpperCase();
    return /^[A-Z]{2}$/.test(code) ? code : "";
}
function isSupportedCountry(code) {
    return COUNTRIES.some((item) => item.code === code);
}
const SEEN_PICKER_KEY = "hp_country_picker_seen";
// Combined geo-revalidation + country-auto semantics, one marker set:
// - Manual choice (hp_country_manual=1, written with source "explicit")
//   always wins; detection never moves it. A signup/profile choice
//   stored as source "profile" WITHOUT the auto marker is likewise
//   sticky (it was chosen, not detected).
// - Every auto result (IP/device/profile-seed/stored/default) is stored
//   with hp_country_auto=1 and its source, and is REVALIDATED on every
//   app start, so travel, a VPN first visit, or a failed first
//   detection that fell back to SA never pins the wrong country.
// - Legacy values (no markers at all) are indistinguishable from an old
//   auto-detection, so they revalidate too; if detection fails they are
//   kept via the "stored" fallback below, never lost.
// Resolution order: manual > IP > device locale > profile > stored > SA,
// accepting only the strict 7 supported countries at every step.
const SOURCE_KEY = "hp_country_source";
const MANUAL_KEY = "hp_country_manual";
const AUTO_KEY = "hp_country_auto";
// Auto-detection revalidation stamp ("<epochMs>:<1|0>"): a fresh
// successful detect is reused for 6h instead of one /geo request
// on every cold load; a failed detect retries after 15min.
const DETECT_KEY = "hp_cc_detect_at";
const DETECT_OK_TTL_MS = 6 * 60 * 60 * 1000;
const DETECT_FAIL_TTL_MS = 15 * 60 * 1000;
function detectFresh() {
    try {
        const raw = localStorage.getItem(DETECT_KEY) || "";
        const [atRaw, okRaw] = raw.split(":");
        const at = Number(atRaw);
        if (!Number.isFinite(at) || at <= 0) return false;
        const ttl = okRaw === "1" ? DETECT_OK_TTL_MS : DETECT_FAIL_TTL_MS;
        return Date.now() - at < ttl;
    } catch (_) { return false; }
}
function stampDetect(ok) {
    try { localStorage.setItem(DETECT_KEY, `${Date.now()}:${ok ? 1 : 0}`); } catch (_) {}
}
const STICKY_SOURCES = new Set(["explicit", "profile"]);
function storedSource() {
    try {
        const raw = localStorage.getItem(SOURCE_KEY);
        return typeof raw === "string" ? raw : "";
    } catch (_) { return ""; }
}
function isManualChoice() {
    try {
        if (localStorage.getItem(MANUAL_KEY) === "1") return true;
        return STICKY_SOURCES.has(storedSource())
            && localStorage.getItem(AUTO_KEY) !== "1";
    } catch (_) { return false; }
}
function persistCountry(code, source) {
    try { localStorage.setItem(STORAGE_KEY, code); } catch (_) {}
    try { localStorage.setItem(SOURCE_KEY, source); } catch (_) {}
    try {
        if (source === "explicit" || source === "manual") {
            localStorage.setItem(MANUAL_KEY, "1");
            localStorage.removeItem(AUTO_KEY);
        } else {
            localStorage.setItem(AUTO_KEY, "1");
            localStorage.removeItem(MANUAL_KEY);
        }
    } catch (_) {}
    try { localStorage.setItem(SEEN_PICKER_KEY, "1"); } catch (_) {}
    // Dialect layer (I18nProvider) re-renders Arabic in the new
    // country's words immediately; storage alone does not repaint.
    try { window.dispatchEvent(new CustomEvent("hp:country-changed", { detail: code })); } catch (_) {}
}
export function resolveCountryChoice({ manual, stored, ip, device, profile } = {}) {
    const pick = (v) => { const c = normalizeCountryCode(v); return isSupportedCountry(c) ? c : ""; };
    if (manual && pick(stored)) return { country: pick(stored), source: "manual" };
    if (pick(ip)) return { country: pick(ip), source: "ip" };
    if (pick(device)) return { country: pick(device), source: "device" };
    if (pick(profile)) return { country: pick(profile), source: "profile" };
    if (pick(stored)) return { country: pick(stored), source: "stored" };
    return { country: "SA", source: "default" };
}
function deviceRegion() {
    // navigator.language is often region-less ("ar"); the languages list
    // usually carries the region ("ar-EG"). Scan it bounded, getter-safe.
    const candidates = [];
    try {
        if (typeof navigator?.language === "string") candidates.push(navigator.language);
        const langs = navigator?.languages;
        if (Array.isArray(langs)) candidates.push(...langs.slice(0, 10));
    } catch (_) { /* fall through with what we have */ }
    for (const raw of candidates) {
        try {
            const locale = typeof raw === "string" && raw.length <= 35 ? raw : "";
            if (!locale) continue;
            const region = typeof Intl?.Locale === "function"
                ? new Intl.Locale(locale).region
                : locale.match(/[-_]([A-Za-z]{2})$/)?.[1];
            const code = typeof region === "string" ? region.toUpperCase() : "";
            // Unsupported region (fr-FR) must not block a later
            // supported locale (ar-EG) in the device list.
            if (isSupportedCountry(code)) return code;
        } catch (_) { /* try the next candidate */ }
    }
    return "";
}

const Ctx = createContext(null);

export function CountryProvider({ children }) {
    const auth = useAuth();
    const user = auth && typeof auth === "object" ? safeGet(auth, "user") : false;
    const [country, setCountryState] = useState(() => {
        try {
            const raw = localStorage.getItem(STORAGE_KEY) || "";
            const stored = normalizeCountryCode(raw);
            if (!isSupportedCountry(stored)) return "";
            // Canonicalize a padded/lowercase stored choice instead of
            // discarding it and letting auto-detection overwrite it.
            if (raw !== stored) { try { localStorage.setItem(STORAGE_KEY, stored); } catch (_) {} }
            return stored;
        } catch { return ""; }
    });
    const [showPicker, setShowPicker] = useState(false);

    // Seed from user profile ONLY on initial login (when localStorage is empty).
    // After the user has explicitly chosen a country (or we auto-detected one),
    // `localStorage[STORAGE_KEY]` becomes the single source of truth — we never
    // overwrite it from `user.country_code` again, otherwise hitting Refresh
    // would silently snap the UI back to whatever is in the DB.
    useEffect(() => {
        if (!user || user === false) return;
        const fromUser = normalizeCountryCode(safeGet(user, "country_code"));
        // Never seed a malformed or unsupported profile code: it would
        // filter every feed to a country the picker cannot even show.
        if (!isSupportedCountry(fromUser)) return;
        let stored = "";
        try { stored = normalizeCountryCode(localStorage.getItem(STORAGE_KEY) || ""); } catch (_) {}
        // Only seed when there is no valid stored choice. Never overwrite one.
        if (!isSupportedCountry(stored)) {
            persistCountry(fromUser, "profile");
            setCountryState(fromUser);
        }
    }, [user]);

    // Revalidate on every start UNLESS the stored country is a manual
    // (or signup/profile) choice. IP first: /geo/detect-country is the
    // Cloudflare cf.country signal; /locations/detect-country is only a
    // fallback when that call fails or returns nothing usable (same
    // signal, so no sequential two-call chain on the happy path). Then
    // device locale, profile, stored, SA default — strict 7 throughout.
    const detectRanRef = useRef(false);
    useEffect(() => {
        if (detectRanRef.current) return;
        detectRanRef.current = true;
        let stored = "";
        try { stored = normalizeCountryCode(localStorage.getItem(STORAGE_KEY) || ""); } catch (_) {}
        if (isManualChoice() && isSupportedCountry(stored)) return;
        if (storedSource() === "link" && isSupportedCountry(stored)) {
            // Deep-link country: honour it for this start, then
            // downgrade to an auto "stored" value so the next start
            // revalidates normally instead of pinning the link.
            persistCountry(stored, "stored");
            setCountryState(stored);
            return;
        }
        if (isSupportedCountry(stored) && detectFresh()) return;
        let cancelled = false;
        (async () => {
            let ip = "";
            const fromPayload = (data) => {
                const code = normalizeCountryCode(safeGet(data, "country"))
                    || normalizeCountryCode(safeGet(data, "country_code"));
                return isSupportedCountry(code) ? code : "";
            };
            // Geo-detect cache (quota audit post-757): auto-country
            // revalidation fired /geo/detect-country on EVERY start.
            // A supported result is reused for 6h (travel revalidates
            // the same day; manual/link choices never reach here).
            // The key carries the geo residue word, so a country
            // switch purges it with the other previous-country data.
            try {
                const rawCache = localStorage.getItem("hp_geo_detect_cache");
                const cached = rawCache ? JSON.parse(rawCache) : null;
                if (cached && isSupportedCountry(cached.code)
                    && Number.isFinite(cached.at)
                    && Date.now() - cached.at < 6 * 60 * 60 * 1000
                    && cached.at <= Date.now()) ip = cached.code;
            } catch (_) {}
            if (!ip) {
                try { ip = fromPayload((await api.get("/geo/detect-country")).data); } catch (_) {}
            }
            if (!ip) {
                try { ip = fromPayload((await api.get("/locations/detect-country")).data); } catch (_) {}
            }
            if (ip) {
                try {
                    localStorage.setItem("hp_geo_detect_cache",
                        JSON.stringify({ code: ip, at: Date.now() }));
                } catch (_) {}
            }
            if (cancelled) return;
            // A manual choice may have landed while detection was in
            // flight. It wins; otherwise refresh `stored` (a profile
            // seed may have landed) for the fallback chain.
            try {
                const chosen = normalizeCountryCode(localStorage.getItem(STORAGE_KEY) || "");
                if (isManualChoice() && isSupportedCountry(chosen)) {
                    setCountryState(chosen);
                    return;
                }
                stored = chosen;
            } catch (_) {}
            const profile = normalizeCountryCode(safeGet(user, "country_code"));
            const { country: resolved, source } = resolveCountryChoice({
                manual: false, stored, ip, device: deviceRegion(), profile,
            });
            if (resolved !== stored) {
                // Country changed under revalidation: drop
                // previous-country residue like a manual switch.
                try { purgeCountryResidue(localStorage, [STORAGE_KEY, SEEN_PICKER_KEY, SOURCE_KEY, MANUAL_KEY, AUTO_KEY]); }
                catch (_) {}
            }
            stampDetect(!!ip);
            persistCountry(resolved, source);
            setCountryState(resolved);
            setShowPicker(false);
        })();
        return () => { cancelled = true; };
    }, [user]);

    const countryRef = useRef(country);
    // Sync during render (not in an effect) so a setCountry call landing
    // before effects flush still compares against the latest country.
    countryRef.current = country;

    // Browsing country only: local state + storage, never a server
    // write. opts is accepted for legacy callers (skipServer) and
    // ignored — there is no server sync to skip any more.
    const setCountry = useCallback(async (code, opts) => {
        const c = normalizeCountryCode(code);
        // A country named by a deep link (/{cc}/listing/...) applies
        // for this visit only: source "link" is auto, never manual,
        // so opening a shared foreign link cannot permanently pin
        // the browsing market or defeat revalidation.
        const source = opts && opts.source === "link" ? "link" : "explicit";
        // A malformed or unsupported request is a no-op: never silently
        // move the user to SA.
        if (!isSupportedCountry(c)) return;
        if (c === countryRef.current) {
            // Same code, but an explicit pick makes it manual/sticky:
            // revalidation must never move it afterwards.
            persistCountry(c, source);
            return;
        }
        countryRef.current = c;
        try { purgeCountryResidue(localStorage, [STORAGE_KEY, SEEN_PICKER_KEY, SOURCE_KEY, MANUAL_KEY, AUTO_KEY]); }
        catch (_) { /* storage access itself may throw; state still updates */ }
        persistCountry(c, source);
        setCountryState(c);
    }, []);

    const dismissPicker = useCallback(() => {
        try { localStorage.setItem(SEEN_PICKER_KEY, "1"); } catch (_) {}
        setShowPicker(false);
    }, []);

    const openPicker = useCallback(() => setShowPicker(true), []);

    const current = COUNTRIES.find(c => c.code === country) || null;

    const value = useMemo(() => ({
        country, setCountry, current, COUNTRIES, showPicker, dismissPicker, openPicker,
    }), [country, setCountry, current, showPicker, dismissPicker, openPicker]);
    return (
        <Ctx.Provider value={value}>
            {children}
        </Ctx.Provider>
    );
}

const COUNTRY_FALLBACK = Object.freeze({
    country: "", COUNTRIES, current: null, setCountry: () => {},
    showPicker: false, dismissPicker: () => {}, openPicker: () => {},
});
// A poisoned/hand-rolled context must not filter feeds to an unsupported
// country or crash consumers: country is "" or a supported code, current
// matches it, and every action is a real function. Clean values keep
// identity to avoid render churn.
export const useCountry = () => {
    const ctx = useContext(Ctx);
    try {
        if (!ctx || typeof ctx !== "object" || Array.isArray(ctx)) return COUNTRY_FALLBACK;
        const country = normalizeCountryCode(ctx.country);
        const validCountry = country === "" || isSupportedCountry(country);
        const fns = ["setCountry", "dismissPicker", "openPicker"];
        if (validCountry && ctx.country === country
            && typeof ctx.showPicker === "boolean"
            && fns.every((k) => typeof ctx[k] === "function")) return ctx;
        const repairedCountry = isSupportedCountry(country) ? country : "";
        return {
            country: repairedCountry,
            current: COUNTRIES.find((c) => c.code === repairedCountry) || null,
            COUNTRIES,
            setCountry: typeof ctx.setCountry === "function" ? ctx.setCountry : () => {},
            showPicker: ctx.showPicker === true,
            dismissPicker: typeof ctx.dismissPicker === "function" ? ctx.dismissPicker : () => {},
            openPicker: typeof ctx.openPicker === "function" ? ctx.openPicker : () => {},
        };
    } catch (_) { return COUNTRY_FALLBACK; }
};
