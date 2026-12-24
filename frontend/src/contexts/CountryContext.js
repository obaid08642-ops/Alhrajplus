import { createContext, useContext, useEffect, useMemo, useRef, useState, useCallback } from "react";
import api from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
// Country-switch residue purge: cached browse/feed/search/listing data from
// the previous country must never render under the new one (strict
// isolation). Auth/session/language keys are preserved.
const RESIDUE_KEY = /(listing|feed|search|home|discovery|trending|recent|category|catalog|cache|browse|marketplace|nearby|recommend)/i;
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
 * - When a logged-in user changes it, we also PATCH /api/users/me so the
 *   server-side preference matches (recommendations, push targeting, etc.).
 * - When user logs in for the first time and has no localStorage value,
 *   we seed from user.country_code; otherwise localStorage wins.
 */

const COUNTRIES = [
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
            if (/^[A-Z]{2}$/.test(code)) return code;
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
            try { localStorage.setItem(STORAGE_KEY, fromUser); } catch (_) {}
            setCountryState(fromUser);
        }
    }, [user]);

    // Show first-visit picker once, if no country chosen and not previously dismissed.
    // BUT: before showing the picker, try to auto-detect the country from the
    // user's IP via /api/geo/detect-country. If detection succeeds and the
    // country is supported, silently use it (still overridable by the topbar).
    useEffect(() => {
        if (country) return;
        let cancelled = false;
        (async () => {
            // Try Geonames-backed multi-provider detector first (ip-api → ipapi → ipinfo),
            // then fall back to the legacy /geo/detect-country.
            let detected = "";
            // Only a SUPPORTED code ends the chain: an unsupported ISO
            // code (e.g. UA) from one provider must fall through to the
            // next source instead of forcing the SA default.
            const fromPayload = (data) => {
                const code = normalizeCountryCode(safeGet(data, "country"))
                    || normalizeCountryCode(safeGet(data, "country_code"));
                return isSupportedCountry(code) ? code : "";
            };
            try {
                const { data } = await api.get("/locations/detect-country");
                detected = fromPayload(data);
            } catch (_) { /* try legacy */ }
            if (!detected) {
                try {
                    const { data } = await api.get("/geo/detect-country");
                    detected = fromPayload(data);
                } catch (_) { /* use device locale below */ }
            }
            if (!detected) {
                const region = deviceRegion();
                if (isSupportedCountry(region)) detected = region;
            }
            if (cancelled) return;
            // A valid choice may have landed while detection was in flight
            // (profile seed on login, or the user picking manually). It wins:
            // detection must never overwrite an explicit/stored choice.
            let chosen = "";
            try { chosen = normalizeCountryCode(localStorage.getItem(STORAGE_KEY) || ""); } catch (_) {}
            if (isSupportedCountry(chosen)) { setCountryState(chosen); return; }
            // Only persist countries that the user can actually select. An IP
            // provider may return a valid ISO code (for example UA) that is not
            // configured in this marketplace; that must fall back to SA instead
            // of producing an empty feed for every anonymous visitor.
            if (detected && isSupportedCountry(detected)) {
                try { localStorage.setItem(STORAGE_KEY, detected); } catch (_) {}
                try { localStorage.setItem(SEEN_PICKER_KEY, "1"); } catch (_) {}
                setCountryState(detected);
                return;
            }
            detected = "";
            if (!cancelled) {
                // Product rule: Saudi Arabia is the deterministic default when
                // location cannot be resolved. The user can still change it
                // manually from profile/settings at any time.
                try { localStorage.setItem(STORAGE_KEY, "SA"); } catch (_) {}
                try { localStorage.setItem(SEEN_PICKER_KEY, "1"); } catch (_) {}
                setCountryState("SA");
                setShowPicker(false);
            }
        })();
        return () => { cancelled = true; };
    }, [country]);



    const countryRef = useRef(country);
    // Sync during render (not in an effect) so a setCountry call landing
    // before effects flush still compares against the latest country.
    countryRef.current = country;
    const putChainRef = useRef(Promise.resolve());

    const setCountry = useCallback(async (code, opts = {}) => {
        const c = normalizeCountryCode(code);
        // A malformed or unsupported request is a no-op: never silently
        // move the user to SA (and never PUT that invented choice).
        if (!isSupportedCountry(c)) return;
        if (c === countryRef.current) return; // same choice: no re-purge/PUT
        countryRef.current = c;
        try { purgeCountryResidue(localStorage, [STORAGE_KEY, SEEN_PICKER_KEY]); }
        catch (_) { /* storage access itself may throw; state still updates */ }
        try { localStorage.setItem(STORAGE_KEY, c); } catch (_) {}
        setCountryState(c);
        try { localStorage.setItem(SEEN_PICKER_KEY, "1"); } catch (_) {}
        // Sync to backend if logged in (best-effort), serialized so rapid
        // switches cannot land on the server out of order.
        const skipServer = !!(opts && typeof opts === "object"
            && safeGet(opts, "skipServer") === true);
        if (user && user !== false && !skipServer) {
            putChainRef.current = putChainRef.current
                .then(() => api.put("/users/me", { country_code: c }))
                .catch(() => {});
            await putChainRef.current;
        }
    }, [user]);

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
