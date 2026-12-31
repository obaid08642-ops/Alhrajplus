/**
 * Mobile i18n — 6 languages (ar, en, hi, ur, bn, fr) matching the web app.
 * Persisted to AsyncStorage. Pages must call `t("key")` for UI text and
 * must pass `?lang=` to backend endpoints that return translatable data
 * (currently /meta/categories).
 */
import { createContext, useContext, useEffect, useState, useCallback } from "react";
import { dialectize } from "./dialect";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { I18nManager, View } from "react-native";
import * as Localization from "expo-localization";

const I18nCtx = createContext(null);
const DEVICE_LANGS = Object.freeze({ ar: "ar", en: "en", hi: "hi", ur: "ur", bn: "bn", fr: "fr" });
function languageFromLocale(locale) {
    if (typeof locale !== "string" || locale.length > 64) return null;
    const base = locale.toLowerCase().split("-")[0].split("_")[0];
    // Own keys only: "__proto__"/"constructor" locales used to resolve
    // through Object.prototype and return a non-string "language".
    return Object.prototype.hasOwnProperty.call(DEVICE_LANGS, base)
        ? DEVICE_LANGS[base] : null;
}

// Owner rule (2026-12-31), mirrors web: supported device language wins;
// detected-but-unsupported falls back to English; detection failure
// (no valid tag) falls back to Arabic. Manual choice overrides (below).
export function resolveDeviceLanguage(candidates) {
    let sawValidTag = false;
    for (const raw of Array.isArray(candidates) ? candidates.slice(0, 32) : []) {
        if (typeof raw !== "string" || raw.length > 64) continue;
        const base = raw.trim().toLowerCase().split("-")[0].split("_")[0];
        if (!/^[a-z]{2,3}$/.test(base)) continue;
        sawValidTag = true;
        const lang = languageFromLocale(raw);
        if (lang) return lang;
    }
    return sawValidTag ? "en" : "ar";
}

function detectDeviceLanguage() {
    try {
        // Expo reads the native device preference on Android and iOS; Intl remains
        // a web-compatible fallback for Expo web or constrained runtimes.
        const locales = Localization.getLocales?.();
        const candidates = (Array.isArray(locales) ? locales.slice(0, 32) : [])
            .flatMap((l) => [l?.languageCode, l?.languageTag]);
        if (!candidates.some((c) => typeof c === "string" && c)) {
            candidates.push(Intl?.DateTimeFormat?.().resolvedOptions?.().locale);
        }
        return resolveDeviceLanguage(candidates);
    } catch (_) { return "ar"; }
}

// --- Translation tables ------------------------------------------------------
// Keys mirror the web app: Arabic canonical form is the lookup key, so a
// `tr()` call is identical to the web flow.
// Split by language into src/i18n/<lang>.js (merged STRINGS +
// SHARED_UI_STRINGS projection, STRINGS winning on overlap — the exact
// precedence t()/tr() used before). Only the active language's dictionary
// module is required, so cold start no longer evaluates all five tables
// (~920 KB source); Arabic needs no dictionary at all because the Arabic
// source text is the key. Metro caches required modules, so switching back
// to a language already used in the session is free.
// Keep dictionaries in sync with the canonical web table via
// `python3 tools/i18n_mobile.py sync`.
const TABLE_LOADERS = {
    en: () => require("./i18n/en"),
    ur: () => require("./i18n/ur"),
    hi: () => require("./i18n/hi"),
    bn: () => require("./i18n/bn"),
    fr: () => require("./i18n/fr"),
};
const _tables = {};
function loadTable(lang) {
    // hasOwnProperty, not truthiness: a corrupt stored language such as
    // "__proto__"/"constructor" must not resolve through Object.prototype.
    if (!Object.prototype.hasOwnProperty.call(TABLE_LOADERS, lang)) return null;
    if (!_tables[lang]) {
        try {
            const loaded = TABLE_LOADERS[lang]();
            _tables[lang] = loaded && typeof loaded === "object" ? loaded : {};
        } catch (_) { return {}; } // not cached: a transient load failure may retry
    }
    return _tables[lang];
}


const KEY = "hp_lang";
const MANUAL_KEY = "hp_lang_manual";
const SUPPORTED = Object.freeze(["auto", "ar", "en", "hi", "ur", "bn", "fr"]);
let _currentLang = "ar";
let _currentTable = null;
// Status/UI emoji cleanup (deferred item 3): Arabic source strings double as
// i18n keys, and many keys/values embed a status emoji (check-mark /
// warning-sign prefixed sentences). Renaming those keys would churn the canonical table, all
// five language chunks and the mobile table, and any missed call site would
// silently fall back to Arabic. Safest route: keep every key byte-identical
// (lookup happens on the original string) and strip pictographs from the
// *rendered* result only. Standalone UI glyphs are lucide icons at the call
// site; country flags and chat reaction/protocol emoji never pass through
// tr()/t(), so they are unaffected.
const STATUS_EMOJI = /[\u{1F000}-\u{1FAFF}\u25A0-\u27BF\u2B00-\u2BFF\u2300-\u23FF\u203C\u2049\u2122\u2139\u2194-\u21AA\u2934\u2935\u3030\u303D\u3297\u3299\uFE0F\u20E3]/gu;
const STATUS_EMOJI_LEAD = new RegExp(`^(\\s*)(?:${STATUS_EMOJI.source})+\\s?`, "u");
const STATUS_EMOJI_TAIL = new RegExp(`\\s?(?:${STATUS_EMOJI.source})+(\\s*)$`, "u");
// Pure function called by every t()/tr() on every render — memoize short
// UI strings (bounded cache, cleared when full) instead of running five
// regex passes per call. Output is byte-identical to the uncached path.
const _stripCache = new Map();
export function stripStatusEmoji(text) {
    if (typeof text !== "string" || !text) return text;
    const cacheable = text.length <= 200;
    if (cacheable) {
        const hit = _stripCache.get(text);
        if (hit !== undefined) return hit;
    }
    const out = text
        .replace(STATUS_EMOJI_LEAD, "$1")
        .replace(STATUS_EMOJI_TAIL, "$1")
        .replace(STATUS_EMOJI, "")
        .replace(/[ \t]{2,}/g, " ")
        .replace(/ ([،,.!؟?؛;:])/g, "$1");
    if (cacheable) {
        if (_stripCache.size >= 3000) _stripCache.clear();
        _stripCache.set(text, out);
    }
    return out;
}

export function currentLang() { return _currentLang; }
let _dialectCountry = "";
const _dialectListeners = new Set();
export function setDialectCountry(cc) {
    // Only a real 2-letter country code; objects/huge/bidi values used
    // to become "[object Object]"-style dialect keys.
    const clean = typeof cc === "string" ? cc.trim().toUpperCase() : "";
    const next = /^[A-Z]{2}$/.test(clean) ? clean : "";
    if (next === _dialectCountry) return;
    _dialectCountry = next;
    // Country switch repaints Arabic in the new dialect immediately;
    // before this, dialect froze on the boot country for the session.
    _dialectListeners.forEach((fn) => { try { fn(next); } catch (_) {} });
}
export function currentDialectCountry() { return _dialectCountry; }
// Own string entries only: table["constructor"]/"__proto__" used to
// return inherited functions/objects, and a non-string dictionary
// value crashed React rendering. Anything else falls back to the key.
function tableLookup(table, key) {
    if (!table || typeof table !== "object") return null;
    if (!Object.prototype.hasOwnProperty.call(table, key)) return null;
    const value = table[key];
    return typeof value === "string" && value ? value : null;
}
function dialectSafe(key) {
    try {
        const out = dialectize(key, _dialectCountry);
        return typeof out === "string" ? out : key;
    } catch (_) { return key; }
}

// Global translator for utility files (helpers, axios interceptors, etc.) that
// can't use the useI18n() hook. Falls back to the original Arabic key if no
// translation is found — same behavior as t() inside components.
export function tr(key) {
    if (typeof key !== "string" || !key) return key;
    if (_currentLang === "ar") return stripStatusEmoji(dialectSafe(key));
    const table = _currentTable || loadTable(_currentLang);
    const hit = tableLookup(table, key);
    return stripStatusEmoji(hit || dialectSafe(key));
}

export function I18nProvider({ children }) {
    const [lang, setLangState] = useState(() => detectDeviceLanguage());
    const [dialectCountry, setDialectCountryState] = useState(() => _dialectCountry);
    useEffect(() => {
        const onCountry = (cc) => setDialectCountryState(cc);
        _dialectListeners.add(onCountry);
        setDialectCountryState(_dialectCountry);
        return () => { _dialectListeners.delete(onCountry); };
    }, []);

    useEffect(() => {
        (async () => {
            // Storage failure must not kill language init: fall back to the
            // device language (same guard style as ThemeContext/ratingPrompt).
            let saved = null;
            let manual = false;
            try {
                saved = await AsyncStorage.getItem(KEY);
                setDialectCountry(await AsyncStorage.getItem("hp_country").catch(() => ""));
                manual = (await AsyncStorage.getItem(MANUAL_KEY)) === "1";
            } catch (_) {}
            const initial = manual && saved && SUPPORTED.includes(saved) ? saved : detectDeviceLanguage();
            _currentTable = loadTable(initial);
            setLangState(initial);
            _currentLang = initial;
            if (initial !== saved) await AsyncStorage.setItem(KEY, initial).catch(() => {});
            if (initial && SUPPORTED.includes(initial)) {
                // Make sure the layout direction matches the persisted language
                // even when the system locale differs from the user choice.
                const wantRTL = (initial === "ar" || initial === "ur");
                try {
                    if (I18nManager.isRTL !== wantRTL) {
                        I18nManager.allowRTL(wantRTL);
                        I18nManager.forceRTL(wantRTL);
                    }
                } catch (_) {}
            }
        })();
    }, []);

    const setLang = useCallback(async (l) => {
        if (!SUPPORTED.includes(l)) return;
        const next = l === "auto" ? detectDeviceLanguage() : l;
        if (!SUPPORTED.includes(next) || next === "auto") return;
        if (l === "auto") await AsyncStorage.removeItem(MANUAL_KEY).catch(() => {});
        else await AsyncStorage.setItem(MANUAL_KEY, "1").catch(() => {});
        _currentTable = loadTable(next);
        setLangState(next);
        _currentLang = next;
        await AsyncStorage.setItem(KEY, next).catch(() => {});
        // D1: sync the pick to the server profile (notification language)
        // when logged in. Lazy require avoids an import cycle (api.js imports
        // tr() from this module); fire-and-forget so the RTL reload below and
        // the pick itself never wait on the network.
        try { require("./api").syncProfileLanguage?.(next); } catch (_) {}
        try {
            const wantRTL = (next === "ar" || next === "ur");
            if (I18nManager.isRTL !== wantRTL) {
                I18nManager.allowRTL(wantRTL);
                I18nManager.forceRTL(wantRTL);
                // OTA updates are owner-gated off (no expo-updates
                // dependency); the provider soft remount repaints RTL.
            }
        } catch (_) {}
    }, []);

    // Translate by canonical Arabic key. Pass-through for ar; fall back to key itself.
    const t = useCallback((key) => {
        if (typeof key !== "string" || !key) return key;
        if (lang === "ar") return stripStatusEmoji(dialectSafe(key));
        const table = loadTable(lang);
        const hit = tableLookup(table, key);
        return stripStatusEmoji(hit || dialectSafe(key));
    }, [lang, dialectCountry]);
    // Keep the module-level tr() in lockstep with the rendered language
    // (initial device language included, before the storage effect lands).
    _currentLang = lang;
    _currentTable = loadTable(lang);

    return <I18nCtx.Provider value={{ lang, setLang, t, supported: SUPPORTED }}>
        {/* `key={lang}` triggers a SOFT remount of the entire tree whenever
            the user picks a new language. This forces every screen to
            re-render with the new translations + RTL/LTR direction without
            requiring a native app reload (Expo Go-safe). */}
        <View style={{ flex: 1 }} key={lang}>{children}</View>
    </I18nCtx.Provider>;
}

export const useI18n = () => useContext(I18nCtx) || { lang: "ar", setLang: () => {}, t: (k) => (typeof k === "string" ? stripStatusEmoji(dialectSafe(k)) : k), supported: SUPPORTED, dialectCountry: _dialectCountry };
