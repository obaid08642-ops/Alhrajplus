// CountryContext (mobile) — matches web /app/frontend/src/contexts/CountryContext.js.
// STRICT country isolation: the country chosen at signup ALWAYS wins over IP detect.
// The selected country is also injected into every API call by the axios interceptor.
import { createContext, useContext, useEffect, useState, useCallback } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import api from "./api";
// Country-switch residue purge (see web mirror): previous-country cached
// browse/feed/search data must never render under the new country.
const RESIDUE_KEY = /(listing|feed|search|home|discovery|trending|recent|category|catalog|cache)/i;
const KEEP_KEY = /(token|auth|session|user|lang|theme|hp_country|seen)/i;
export async function purgeCountryResidue(storage, keepKeys = []) {
    try {
        const keys = await storage.getAllKeys();
        const drop = keys.filter((k) => RESIDUE_KEY.test(k) && !KEEP_KEY.test(k) && !keepKeys.includes(k));
        if (drop.length) await storage.multiRemove(drop);
        return drop.length;
    } catch (_) { return 0; }
}

const STORAGE_KEY = "hp_country";
const FALLBACK_COUNTRY_CODES = ["SA", "AE", "KW", "QA", "BH", "OM", "EG"];
const Ctx = createContext(null);

// A country code is only ever a trimmed 2-letter string. Anything else
// (number, array, object, padded/garbage text) normalizes to "" so a
// malformed stored/profile/detected value can never crash init, silently
// discard a valid fallback, or overwrite the user's chosen country.
function normalizeCountryCode(value) {
    if (typeof value !== "string") return "";
    const code = value.trim().toUpperCase();
    return /^[A-Z]{2}$/.test(code) ? code : "";
}

// Keep only well-formed country rows (record with a valid code); a null or
// malformed API row must not crash rendering or invent a supported code
// via String() coercion (e.g. ["EG"] or 123).
function cleanCountries(list) {
    if (!Array.isArray(list)) return [];
    return list.filter((item) => item && typeof item === "object" && normalizeCountryCode(item.code));
}

function supportedCodesFrom(list) {
    const codes = [...new Set(cleanCountries(list).map((item) => normalizeCountryCode(item.code)))];
    return codes.length ? codes : FALLBACK_COUNTRY_CODES;
}

// Try to resolve country from device GPS (no permission prompt forced — we use
// LOW accuracy + getLastKnownPositionAsync first to avoid asking on first run).
async function detectCountryByGPS() {
    try {
        // Use existing permission if granted; do NOT prompt — we don't want a
        // permission popup just for country detection. If denied/unknown, skip.
        const { status } = await Location.getForegroundPermissionsAsync();
        if (status !== "granted") return "";
        const last = await Location.getLastKnownPositionAsync({}).catch(() => null);
        const pos = last || await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Lowest }).catch(() => null);
        if (!pos?.coords) return "";
        const places = await Location.reverseGeocodeAsync({
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
        }).catch(() => []);
        return normalizeCountryCode(places?.[0]?.isoCountryCode);
    } catch (_) { return ""; }
}

export function CountryProvider({ children }) {
    const [country, setCountryState] = useState("");
    const [countries, setCountries] = useState([]);
    const [hydrated, setHydrated] = useState(false);
    // Monotonic counter — bumped on every country change so consumer screens
    // can use it as a useEffect dependency to force a fresh fetch.
    const [dataVersion, setDataVersion] = useState(0);

    useEffect(() => {
        (async () => {
            // 1) Restore from storage if any (highest priority).
            const stored = await AsyncStorage.getItem(STORAGE_KEY).catch(() => null);
            // 2) Load country list.
            let list = [];
            try { const r = await api.get("/meta/countries"); list = Array.isArray(r?.data) ? r.data : (Array.isArray(r?.data?.items) ? r.data.items : []); } catch (_) {}
            list = cleanCountries(list);
            setCountries(list);
            // 3) If we have a stored value, use it only when it is a supported
            //    marketplace country. Stale/unsupported ISO codes must never
            //    reach discovery endpoints and produce a misleading empty feed.
            const normalizedStored = normalizeCountryCode(stored);
            const supportedCodes = supportedCodesFrom(list);
            if (normalizedStored && supportedCodes.includes(normalizedStored)) {
                setCountryState(normalizedStored);
                setHydrated(true);
                return;
            }
            // 4) First install: try GPS → profile country → IP detect → default SA.
            let cc = "";
            // 4a) GPS (only if permission already granted — never prompts here)
            cc = await detectCountryByGPS();
            // 4b) Profile country (after login)
            if (!cc) {
                try {
                    const me = await api.get("/auth/me");
                    cc = normalizeCountryCode(me?.data?.country_code);
                } catch (_) {}
            }
            // 4c) IP-based fallback — try our new Geonames detector first
            //     (multi-provider with internal fallback chain), then the
            //     legacy /geo endpoint.
            if (!cc) {
                try {
                    const det = await api.get("/locations/detect-country");
                    cc = normalizeCountryCode(det?.data?.country);
                } catch (_) {}
            }
            if (!cc) {
                try {
                    const det = await api.get("/geo/detect-country");
                    cc = normalizeCountryCode(det?.data?.country);
                } catch (_) {}
            }
            // Offline/device fallback: use the region embedded in the OS locale
            // before falling back to the first configured marketplace country.
            if (!cc) {
                try {
                    const locale = Intl?.DateTimeFormat?.().resolvedOptions?.().locale || "";
                    const region = typeof Intl?.Locale === "function" ? new Intl.Locale(locale).region : locale.match(/[-_]([A-Za-z]{2})$/)?.[1];
                    const regionCode = normalizeCountryCode(region);
                    if (regionCode && supportedCodes.includes(regionCode)) cc = regionCode;
                } catch (_) {}
            }
            cc = normalizeCountryCode(cc);
            if (!supportedCodes.includes(cc)) cc = supportedCodes.includes("SA") ? "SA" : (supportedCodes[0] || "SA");
            setCountryState(cc);
            await AsyncStorage.setItem(STORAGE_KEY, cc).catch(() => {});
            setHydrated(true);
        })();
    }, []);

    // STRICT: localStorage is the source of truth. We DO NOT auto-sync the
    // profile country into storage on every load — that caused refresh to
    // silently snap users back to SA when their stored choice differed from
    // the (stale) value in the DB. The user changes country only via
    // setCountry(), which itself persists to both storage AND profile.



    const setCountry = useCallback(async (code) => {
        const requested = normalizeCountryCode(code);
        const supportedCodes = supportedCodesFrom(countries);
        // Strict isolation: a malformed/unsupported request is a no-op —
        // it must never silently move the user to another country.
        if (!supportedCodes.includes(requested)) return;
        const c = requested;
        await purgeCountryResidue(AsyncStorage, [STORAGE_KEY]);
        setCountryState(c);
        setDataVersion((v) => v + 1);
        await AsyncStorage.setItem(STORAGE_KEY, c).catch(() => {});
        try { await api.put("/users/me", { country_code: c }); } catch (_) {}
    }, [countries]);

    const current = countries.find((c) => normalizeCountryCode(c?.code) === country) || null;

    return (
        <Ctx.Provider value={{ country, setCountry, current, countries, dataVersion, hydrated }}>
            {children}
        </Ctx.Provider>
    );
}

export const useCountry = () => useContext(Ctx) || { country: "", current: null, countries: [], setCountry: () => {}, dataVersion: 0, hydrated: false };
