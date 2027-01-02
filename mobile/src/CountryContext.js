// CountryContext (mobile) — matches web /app/frontend/src/contexts/CountryContext.js.
// STRICT country isolation: the country chosen at signup ALWAYS wins over IP detect.
// The selected country is also injected into every API call by the axios interceptor.
import { createContext, useContext, useEffect, useState, useCallback, useRef } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import api from "./api";
import { clearPublicSnapshots } from "./publicSnapshot";
import { setDialectCountry } from "./I18nContext";
// Country-switch residue purge (see web mirror): previous-country cached
// browse/feed/search data must never render under the new country.
const RESIDUE_KEY = /(listing|feed|search|home|discovery|trending|recent|category|catalog|cache|browse|marketplace|nearby|recommend|compare)/i;
const RESIDUE_WORD = /(^|[_-])(ads|posts|geo)([_-]|$)/i;
const KEEP_KEY = /(token|auth|session|user|lang|theme|hp_country|seen)/i;

// Hardening helpers: storage/API/location values degrade on their own
// instead of crashing init or leaving the provider unhydrated forever.
const safeGet = (obj, key) => {
    try { return obj == null ? undefined : obj[key]; } catch (_) { return undefined; }
};
const safeStr = (value, max) => (typeof value === "string" ? value.slice(0, max) : "");
const safeSet = (setter, value) => { try { setter(value); } catch (_) {} };
async function safeAwait(fn, fallback) {
    try { return await fn(); } catch (_) { return fallback; }
}
function cleanRow(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    let keys = [];
    try { keys = Object.keys(value).slice(0, 50); } catch (_) { return null; }
    const out = {};
    for (const key of keys) {
        if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
        const v = safeGet(value, key);
        if (typeof v === "string") out[key] = v.slice(0, 300);
        else if (v === null || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) out[key] = v;
        else if (Array.isArray(v)) out[key] = v.slice(0, 20).map((item) => (typeof item === "string" ? item.slice(0, 300) : item));
    }
    return out;
}

export async function purgeCountryResidue(storage, keepKeys = []) {
    try {
        const getAllKeys = safeGet(storage, "getAllKeys");
        const multiRemove = safeGet(storage, "multiRemove");
        if (typeof getAllKeys !== "function" || typeof multiRemove !== "function") return 0;
        const keys = await getAllKeys.call(storage);
        if (!Array.isArray(keys)) return 0;
        const keep = new Set();
        if (Array.isArray(keepKeys)) {
            for (let i = 0; i < Math.min(keepKeys.length, 100); i++) {
                let key;
                try { key = keepKeys[i]; } catch (_) { continue; }
                if (typeof key === "string") keep.add(key.slice(0, 512));
            }
        }
        const drop = [];
        for (let i = 0; i < Math.min(keys.length, 5000) && drop.length < 1000; i++) {
            let key;
            try { key = keys[i]; } catch (_) { continue; }
            if (typeof key !== "string" || key.length > 512) continue;
            if ((RESIDUE_KEY.test(key) || RESIDUE_WORD.test(key)) && !KEEP_KEY.test(key) && !keep.has(key)) drop.push(key);
        }
        if (drop.length) await multiRemove.call(storage, drop);
        return drop.length;
    } catch (_) { return 0; }
}

const STORAGE_KEY = "hp_country";
// Mirror of web combined semantics: manual choice (hp_country_manual=1,
// source "explicit") and a signup/profile choice (source "profile"
// without the auto marker) are sticky and always win. Every auto result
// (GPS/IP/device/profile/stored/default) carries hp_country_auto=1 and
// is revalidated on every start; legacy unmarked values revalidate too
// and survive via the stored fallback if detection fails. Strict 7 only.
const SOURCE_KEY = "hp_country_source";
const MANUAL_KEY = "hp_country_manual";
const AUTO_KEY = "hp_country_auto";
// Auto-detection revalidation stamp (web parity): fresh successful
// detect reused 6h; failed detect retries after 15min. Skips the
// GPS/IP chain (and its /geo request) on most cold starts.
const DETECT_KEY = "hp_cc_detect_at";
const DETECT_OK_TTL_MS = 6 * 60 * 60 * 1000;
const DETECT_FAIL_TTL_MS = 15 * 60 * 1000;
const STICKY_SOURCES = new Set(["explicit", "profile"]);
async function persistCountry(code, source) {
    await safeAwait(() => AsyncStorage.setItem(STORAGE_KEY, code), null);
    await safeAwait(() => AsyncStorage.setItem(SOURCE_KEY, source), null);
    if (source === "explicit" || source === "manual") {
        await safeAwait(() => AsyncStorage.setItem(MANUAL_KEY, "1"), null);
        await safeAwait(() => AsyncStorage.removeItem(AUTO_KEY), null);
    } else {
        await safeAwait(() => AsyncStorage.setItem(AUTO_KEY, "1"), null);
        await safeAwait(() => AsyncStorage.removeItem(MANUAL_KEY), null);
    }
}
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
// via String() coercion (e.g. ["EG"] or 123). Rows are deduplicated,
// bounded in count, and their string fields bounded in length.
function cleanCountries(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (let i = 0; i < Math.min(list.length, 500) && out.length < 50; i++) {
        let item;
        try { item = list[i]; } catch (_) { continue; }
        const code = normalizeCountryCode(safeGet(item, "code"));
        if (!code || seen.has(code)) continue;
        const row = cleanRow(item);
        if (!row) continue;
        row.code = code;
        seen.add(code);
        out.push(row);
    }
    return out;
}

function supportedCodesFrom(list) {
    // Strict isolation: exactly the 7 marketplace countries, whatever
    // the API list claims. A poisoned/expanded list must never widen
    // browsing beyond SA/AE/KW/QA/BH/OM/EG.
    const codes = [...new Set(cleanCountries(list).map((item) => normalizeCountryCode(item.code)))]
        .filter((code) => FALLBACK_COUNTRY_CODES.includes(code));
    return codes.length ? codes : FALLBACK_COUNTRY_CODES;
}
export function resolveCountryChoice({ manual, stored, gps, profile, ip, device } = {}) {
    const pick = (v) => { const c = normalizeCountryCode(v); return FALLBACK_COUNTRY_CODES.includes(c) ? c : ""; };
    if (manual && pick(stored)) return { country: pick(stored), source: "manual" };
    if (pick(gps)) return { country: pick(gps), source: "gps" };
    if (pick(ip)) return { country: pick(ip), source: "ip" };
    if (pick(device)) return { country: pick(device), source: "device" };
    if (pick(profile)) return { country: pick(profile), source: "profile" };
    if (pick(stored)) return { country: pick(stored), source: "stored" };
    return { country: "SA", source: "default" };
}

// Try to resolve country from device GPS (no permission prompt forced — we use
// LOW accuracy + getLastKnownPositionAsync first to avoid asking on first run).
async function detectCountryByGPS() {
    try {
        // Use existing permission if granted; do NOT prompt — we don't want a
        // permission popup just for country detection. If denied/unknown, skip.
        const permission = await safeAwait(() => Location.getForegroundPermissionsAsync(), null);
        if (safeGet(permission, "status") !== "granted") return "";
        const last = await safeAwait(() => Location.getLastKnownPositionAsync({}), null);
        const pos = last || await safeAwait(
            () => Location.getCurrentPositionAsync({ accuracy: safeGet(safeGet(Location, "Accuracy"), "Lowest") }),
            null,
        );
        const coords = safeGet(pos, "coords");
        const latitude = Number(safeGet(coords, "latitude"));
        const longitude = Number(safeGet(coords, "longitude"));
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)
                || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return "";
        const places = await safeAwait(
            () => Location.reverseGeocodeAsync({ latitude, longitude }),
            [],
        );
        if (!Array.isArray(places) || !places.length) return "";
        let first;
        try { first = places[0]; } catch (_) { return ""; }
        return normalizeCountryCode(safeGet(first, "isoCountryCode"));
    } catch (_) { return ""; }
}

export function CountryProvider(props) {
    const children = safeGet(props, "children");
    const [country, setCountryState] = useState("");
    const [countries, setCountries] = useState([]);
    const [hydrated, setHydrated] = useState(false);
    // Monotonic counter — bumped on every country change so consumer screens
    // can use it as a useEffect dependency to force a fresh fetch.
    const [dataVersion, setDataVersion] = useState(0);
    // Every resolved/switched country drives the Arabic dialect at
    // once (EG موبايل/دلوقتي <-> Gulf جوال/الحين), not next restart. [i18n-allow: dialect example in comment]
    useEffect(() => { if (country) { try { setDialectCountry(country); } catch (_) {} } }, [country]);
    const busyRef = useRef({});

    useEffect(() => {
        (async () => {
            try {
                // 1) Restore from storage if any (highest priority).
                const stored = await safeAwait(() => AsyncStorage.getItem(STORAGE_KEY), null);
                // 2) Load country list.
                let list = [];
                const response = await safeAwait(() => api.get("/meta/countries"), null);
                const data = safeGet(response, "data");
                list = Array.isArray(data) ? data : (Array.isArray(safeGet(data, "items")) ? safeGet(data, "items") : []);
                list = cleanCountries(list);
                safeSet(setCountries, list);
                // 3) Manual/signup choice always wins (see markers
                //    above); anything else revalidates below.
                const normalizedStored = normalizeCountryCode(stored);
                const supportedCodes = supportedCodesFrom(list);
                const manualFlag = await safeAwait(() => AsyncStorage.getItem(MANUAL_KEY), null);
                const autoFlag = await safeAwait(() => AsyncStorage.getItem(AUTO_KEY), null);
                const source = await safeAwait(() => AsyncStorage.getItem(SOURCE_KEY), null);
                const manual = manualFlag === "1"
                    || (STICKY_SOURCES.has(typeof source === "string" ? source : "")
                        && autoFlag !== "1");
                if (manual && supportedCodes.includes(normalizedStored)) {
                    safeSet(setCountryState, normalizedStored);
                    return;
                }
                if (source === "link" && supportedCodes.includes(normalizedStored)) {
                    // Deep-link country wins this start, then
                    // downgrades to auto "stored" for revalidation.
                    safeSet(setCountryState, normalizedStored);
                    await persistCountry(normalizedStored, "stored");
                    return;
                }
                const detectRaw = await safeAwait(
                    () => AsyncStorage.getItem(DETECT_KEY), null);
                const [detectAtRaw, detectOkRaw] = String(detectRaw || "").split(":");
                const detectAt = Number(detectAtRaw);
                if (supportedCodes.includes(normalizedStored)
                    && Number.isFinite(detectAt) && detectAt > 0
                    && Date.now() - detectAt < (detectOkRaw === "1"
                        ? DETECT_OK_TTL_MS : DETECT_FAIL_TTL_MS)) {
                    safeSet(setCountryState, normalizedStored);
                    return;
                }
                // Show the stored value immediately while revalidating;
                // a changed detection replaces it below.
                if (supportedCodes.includes(normalizedStored)) {
                    safeSet(setCountryState, normalizedStored);
                }
                // 4) Auto: GPS -> IP -> device locale -> profile ->
                //    stored -> SA. Every source is accepted only if in
                //    the strict 7; an unsupported value falls through
                //    instead of blocking the chain. /geo is primary;
                //    /locations (same cf.country signal) is fallback
                //    only when /geo yields nothing usable.
                const pick = (v) => { const c = normalizeCountryCode(v); return supportedCodes.includes(c) ? c : ""; };
                const gps = pick(await detectCountryByGPS());
                let ip = "";
                // Geo-detect cache (web parity, quota audit
                // post-757): reuse a supported IP result for 6h
                // instead of one detect request per cold start.
                if (!gps) {
                    const rawCache = await safeAwait(
                        () => AsyncStorage.getItem("hp_geo_detect_cache"), null);
                    try {
                        const cached = rawCache ? JSON.parse(rawCache) : null;
                        if (cached && pick(cached.code)
                            && Number.isFinite(cached.at)
                            && cached.at <= Date.now()
                            && Date.now() - cached.at < 6 * 60 * 60 * 1000) {
                            ip = pick(cached.code);
                        }
                    } catch (_) {}
                }
                if (!gps && !ip) {
                    const det = await safeAwait(() => api.get("/geo/detect-country"), null);
                    ip = pick(safeGet(safeGet(det, "data"), "country"))
                        || pick(safeGet(safeGet(det, "data"), "country_code"));
                }
                if (!gps && !ip) {
                    const det = await safeAwait(() => api.get("/locations/detect-country"), null);
                    ip = pick(safeGet(safeGet(det, "data"), "country"))
                        || pick(safeGet(safeGet(det, "data"), "country_code"));
                }
                if (ip) {
                    await safeAwait(() => AsyncStorage.setItem(
                        "hp_geo_detect_cache",
                        JSON.stringify({ code: ip, at: Date.now() })), null);
                }
                let device = "";
                try {
                    const locale = safeStr(Intl?.DateTimeFormat?.().resolvedOptions?.().locale, 64);
                    const region = typeof Intl?.Locale === "function" ? new Intl.Locale(locale).region : locale.match(/[-_]([A-Za-z]{2})$/)?.[1];
                    device = pick(region);
                } catch (_) {}
                let profile = "";
                if (!gps && !ip && !device) {
                    // Cached profile only: AuthContext already owns
                    // the /auth/me restore; a second one here was a
                    // duplicate cold-start request.
                    const rawCached = await safeAwait(
                        () => AsyncStorage.getItem("hp_cached_user"), null);
                    try {
                        profile = pick(safeGet(
                            JSON.parse(rawCached || "null"), "country_code"));
                    } catch (_) { profile = ""; }
                }
                const { country: cc, source: ccSource } = resolveCountryChoice({
                    manual: false, stored: pick(normalizedStored), gps, profile, ip, device,
                });
                if (cc !== normalizedStored && normalizedStored) {
                    await purgeCountryResidue(AsyncStorage, [STORAGE_KEY, SOURCE_KEY, MANUAL_KEY, AUTO_KEY]);
                    // In-memory public snapshot too: residue purge
                    // removes the key, but the cache instance would
                    // resurrect old-country entries on its next put.
                    await safeAwait(() => clearPublicSnapshots(), null);
                    safeSet(setDataVersion, (v) => {
                        const n = Number(v);
                        return (Number.isFinite(n) ? Math.min(1000000000, Math.max(0, Math.floor(n))) : 0) + 1;
                    });
                }
                await safeAwait(() => AsyncStorage.setItem(
                    DETECT_KEY, `${Date.now()}:${gps || ip ? 1 : 0}`), null);
                safeSet(setCountryState, cc);
                await persistCountry(cc, ccSource);
            } catch (_) {
                // Init must never strand the app unhydrated.
            } finally {
                safeSet(setHydrated, true);
            }
        })();
    }, []);

    // STRICT: localStorage is the source of truth. We DO NOT auto-sync the
    // profile country into storage on every load — that caused refresh to
    // silently snap users back to SA when their stored choice differed from
    // the (stale) value in the DB.
    //
    // S10 (U-120): browse country and account country are separate.
    // setCountry() changes ONLY what this device browses; it must never
    // write the account (the old PUT /users/me silently moved the
    // account and wiped its city). Moving the account is the explicit
    // moveAccountCountry() below, called only from account settings
    // after a warning confirmation.

    const setCountry = useCallback((code, opts) => {
        // Deep-link country applies for this visit only (source
        // "link", auto): never a permanent manual pin.
        const source = opts && opts.source === "link" ? "link" : "explicit";
        const requested = normalizeCountryCode(code);
        const supportedCodes = supportedCodesFrom(countries);
        // Strict isolation: a malformed/unsupported request is a no-op —
        // it must never silently move the user to another country.
        if (!supportedCodes.includes(requested)) return Promise.resolve();
        let busy = {};
        try { busy = busyRef.current && typeof busyRef.current === "object" ? busyRef.current : {}; } catch (_) { busy = {}; }
        try { busyRef.current = busy; } catch (_) {}
        if (busy[requested]) return busy[requested];
        const promise = (async () => {
            const c = requested;
            await purgeCountryResidue(AsyncStorage, [STORAGE_KEY, SOURCE_KEY, MANUAL_KEY, AUTO_KEY]);
            await safeAwait(() => clearPublicSnapshots(), null);
            safeSet(setCountryState, c);
            safeSet(setDataVersion, (v) => {
                const n = Number(v);
                return (Number.isFinite(n) ? Math.min(1000000000, Math.max(0, Math.floor(n))) : 0) + 1;
            });
            await persistCountry(c, source);
            // Browse-only: no server write. Account country and city
            // stay exactly as they were.
        })();
        busy[requested] = promise;
        const clear = () => { if (busy[requested] === promise) delete busy[requested]; };
        promise.then(clear, clear);
        return promise;
    }, [countries]);

    // Explicit account move (settings only, after warning): writes
    // the account country on the server — which clears the account
    // city server-side — then aligns browse country with it.
    // Throws on failure so the UI never claims a move that failed.
    const moveAccountCountry = useCallback(async (code) => {
        const requested = normalizeCountryCode(code);
        const supportedCodes = supportedCodesFrom(countries);
        if (!supportedCodes.includes(requested)) {
            throw new Error("unsupported_country");
        }
        // country_code alone is only the BROWSE preference on the
        // server (gap-routes updateMe): sending it here claimed a
        // transfer that never happened. The account move needs the
        // explicit pair, confirmed by the settings warning dialog.
        const { data } = await api.put("/users/me", {
            account_country_code: requested,
            confirm_country_transfer: true,
        });
        if (!data || typeof data !== "object"
            || data.country_code !== requested
            || data.account_country_transferred !== true) {
            throw new Error("country_transfer_unconfirmed");
        }
        await setCountry(requested);
        // requires_relogin: the server revoked every session on
        // transfer; the caller signs out instead of refreshing a
        // dead session.
        return data;
    }, [countries, setCountry]);

    const cleanList = cleanCountries(countries);
    const cleanCountry = normalizeCountryCode(country);
    const current = cleanList.find((c) => normalizeCountryCode(c?.code) === cleanCountry) || null;
    const versionNumber = Number(dataVersion);

    return (
        <Ctx.Provider value={{
            country: cleanCountry,
            setCountry,
            moveAccountCountry,
            current,
            countries: cleanList,
            dataVersion: Number.isFinite(versionNumber) ? Math.min(1000000000, Math.max(0, Math.floor(versionNumber))) : 0,
            hydrated: hydrated === true,
        }}>
            {children}
        </Ctx.Provider>
    );
}

export const useCountry = () => {
    let ctx = null;
    try { ctx = useContext(Ctx); } catch (_) { ctx = null; }
    const list = cleanCountries(safeGet(ctx, "countries"));
    const country = normalizeCountryCode(safeGet(ctx, "country"));
    const rawCurrent = cleanRow(safeGet(ctx, "current"));
    const version = Number(safeGet(ctx, "dataVersion"));
    return {
        country,
        current: rawCurrent && normalizeCountryCode(rawCurrent.code)
            ? { ...rawCurrent, code: normalizeCountryCode(rawCurrent.code) }
            : (list.find((c) => c.code === country) || null),
        countries: list,
        setCountry: typeof safeGet(ctx, "setCountry") === "function" ? safeGet(ctx, "setCountry") : () => {},
        moveAccountCountry: typeof safeGet(ctx, "moveAccountCountry") === "function"
            ? safeGet(ctx, "moveAccountCountry")
            : async () => { throw new Error("unsupported_country"); },
        dataVersion: Number.isFinite(version) ? Math.min(1000000000, Math.max(0, Math.floor(version))) : 0,
        hydrated: safeGet(ctx, "hydrated") === true,
    };
};
