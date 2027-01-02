import { useState, useEffect, useRef } from "react";
import { trackEvent as rawTrackEvent } from "@/lib/analytics";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Eye, EyeOff, Mail, Lock, User, Phone, Globe, MapPin, ArrowLeft, TriangleAlert } from "lucide-react";
import { useAuth as rawUseAuth } from "@/contexts/AuthContext";
import { useCountry as rawUseCountry } from "@/contexts/CountryContext";
import { useI18n as rawUseI18n, tr as rawTr } from "@/contexts/I18nContext";
import rawApi, { API_BASE, formatApiError as rawFormatApiError } from "@/lib/api";
import { markOAuthPending as rawMarkOAuthPending } from "@/lib/oauthPending";
import { oauthStartUrl } from "@/lib/oauthStart";
import { toast as rawToast } from "sonner";
import { toLatinDigits as rawToLatinDigits } from "@/lib/latinDigits";
import { referralOpenPayload } from "@/lib/earnedCoins";
import { sanitizeReturnTo as rawSanitizeReturnTo, PENDING_ACTION_KEY, parsePendingAction as rawParsePendingAction, resolvePendingAction as rawResolvePendingAction } from "@/lib/guestGate";
import { formatAuthError, callbackErrorKey } from "@/lib/authErrors";
import { cleanCapabilities, anySocial, anySignIn, EMPTY_CAPABILITIES } from "@/lib/authCapabilities";
import { validateNewPassword, passwordStrength as policyStrength, PASSWORD_MAX } from "@/lib/passwordPolicy";
import useFocusOnMount from "@/hooks/useFocusOnMount";
import { Button } from "@/components/ui";

const BIDI_RE = /[\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c\ufeff\u{e0000}-\u{e007f}]/gu;
function safeStr(v, max = 300) { try { if (typeof v !== "string") return ""; return v.replace(BIDI_RE, "").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "").slice(0, max); } catch (_) { return ""; } }
function isObj(v) { try { return !!v && typeof v === "object" && !Array.isArray(v); } catch (_) { return false; } }
function get(o, k) { try { return o == null ? undefined : o[k]; } catch (_) { return undefined; } }
function hasOwn(o, k) { try { return !!o && Object.prototype.hasOwnProperty.call(o, k); } catch (_) { return false; } }
function prevent(e) { try { const f = get(e, "preventDefault"); if (typeof f === "function") f.call(e); } catch (_) {} }
function eventValue(e) { try { const v = get(get(e, "target"), "value"); return typeof v === "string" ? v : ""; } catch (_) { return ""; } }
function safeInternalPath(v) { try { const x = safeStr(v, 2048).trim(); if (!x.startsWith("/") || x.startsWith("//") || /[\s\\\u0000-\u001f]/.test(x)) return ""; const low = x.toLowerCase(); if (low.startsWith("/%2f") || low.startsWith("/%5c")) return ""; return x; } catch (_) { return ""; } }
function safeUrl(v) { try { const x = safeStr(v, 2048).trim(); if (!x || /[\s\\]/.test(x)) return ""; const u = new URL(x); return u.protocol === "https:" && u.hostname && !u.username && !u.password ? u.href : ""; } catch (_) { return ""; } }
function safeEmail(v) { const x = safeStr(v, 254).trim(); return x.length <= 254 && /^[^\s@\u0000-\u001f]+@[^\s@\u0000-\u001f]+\.[^\s@\u0000-\u001f]+$/.test(x) ? x : ""; }
function safeCode(v) { return toLatinDigits(safeStr(v, 128)).replace(/[^A-Za-z0-9-]/g, "").slice(0, 64); } // Arabic-Indic digits from an Arabic keyboard are the same code; stripping them first emptied the OTP/MFA input
function safeToken(v) { const x = typeof v === "string" ? v : ""; return /^[A-Za-z0-9._~-]{1,512}$/.test(x) ? x : ""; }
function clampPhoneLen(v) { try { if (typeof v === "boolean" || v == null || typeof v === "object") return 9; const n = typeof v === "string" ? (/^\d{1,3}$/.test(v.trim()) ? Number(v.trim()) : NaN) : Number(v); return Number.isFinite(n) ? Math.max(6, Math.min(15, Math.floor(n))) : 9; } catch (_) { return 9; } }
const LANGS = ["auto", "ar", "en", "ur", "hi", "bn", "fr"];
const OAUTH_PATHS = { google: "/auth/google/start", apple: "/auth/apple/start", x: "/auth/x/start", snapchat: "/auth/snapchat/start" };
function tr(v) { const key = safeStr(v, 2000); try { const r = rawTr(key); return typeof r === "string" && r ? safeStr(r, 2000) : key; } catch (_) { return key; } }
function trackEvent(name) { try { const n = safeStr(name, 64); if (/^[a-z0-9_]{1,64}$/.test(n)) rawTrackEvent(n); } catch (_) {} }
function toLatinDigits(v) { const x = typeof v === "string" ? v : ""; try { const r = rawToLatinDigits(x); return typeof r === "string" ? r : x; } catch (_) { return x; } }
function extractDetail(d, depth = 0) { try { if (typeof d === "string") return safeStr(d, 500); if (depth > 2) return ""; if (Array.isArray(d)) return d.slice(0, 5).map((it) => extractDetail(it, depth + 1)).filter(Boolean).join(" ").slice(0, 500); if (isObj(d)) { for (const k of ["msg", "message", "detail"]) { const r = extractDetail(get(d, k), depth + 1); if (r) return r; } } return ""; } catch (_) { return ""; } }
function formatApiError(detail) { try { const r = rawFormatApiError(detail); if (typeof r === "string" && r && !r.includes("[object")) return safeStr(r, 500); } catch (_) {} return extractDetail(detail); }
function redactText(v) { return safeStr(v, 500).replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]").replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, "[redacted]").replace(/\b(token|access_token|refresh_token|password|secret|otp|code)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]").slice(0, 500); }
function errMsg(e) { try { return redactText(formatAuthError(e, tr)); } catch (_) { return tr("حدث خطأ. حاول مرة أخرى."); } }
function maskEmail(v) { const x = safeEmail(v); if (!x) return ""; const [local, domain] = x.split("@"); return `${local.slice(0, 2)}•••@${domain}`; }
function stripSensitiveParams(path) { const q = path.indexOf("?"); if (q < 0) return path; const base = path.slice(0, q); const rest = path.slice(q + 1); const hashAt = rest.indexOf("#"); const query = hashAt >= 0 ? rest.slice(0, hashAt) : rest; const hash = hashAt >= 0 ? rest.slice(hashAt) : ""; const kept = query.split("&").filter((pair) => { const k = pair.split("=")[0].toLowerCase(); return pair && !["token","access_token","refresh_token","password","secret","otp","code"].includes(k); }); return base + (kept.length ? "?" + kept.join("&") : "") + hash; }
// NO fallback to the raw value: guestGate rejecting a target
// (/login?returnTo=..., /sa/login, /auth/callback, encoded forms)
// is the decision. Re-accepting it here was the login back-loop:
// the nested returnTo survived, re-encoded on every forgot/
// register/reload hop and grew until it hit the length cap.
function sanitizeReturnTo(v) { const x = safeStr(v, 2048); try { const r = safeInternalPath(rawSanitizeReturnTo(x)); return r ? stripSensitiveParams(r) : ""; } catch (_) { return ""; } }
function authBase(returnTo) { const re = /^\/(sa|ae|kw|qa|bh|om|eg)(?=\/|$)/; try { const m = re.exec(window.location.pathname || ""); if (m) return "/" + m[1]; } catch (_) {} const r = re.exec(typeof returnTo === "string" ? returnTo : ""); return r ? "/" + r[1] : ""; }
function parsePendingAction(v) { try { if (typeof v !== "string" || v.length > 8192) return null; const r = rawParsePendingAction(v); return isObj(r) ? r : null; } catch (_) { return null; } }
function resolvePendingAction(pending, user) { try { const r = rawResolvePendingAction(isObj(pending) ? pending : null, user); if (!isObj(r)) return null; const dest = safeInternalPath(get(r, "returnTo")); return dest ? { returnTo: dest } : null; } catch (_) { return null; } }
function markOAuthPending(provider) { try { if (hasOwn(OAUTH_PATHS, provider)) rawMarkOAuthPending(provider); } catch (_) {} }
const toast = { error: (m) => { try { const f = get(rawToast, "error"); if (typeof f === "function") f.call(rawToast, safeStr(m, 500)); } catch (_) {} } };
const API_PATHS = ["/auth/providers", "/auth/google/start", "/auth/apple/start", "/auth/x/start", "/auth/snapchat/start", "/auth/forgot-password", "/auth/reset-password", "/meta/countries"];
async function apiCall(method, path, body, config) { if (!API_PATHS.includes(path)) throw new Error(""); const f = get(rawApi, method); if (typeof f !== "function") throw new Error(""); const res = method === "get" ? await f.call(rawApi, path, config) : await f.call(rawApi, path, body); return { data: get(res, "data") }; }
const api = { get: (path, config) => apiCall("get", path, undefined, config), post: (path, body) => apiCall("post", path, body) };
function useAuth() { let raw = null; try { raw = rawUseAuth(); } catch (_) { raw = null; } const wrap = (k) => { const f = get(raw, k); return async (...args) => { if (typeof f !== "function") throw new Error(""); return f.apply(raw, args); }; }; const mc = get(raw, "mfaChallenge"); return { login: wrap("login"), register: wrap("register"), requestEmailOtp: wrap("requestEmailOtp"), verifyEmailOtp: wrap("verifyEmailOtp"), stagingLogin: wrap("stagingLogin"), loginWithTelegram: wrap("loginWithTelegram"), verifyMfa: wrap("verifyMfa"), clearMfaChallenge: () => { try { const f = get(raw, "clearMfaChallenge"); if (typeof f === "function") f.call(raw); } catch (_) {} }, mfaChallenge: mc === true || isObj(mc) || (typeof mc === "string" && mc.length > 0) ? mc : null }; }
function useI18n() { let raw = null; try { raw = rawUseI18n(); } catch (_) { raw = null; } const rawT = get(raw, "t"); return { lang: safeStr(get(raw, "lang"), 16), setLang: (l) => { try { const f = get(raw, "setLang"); if (LANGS.includes(l) && typeof f === "function") f.call(raw, l); } catch (_) {} }, available: get(raw, "available"), isAutoLanguage: get(raw, "isAutoLanguage") === true, t: (k) => { const key = safeStr(k, 64); try { const r = typeof rawT === "function" ? rawT.call(raw, key) : ""; return typeof r === "string" && r ? safeStr(r, 500) : key; } catch (_) { return key; } }, tr }; }
function useSafeNavigate() { const raw = useNavigate(); return (to, opts) => { const dest = safeInternalPath(to) || "/"; try { if (typeof raw === "function") raw(dest, isObj(opts) && opts.replace === true ? { replace: true } : undefined); } catch (_) {} }; }
function useSafeSearchParams() { const raw = useSearchParams(); let params = null; try { params = Array.isArray(raw) ? raw[0] : null; } catch (_) { params = null; } const safeParams = { get: (k) => { if (!["returnTo", "ref", "token", "error"].includes(k)) return null; try { const f = get(params, "get"); const v = typeof f === "function" ? f.call(params, k) : null; return typeof v === "string" ? safeStr(v, k === "token" ? 4096 : k === "ref" ? 64 : 2048) : null; } catch (_) { return null; } } }; return [safeParams, () => {}]; }
// Honest capabilities (S10): only server-confirmed paths render.
// A failed fetch is an explicit error state with retry, never a
// silent disappearance that looks like "no social login exists".
function useCapabilities() {
    const [cap, setCap] = useState(EMPTY_CAPABILITIES);
    const [failed, setFailed] = useState(false);
    const [nonce, setNonce] = useState(0);
    useEffect(() => {
        let cancelled = false;
        api.get("/auth/providers")
            .then((res) => { if (!cancelled) { setCap(cleanCapabilities(get(res, "data"))); setFailed(false); } })
            .catch(() => { if (!cancelled) { setCap(EMPTY_CAPABILITIES); setFailed(true); } });
        return () => { cancelled = true; };
    }, [nonce]);
    return { cap, failed, retry: () => setNonce((n) => n + 1) };
}
function CapabilitiesNotice({ failed, retry }) {
    if (!failed) return null;
    return (
        <div data-testid="providers-error" className="rounded-xl bg-[var(--warning)]/10  border border-[var(--warning)]/40 p-3 text-xs text-[var(--text)] font-arabic-body mb-3 flex items-center gap-2">
            <span className="flex-1">{tr("تعذر التحقق من وسائل الدخول المتاحة حالياً.")}</span>
            <button type="button" data-testid="providers-retry" onClick={retry} className="font-bold text-[var(--primary-text)]">{tr("إعادة المحاولة")}</button>
        </div>
    );
}
const SUPPORTED_COUNTRIES = ["EG", "SA", "AE", "KW", "QA", "BH", "OM"];
const COUNTRY_DIAL = { EG: "+20", SA: "+966", AE: "+971", KW: "+965", QA: "+974", BH: "+973", OM: "+968" }; // i18n-data: dial codes
const COUNTRY_PHONE_LEN = { EG: 10, SA: 9, AE: 9, KW: 8, QA: 8, BH: 8, OM: 8 };
// The active browsing country (URL prefix / stored choice / IP detect
// via CountryContext) is the signup default — an Egypt-context visitor
// must not be defaulted to Saudi Arabia. "" while detection is pending.
function useContextCountry() {
    let raw = null;
    try { raw = rawUseCountry(); } catch (_) { raw = null; }
    const code = safeStr(get(raw, "country"), 8).trim().toUpperCase();
    return SUPPORTED_COUNTRIES.includes(code) ? code : "";
}
function cleanCountries(raw) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) { arr = []; } for (const it of arr.slice(0, 300)) { try { if (!isObj(it)) continue; const code = safeStr(get(it, "code"), 8).trim().toUpperCase(); if (!/^[A-Z]{2}$/.test(code) || seen.has(code)) continue; seen.add(code); const pc = safeStr(get(it, "phone_code"), 8).trim(); const cities = [], cseen = new Set(); const rawCities = get(it, "cities"); if (Array.isArray(rawCities)) for (const ct of rawCities.slice(0, 500)) { try { const nm = safeStr(isObj(ct) ? get(ct, "name_ar") : ct, 100).trim(); if (nm && !cseen.has(nm)) { cseen.add(nm); cities.push({ name_ar: nm }); } } catch (_) {} } out.push({ code, phone_code: /^\+\d{1,5}$/.test(pc) ? pc : "", phone_length: clampPhoneLen(get(it, "phone_length")), cities, flag: safeStr(get(it, "flag"), 16), name_ar: safeStr(get(it, "name_ar"), 100) }); } catch (_) {} } return out; }
function cleanFormState(raw) { const f = isObj(raw) ? raw : {}; const cc = safeStr(get(f, "country_code"), 8).trim().toUpperCase(); return { name: safeStr(get(f, "name"), 100), email: safeStr(get(f, "email"), 254), password: typeof get(f, "password") === "string" ? get(f, "password").slice(0, 1024) : "", phone: safeStr(get(f, "phone"), 32).replace(/\D/g, "").slice(0, 15), country_code: /^[A-Z]{2}$/.test(cc) ? cc : "SA", city: safeStr(get(f, "city"), 100) }; }
function storedIdOk(v, key) { return typeof v === "string" && v.length <= 160 && new RegExp("^" + key + "_[A-Za-z0-9_-]{8,140}$").test(v); }
function makeStoredId(key) { let value = null; try { value = localStorage.getItem(key); } catch (_) {} if (storedIdOk(value, key)) return value; let suffix = ""; try { const c = typeof crypto !== "undefined" ? crypto : null; const u = c && typeof c.randomUUID === "function" ? c.randomUUID() : ""; if (typeof u === "string" && /^[A-Za-z0-9-]{8,64}$/.test(u)) suffix = u; } catch (_) {} if (!suffix) { try { suffix = Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 14); } catch (_) { suffix = "web_session_id"; } } value = key + "_" + suffix; try { localStorage.setItem(key, value); } catch (_) {} return value; }

// Register phone input: Arabic/Persian digits must survive (\D alone
// strips them), and a pasted international form (+966…, 00966…)
// for the selected country is the same subscriber number — strip the
// dial code instead of letting maxLength truncate it into a wrong
// number. A leading trunk 0 on an over-length national number goes too.
function normalizePhoneInput(value, dialCode, phoneLength) {
    let digits = toLatinDigits(typeof value === "string" ? value.slice(0, 64) : "").replace(/\D/g, "");
    const dial = (typeof dialCode === "string" || typeof dialCode === "number" ? String(dialCode) : "").replace(/\D/g, "").slice(0, 5);
    const len = clampPhoneLen(phoneLength);
    if (digits.startsWith("00")) digits = digits.slice(2);
    if (dial && digits.length > len && digits.startsWith(dial)
        && digits.length - dial.length <= len) {
        digits = digits.slice(dial.length);
    }
    if (digits.length === len + 1 && digits.startsWith("0")) digits = digits.slice(1);
    return digits.slice(0, len);
}

// Floating language switcher for the unauthenticated screens. Placed at the top-
// left of every Auth card so visitors can pick their language before signing in.
function LangButton() {
    const i18n = useI18n();
    const rawLang = get(i18n, "lang");
    const safeLang = LANGS.includes(rawLang) ? rawLang : "ar";
    const safeIsAuto = get(i18n, "isAutoLanguage") === true;
    const safeAvailable = (() => { const a = get(i18n, "available"); const out = []; if (Array.isArray(a)) for (const l of a.slice(0, 20)) { try { if (LANGS.includes(l) && !out.includes(l)) out.push(l); } catch (_) {} } return out; })();
    const safeSetLang = (l) => { try { const f = get(i18n, "setLang"); if (LANGS.includes(l) && typeof f === "function") f(l); } catch (_) {} };
    const [open, setOpen] = useState(false);
    const safeOpen = open === true; const available = safeAvailable; const lang = safeLang;
    const langWrapRef = useRef(null);
    useEffect(() => {
        if (!safeOpen) return undefined;
        const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
        const onDoc = (e) => {
            try {
                if (langWrapRef.current && e
                    && !langWrapRef.current.contains(e.target)) setOpen(false);
            } catch (_) { setOpen(false); }
        };
        document.addEventListener("keydown", onKey);
        document.addEventListener("mousedown", onDoc);
        return () => {
            document.removeEventListener("keydown", onKey);
            document.removeEventListener("mousedown", onDoc);
        };
    }, [safeOpen]);
    const labels = { auto: tr("تلقائي (لغة الجهاز)"), ar: "🇸🇦 العربية", en: "🇬🇧 English", ur: "🇵🇰 اردو", hi: "🇮🇳 हिन्दी", bn: "🇧🇩 বাংলা", fr: "🇫🇷 Français" }; // i18n-data: language names in their own script
    return (
        <div className="relative" ref={langWrapRef}>
            <button
                type="button"
                data-testid="auth-lang-btn"
                aria-haspopup="listbox"
                aria-expanded={safeOpen}
                onClick={() => setOpen(!safeOpen)}
                className="inline-flex min-h-11 items-center gap-1.5 px-3 py-1.5 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-xs text-[var(--text)] font-arabic-body hover:border-[var(--primary)]"
            >
                <Globe className="w-4 h-4" />
                <span>{safeIsAuto ? labels.auto : (hasOwn(labels, safeLang) ? labels[safeLang] : safeLang)}</span>
            </button>
            {safeOpen && (
                <div data-testid="auth-lang-menu" className="absolute top-10 end-0 bg-[var(--surface)] rounded-2xl shadow-2xl border border-[var(--border)] py-1.5 min-w-[150px] z-50">
                    {safeAvailable.map((l) => (
                        <button
                            key={l}
                            type="button"
                            data-testid={`auth-lang-opt-${l}`}
                            onClick={() => { safeSetLang(l); setOpen(false); }}
                            className={`w-full min-h-11 px-4 py-2 text-sm text-start hover:bg-[var(--primary)]/10 ${(l === "auto" ? safeIsAuto : safeLang === l) ? "text-[var(--primary-text)] font-bold" : "text-[var(--text)]"}`}
                        >
                            {hasOwn(labels, l) ? labels[l] : l}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}

function SocialLoginButtons({ cap }) {
    // Fetch which OAuth providers are configured on the backend so we can hide buttons
    // that would otherwise show a misleading "غير مُعد على الخادم" error.
    // Fail closed: no social button renders until /auth/providers
    // confirms it is configured. Starting all-true showed Apple (and
    // others) while disabled on the server, and a failed fetch left
    // them shown forever.

    // A first-time social login creates the account in a home country;
    // without an explicit country the backend fails closed with
    // country_required. Send the detected/selected country (same
    // default as the register form) on every provider start.
    const contextCountry = useContextCountry();
    const startCountry = SUPPORTED_COUNTRIES.includes(contextCountry) ? contextCountry : "SA";
    // D8: which OAuth provider is starting — all buttons disable meanwhile.
    const [oauthBusy, setOauthBusy] = useState("");
    const [telegramBotUrl, setTelegramBotUrl] = useState("");
    const oauthRef = useRef(false);
    const safeProviders = isObj(cap) ? cap : EMPTY_CAPABILITIES;
    const safeOauthBusy = hasOwn(OAUTH_PATHS, oauthBusy) || oauthBusy === "telegram" ? oauthBusy : "";

    // Direct OAuth — no third-party auth proxy.
    // Google/Apple/Snapchat callbacks hit the backend host directly,
    // so start as a top-level navigation (browser_redirect=1): the
    // backend sets the httpOnly oauth_state_<provider> cookie
    // first-party on the callback host and 302s to the provider.
    // That cookie binds the state to this browser (login CSRF).
    // X finishes on a frontend page that POSTs back, so it keeps the
    // fetch start and stores the browser binder in sessionStorage.
    // Either way, leave a pending marker so /auth/callback only
    // accepts tokens for a flow this tab actually started.
    const startOAuth = async (provider, path, failMsg, noUrlMsg) => {
        const safeFail = safeStr(failMsg, 500);
        if (!hasOwn(OAUTH_PATHS, provider) || OAUTH_PATHS[provider] !== path) return;
        if (oauthRef.current || safeOauthBusy) return;
        oauthRef.current = true;
        setOauthBusy(provider);
        const fail = () => { oauthRef.current = false; setOauthBusy(""); toast.error(safeFail); };
        // Every provider (X included) starts as a top-level navigation
        // to the API host: the oauth_state cookie is then first-party
        // on the callback host. The old X fetch-start set that cookie
        // on www via the proxy, so the api callback always answered
        // invalid_state; the old relative-base rejection stopped
        // Google/Snapchat/Apple before navigating at all.
        let hostname = "";
        try { hostname = window.location.hostname; } catch (_) { hostname = ""; }
        const url = oauthStartUrl(API_BASE, provider, startCountry, hostname);
        if (!url) { fail(); return; }
        markOAuthPending(provider);
        try { window.location.href = url; } catch (_) { fail(); }
    };
    const startGoogleLogin = () => startOAuth("google", "/auth/google/start",
        tr("تعذر بدء تسجيل الدخول بـ Google"), tr("تعذر بدء تسجيل الدخول بـ Google"));
    const startX = () => startOAuth("x", "/auth/x/start",
        tr("تعذر إتمام تسجيل الدخول"));
    const startSnap = () => startOAuth("snapchat", "/auth/snapchat/start",
        tr("تعذر إتمام تسجيل الدخول"));
    const { loginWithTelegram } = useAuth();
    const nav = useSafeNavigate();
    const [searchParams] = useSafeSearchParams();
    // Telegram one-tap: open a blank tab synchronously (popup
    // blockers kill window.open after an await), point it at the
    // bot deep link once minted, then poll in AuthContext until
    // the Start press approves — no code typed anywhere.
    const startTelegram = async () => {
        if (oauthRef.current || safeOauthBusy) return;
        oauthRef.current = true;
        setOauthBusy("telegram");
        let tab = null;
        try { tab = window.open("", "_blank"); if (tab) tab.opener = null; } catch (_) { tab = null; }
        try {
            const result = await loginWithTelegram(startCountry, (botUrl) => {
                const safe = safeUrl(botUrl);
                let host = "";
                try { host = new URL(safe).hostname.toLowerCase(); } catch (_) { host = ""; }
                if (host !== "t.me") return;
                // Visible fallback link: if the popup was blocked
                // (tab null and the post-await open also blocked),
                // polling alone would strand the user for 5 minutes.
                setTelegramBotUrl(safe);
                if (tab) { try { tab.location.href = safe; } catch (_) {} }
                else { try { window.open(safe, "_blank", "noopener,noreferrer"); } catch (_) {} }
            });
            if (get(result, "mfaRequired") === true) { const rt = sanitizeReturnTo(searchParams.get("returnTo")); nav(rt && rt !== "/" ? `${authBase(rt)}/login?returnTo=${encodeURIComponent(rt)}` : `${authBase(rt)}/login`, { replace: true }); return; }
            const returnTo = sanitizeReturnTo(searchParams.get("returnTo")) || "/";
            nav(postAuthDestination(returnTo, result), { replace: true });
        } catch (e) {
            if (tab) { try { tab.close(); } catch (_) {} }
            if (get(e, "appealUrl") === "/ban-appeal") { nav("/ban-appeal"); return; }
            toast.error(errMsg(e) || tr("تعذر بدء تسجيل الدخول بتيليجرام"));
        } finally {
            oauthRef.current = false;
            setOauthBusy("");
            setTelegramBotUrl("");
        }
    };
    const startApple = () => startOAuth("apple", "/auth/apple/start",
        tr("تعذر بدء تسجيل الدخول بـ Apple"), tr("تعذر بدء تسجيل الدخول بـ Apple"));
    if (!anySocial(safeProviders)) return null;
    return (
        <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2 my-3">
                <div className="flex-1 h-px bg-[var(--border)]"></div>
                <span className="text-xs text-[var(--text-muted)] font-arabic-body">{tr("أو")}</span>
                <div className="flex-1 h-px bg-[var(--border)]"></div>
            </div>
            <button
                type="button"
                data-testid="google-login-btn"
                disabled={!!safeOauthBusy} aria-busy={safeOauthBusy === "google"}
                onClick={startGoogleLogin}
                style={{ display: safeProviders.google ? undefined : "none" }}
                className="w-full bg-[var(--surface)] hover:bg-[var(--surface-elevated)] text-[var(--text)] border border-[var(--border-strong)] min-h-[48px] py-3 rounded-full font-bold text-sm flex items-center justify-center gap-2 transition-all font-arabic disabled:opacity-50"
            >
                {/* Google provider mark: brand colors required by Google sign-in guidelines; the only hex left in this surface. */}
                <svg className="w-5 h-5" viewBox="0 0 24 24" aria-hidden="true">
                    <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                    <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                    <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                    <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
                </svg>
                {safeOauthBusy === "google" ? tr("جاري التحميل...") : tr("متابعة بحساب Google")}
            </button>
            <button
                type="button"
                data-testid="apple-login-btn"
                disabled={!!safeOauthBusy} aria-busy={safeOauthBusy === "apple"}
                onClick={startApple}
                style={{ display: safeProviders.apple ? undefined : "none" }}
                className="w-full bg-[var(--brand-black)] hover:bg-[var(--brand-black)]/90 text-[var(--on-media)] border border-[var(--brand-black)] min-h-[48px] py-3 rounded-full font-bold text-sm flex items-center justify-center gap-2 transition-all font-arabic disabled:opacity-50"
            >
                <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M17.04 12.65c-.02-2.18 1.78-3.23 1.86-3.28-1.02-1.49-2.6-1.69-3.16-1.71-1.34-.14-2.62.79-3.31.79-.68 0-1.74-.77-2.86-.75-1.47.02-2.83.85-3.59 2.17-1.53 2.65-.39 6.58 1.1 8.73.73 1.05 1.59 2.24 2.72 2.2 1.09-.04 1.51-.71 2.83-.71 1.32 0 1.69.71 2.85.69 1.18-.02 1.92-1.07 2.63-2.13.83-1.22 1.18-2.4 1.2-2.46-.03-.01-2.3-.88-2.32-3.5zM14.97 6.16c.6-.73 1-1.74.89-2.74-.86.04-1.9.57-2.52 1.29-.56.64-1.05 1.67-.92 2.65.96.08 1.94-.49 2.55-1.2z" />
                </svg>
                {safeOauthBusy === "apple" ? tr("جاري التحميل...") : tr("متابعة بحساب Apple")}
            </button>
            <div className="flex flex-col gap-2" style={{ display: (safeProviders.x || safeProviders.snapchat) ? undefined : "none" }}>
                <button
                    type="button"
                    data-testid="x-login-btn"
                    disabled={!!safeOauthBusy} aria-busy={safeOauthBusy === "x"}
                    onClick={startX}
                    style={{ display: safeProviders.x ? undefined : "none" }}
                    className="w-full bg-[var(--brand-black)] hover:bg-[var(--brand-black)]/90 text-[var(--on-media)] border border-[var(--brand-black)] min-h-[48px] py-3 rounded-full font-bold text-sm flex items-center justify-center gap-2 transition-all font-arabic disabled:opacity-50"
                >
                    <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.244 2H21.5l-7.55 8.625L23 22h-6.844l-5.36-7.005L4.62 22H1.36l8.07-9.225L1 2h7l4.846 6.405L18.244 2zm-1.197 18h1.86L7.04 4H5.07l11.977 16z"/></svg>
                    {safeOauthBusy === "x" ? tr("جاري التحميل...") : tr("متابعة بـ X")}
                </button>
                <button
                    type="button"
                    data-testid="snapchat-login-btn"
                    disabled={!!safeOauthBusy} aria-busy={safeOauthBusy === "snapchat"}
                    onClick={startSnap}
                    style={{ display: safeProviders.snapchat ? undefined : "none" }}
                    className="w-full bg-[var(--surface)] hover:bg-[var(--surface-elevated)] text-[var(--text)] border border-[var(--border-strong)] min-h-[48px] py-3 rounded-full font-bold text-sm flex items-center justify-center gap-2 transition-all font-arabic disabled:opacity-50"
                >
                    <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12.166.34c2.853-.04 5.49 1.92 6.34 4.6.31 1.05.21 2.18.21 3.27 0 .85-.21 1.7-.07 2.55.31 0 .61-.07.92-.13.21-.04.42-.07.62-.04.42.07.85.21.92.71.07.55-.42.85-.85.99-.42.21-.92.28-1.34.42-.42.21-.71.55-.85.99-.07.21-.07.42 0 .62.42 1.27 1.34 2.4 2.55 3.06.42.21.92.42 1.41.42.21 0 .42-.07.62.07.21.21.21.55 0 .78-.34.42-.85.71-1.34.99-.71.34-1.55.42-2.33.42-.42 0-.85.13-1.2.42-.42.34-.62.85-.92 1.27-.34.42-.78.55-1.27.55-.42 0-.85-.13-1.27-.21-.42-.07-.85-.07-1.27 0-.55.07-1.06.34-1.55.42-.21.07-.42.07-.62 0-.42-.13-.71-.42-.92-.78-.34-.42-.62-.85-1.06-1.13-.42-.28-.99-.34-1.48-.42-.71-.07-1.41-.13-2.05-.42-.55-.21-.99-.55-1.34-.99-.21-.21-.21-.55-.07-.78.21-.21.42-.13.62-.13.42 0 .85-.13 1.27-.34 1.27-.62 2.26-1.84 2.69-3.21.07-.21 0-.42-.07-.62-.21-.42-.55-.78-.99-.92-.42-.13-.85-.21-1.27-.42-.42-.13-.92-.42-.85-.99 0-.42.42-.62.85-.71.21-.07.42 0 .62.04.34.07.62.13.92.13.13-.85-.07-1.7-.07-2.55 0-1.06-.07-2.18.21-3.21C6.747 2.18 9.319.3 12.166.34z"/></svg>
                    {safeOauthBusy === "snapchat" ? tr("جاري التحميل...") : tr("متابعة بـ Snapchat")}
                </button>
            </div>
            <button
                type="button"
                data-testid="telegram-login-btn"
                disabled={!!safeOauthBusy} aria-busy={safeOauthBusy === "telegram"}
                onClick={startTelegram}
                style={{ display: safeProviders.telegram ? undefined : "none" }}
                className="w-full bg-[var(--surface)] hover:bg-[var(--surface-elevated)] text-[var(--text)] border border-[var(--border-strong)] min-h-[48px] py-3 rounded-full font-bold text-sm flex items-center justify-center gap-2 transition-all font-arabic disabled:opacity-50"
            >
                <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M21.9 4.4 19 19.1c-.2 1-.8 1.2-1.6.8l-4.5-3.3-2.2 2.1c-.2.2-.4.4-.9.4l.3-4.6 8.4-7.6c.4-.3-.1-.5-.6-.2L7.6 13.2 3.1 11.8c-1-.3-1-1 .2-1.4l17.5-6.8c.8-.3 1.5.2 1.1.8Z"/></svg>
                {safeOauthBusy === "telegram" ? tr("افتح تيليجرام واضغط بدء…") : tr("متابعة بتيليجرام بضغطة واحدة")}
            </button>
            {safeOauthBusy === "telegram" && telegramBotUrl && <a data-testid="telegram-bot-link" href={telegramBotUrl} target="_blank" rel="noopener noreferrer" className="block text-center text-sm font-bold text-[var(--primary-text)] font-arabic-body py-2">{tr("افتح تيليجرام واضغط بدء…")}</a>}
        </div>
    );
}

// Resume-after-login consumer for the guest gate: gated actions stash
// hp_pending_guest_action before sending the guest to /login (chat
// guest gate). An explicit ?returnTo= wins; otherwise a valid,
// unexpired pending action decides the landing page. The stash is
// consumed exactly once on a completed sign-in so a stale action can
// never hijack a later login; expired/malformed stashes land home.
function postAuthDestination(explicitReturnTo, user) {
    const safeExplicit = sanitizeReturnTo(explicitReturnTo);
    let stash = null;
    try { stash = window.localStorage.getItem(PENDING_ACTION_KEY); } catch (_) { stash = null; }
    try { window.localStorage.removeItem(PENDING_ACTION_KEY); } catch (_) {}
    const pending = parsePendingAction(typeof stash === "string" ? stash : null);
    if (safeExplicit && safeExplicit !== "/") return safeExplicit;
    const resumed = resolvePendingAction(pending, user);
    return sanitizeReturnTo(get(resumed, "returnTo")) || safeExplicit || "/";
}

export function LoginPage() {
    const { login, requestEmailOtp, verifyEmailOtp, stagingLogin, mfaChallenge, verifyMfa, clearMfaChallenge } = useAuth();
    const { t, tr } = useI18n();
    const nav = useSafeNavigate();
    const [searchParams] = useSafeSearchParams();
    // Guest return-to-action: a gated action (chat/comment/offer on a
    // listing) sends the guest here with ?returnTo=<same-app path>;
    // after sign-in they land back on that page instead of home.
    // sanitizeReturnTo rejects external/protocol-relative targets.
    const returnTo = sanitizeReturnTo(searchParams.get("returnTo")) || "/";
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [showPw, setShowPw] = useState(false);
    const [err, setErr] = useState("");
    const [errField, setErrField] = useState("");
    const fieldErr = (field, msg) => { setErrField(field); setErr(msg); };
    const clearFieldErr = () => { if (errField) { setErrField(""); setErr(""); } };
    const [showAppealLink, setShowAppealLink] = useState(false);
    const [busy, setBusy] = useState(false);
    const [mfaCode, setMfaCode] = useState("");
    // Email OTP is the working sign-in while the Worker runs
    // otp_only (password login answers 503 until Paid/external
    // verifier). First-time emails get an account in the chosen
    // country on verify, so this also covers registration.
    const { cap, failed: capFailed, retry: retryCap } = useCapabilities();
    const [otpMode, setOtpMode] = useState(true);
    const [otpSent, setOtpSent] = useState(false);
    const [otpCode, setOtpCode] = useState("");
    const [otpCooldown, setOtpCooldown] = useState(0);
    // Journey-remaining: OTP country is auto-detected, so the select
    // folds behind a one-line summary until the user asks to change
    // it; a complete 6-digit code submits itself (no extra tap).
    const [otpCountryOpen, setOtpCountryOpen] = useState(false);
    // Staging-only test sign-in (renders only when the server flag
    // staging_test_login is true; impossible in production).
    const [stagingSecret, setStagingSecret] = useState("");
    const otpAutoSubmittedRef = useRef("");
    useEffect(() => {
        if (!otpCooldown) return undefined;
        const t = setInterval(() => setOtpCooldown((v) => Math.max(0, v - 1)), 1000);
        return () => clearInterval(t);
    }, [otpCooldown > 0]); // eslint-disable-line react-hooks/exhaustive-deps
    // Default to a path the server confirms; never show a form that
    // can only end in 503 (otp_only password routes, dead OTP).
    const showOtp = cap.loaded && cap.emailOtp;
    const showPassword = cap.loaded && cap.passwordLogin;
    const effectiveOtpMode = showOtp && (!showPassword || otpMode === true);
    const callbackError = searchParams.get("error");
    const contextCountry = useContextCountry();
    const [otpCountry, setOtpCountry] = useState("");
    const otpCountryTouchedRef = useRef(false);
    const submitRef = useRef(false);
    const safeEmailInput = safeStr(email, 254);
    const safePassword = typeof password === "string" ? password : "";
    const safeShowPw = showPw === true;
    const safeErr = safeStr(err, 500);
    const safeBusy = busy === true;
    const safeMfaCode = safeCode(mfaCode);
    const safeMfaChallenge = mfaChallenge === true || isObj(mfaChallenge) || (typeof mfaChallenge === "string" && mfaChallenge.length > 0);
    const safeClearMfa = () => { try { clearMfaChallenge(); } catch (_) {} };

    const submit = async (e) => {
        prevent(e);
        if (submitRef.current) return;
        const cleanEmail = safeEmail(safeEmailInput);
        if (!cleanEmail) { fieldErr("email", tr("أدخل بريداً إلكترونياً صحيحاً")); return; }
        if (!safePassword.trim()) { fieldErr("password", tr("أدخل كلمة المرور")); return; }
        submitRef.current = true;
        setErr(""); setShowAppealLink(false); setBusy(true);
        try {
            const result = await login(cleanEmail, safePassword);
            if (get(result, "mfaRequired") !== true) nav(postAuthDestination(returnTo, result), { replace: true });
        } catch (e) { setErr(errMsg(e)); setShowAppealLink(get(e, "appealUrl") === "/ban-appeal"); } finally { setBusy(false); submitRef.current = false; }
    };
    const safeOtpMode = otpMode === true;
    const safeOtpSent = otpSent === true;
    const mfaCodeRef = useFocusOnMount(safeMfaChallenge);
    const otpCodeRef = useFocusOnMount(safeOtpSent);
    const safeOtpCode = safeCode(otpCode);
    const OTP_COUNTRIES = ["EG", "SA", "AE", "KW", "QA", "BH", "OM"];
    const safeOtpCountry = OTP_COUNTRIES.includes(otpCountry) ? otpCountry : (contextCountry || "EG");
    const requestOtp = async (e) => {
        prevent(e);
        if (submitRef.current) return;
        const cleanEmail = safeEmail(safeEmailInput);
        if (!cleanEmail) { fieldErr("email", tr("أدخل بريداً إلكترونياً صحيحاً")); return; }
        submitRef.current = true;
        setErr(""); setErrField(""); setBusy(true);
        try { await requestEmailOtp(cleanEmail, safeOtpCountry); setOtpSent(true); setOtpCooldown(60); }
        catch (e) { setErr(errMsg(e)); } finally { setBusy(false); submitRef.current = false; }
    };
    const submitOtp = async (e) => {
        prevent(e);
        if (submitRef.current) return;
        if (!/^\d{6}$/.test(safeOtpCode)) { fieldErr("otp", tr("أدخل رمز التحقق المكوّن من 6 أرقام")); return; }
        submitRef.current = true;
        setErr(""); setBusy(true);
        try {
            const result = await verifyEmailOtp(safeEmail(safeEmailInput), safeOtpCode, safeOtpCountry);
            if (get(result, "mfaRequired") !== true) nav(postAuthDestination(returnTo, result), { replace: true });
        } catch (e) { setErr(errMsg(e)); setShowAppealLink(get(e, "appealUrl") === "/ban-appeal"); } finally { setBusy(false); submitRef.current = false; }
    };
    useEffect(() => {
        if (!safeOtpSent || safeBusy) return;
        if (!/^\d{6}$/.test(safeOtpCode)) { otpAutoSubmittedRef.current = ""; return; }
        if (otpAutoSubmittedRef.current === safeOtpCode) return;
        otpAutoSubmittedRef.current = safeOtpCode;
        submitOtp();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [safeOtpCode, safeOtpSent]);
    const submitStaging = async (e) => {
        prevent(e);
        if (submitRef.current) return;
        const cleanEmail = safeEmail(safeEmailInput);
        if (!cleanEmail) { setErr(tr("أدخل بريداً إلكترونياً صحيحاً")); return; }
        if (!stagingSecret) { setErr(tr("أدخل رمز دخول حساب الاختبار")); return; }
        submitRef.current = true;
        setErr(""); setBusy(true);
        try {
            const result = await stagingLogin(cleanEmail, stagingSecret);
            setStagingSecret("");
            nav(postAuthDestination(returnTo, result), { replace: true });
        } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); submitRef.current = false; }
    };
    const submitMfa = async (e) => {
        prevent(e);
        if (submitRef.current) return;
        if (!/^\d{6}$/.test(safeMfaCode) && !/^[A-Za-z0-9-]{8,64}$/.test(safeMfaCode)) { fieldErr("mfa", tr("أدخل رمز التحقق المكوّن من 6 أرقام")); return; }
        submitRef.current = true;
        setErr(""); setBusy(true);
        try { const signedIn = await verifyMfa(safeMfaCode); nav(postAuthDestination(returnTo, signedIn), { replace: true }); }
        catch (e) { setErr(errMsg(e)); setShowAppealLink(get(e, "appealUrl") === "/ban-appeal"); }
        finally { setBusy(false); submitRef.current = false; }
    };

    return (
        <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] px-[14px] py-10" style={{ paddingBottom: "calc(40px + var(--safe-bottom))" }}>
            <div className="w-full max-w-md bg-[var(--surface)] rounded-[20px] border border-[var(--border)] p-6 sm:p-8 shadow-2xl">
                <div className="flex items-center justify-end mb-3">
                    <LangButton />
                </div>
                <div className="flex items-baseline gap-1.5 justify-center mb-2 select-none">
                    <span className="font-arabic font-black text-3xl tracking-tight text-[var(--text)] ">{tr("شاري")}</span>
                    <span className="font-arabic font-bold text-base text-[var(--primary-text)]">{".net"}</span>
                </div>
                <p className="text-sm text-center text-[var(--text-muted)] font-arabic-body mb-2">{tr("هتلاقي البايع والشاري")}</p>
                <h1 className="font-arabic font-bold text-xl text-center text-[var(--text)] mb-1">{t("login")}</h1>
                <p className="text-sm text-center text-[var(--text-muted)] mb-6 font-arabic-body">{tr("مرحباً بعودتك")}</p>

                {(safeErr || callbackError) && <div id="login-error" data-testid="login-error" role="alert" aria-live="polite" className="bg-[var(--danger)]/10  text-[var(--danger)] text-sm rounded-xl p-3 mb-4 font-arabic-body">{safeErr || tr(callbackErrorKey(callbackError))}{showAppealLink && <> <Link to="/ban-appeal" data-testid="ban-appeal-link" className="font-bold underline">{tr("استئناف حظر الحساب")}</Link></>}</div>}
                <CapabilitiesNotice failed={capFailed} retry={retryCap} />
                {cap.loaded && !anySignIn(cap) && <div data-testid="no-signin-methods" className="rounded-xl bg-[var(--warning)]/10  border border-[var(--warning)]/40 p-3 text-sm text-[var(--text)] font-arabic-body mb-4">{tr("لا توجد وسيلة دخول مهيأة حالياً. حاول لاحقاً أو تواصل مع الدعم.")}</div>}

                {safeMfaChallenge ? <form noValidate onSubmit={submitMfa} className="space-y-3" data-testid="mfa-login-form">
                    <div className="rounded-xl bg-[var(--primary-tint-bg)] border border-[var(--border)] p-3 text-xs text-[var(--text)] font-arabic-body">{tr("أدخل رمز تطبيق المصادقة المكوّن من 6 أرقام أو أحد رموز الاسترداد. ينتهي الطلب خلال 5 دقائق.")}</div>
                    <input aria-label={tr("رمز التحقق أو رمز الاسترداد")} aria-invalid={errField === "mfa" || undefined} aria-describedby={errField === "mfa" ? "login-error" : undefined} dir="ltr" data-testid="mfa-login-code" name="one-time-code" autoComplete="one-time-code" inputMode="numeric" ref={mfaCodeRef} required value={safeMfaCode} onChange={(e) => { clearFieldErr(); setMfaCode(safeCode(eventValue(e))); }} placeholder={tr("رمز التحقق أو رمز الاسترداد")} className="w-full bg-[var(--surface-elevated)] rounded-xl border border-[var(--border)] px-3 py-3 text-center tracking-[0.15em] text-sm text-[var(--text)] outline-none focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/30" />
                    <Button type="submit" data-testid="mfa-login-submit" disabled={safeBusy} style={{ width: "100%" }}>{safeBusy ? t("loading") : tr("تأكيد التحقق")}</Button>
                    <button type="button" onClick={() => { safeClearMfa(); setMfaCode(""); }} className="w-full text-xs text-[var(--text-muted)] font-arabic-body">{tr("العودة إلى تسجيل الدخول")}</button>
                </form> : <>{!cap.loaded && !capFailed ? <div className="space-y-3" data-testid="providers-loading"><Field icon={Mail} type="email" autoComplete="email" name="email" placeholder={t("email")} value={safeEmailInput} onChange={(v) => setEmail(safeStr(v, 254))} testid="otp-email" /><p className="text-xs text-center text-[var(--text-muted)] font-arabic-body">{tr("جارٍ التحقق من وسائل الدخول المتاحة… اكتب بريدك الآن ولن يضيع.")}</p></div> : effectiveOtpMode ? <form noValidate onSubmit={safeOtpSent ? submitOtp : requestOtp} className="space-y-3" data-testid="email-otp-form">
                    <Field icon={Mail} type="email" autoComplete="email" name="email" placeholder={t("email")} value={safeEmailInput} onChange={(v) => { clearFieldErr(); setEmail(safeStr(v, 254)); setOtpSent(false); setOtpCode(""); }} testid="otp-email" invalid={errField === "email"} />
                    {otpCountryOpen ? <select aria-label={tr("الدولة")} data-testid="otp-country" value={safeOtpCountry} onChange={(e) => { otpCountryTouchedRef.current = true; setOtpCountry(eventValue(e)); setOtpSent(false); setOtpCode(""); }} className="w-full bg-[var(--surface-elevated)] rounded-xl border border-[var(--border)] px-3 py-3 text-sm text-[var(--text)] font-arabic-body outline-none focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/30">
                        <option value="EG">{tr("مصر")}</option>
                        <option value="SA">{tr("السعودية")}</option>
                        <option value="AE">{tr("الإمارات")}</option>
                        <option value="KW">{tr("الكويت")}</option>
                        <option value="QA">{tr("قطر")}</option>
                        <option value="BH">{tr("البحرين")}</option>
                        <option value="OM">{tr("عُمان")}</option>
                    </select> : <p className="text-xs text-center text-[var(--text-muted)] font-arabic-body" data-testid="otp-country-summary">{tr("الدولة")}: {tr({ EG: "مصر", SA: "السعودية", AE: "الإمارات", KW: "الكويت", QA: "قطر", BH: "البحرين", OM: "عُمان" }[safeOtpCountry] || safeOtpCountry)} <button type="button" data-testid="otp-country-change" onClick={() => setOtpCountryOpen(true)} className="text-[var(--primary-text)] font-bold">{tr("تغيير")}</button></p>}
                    {safeOtpSent && <input aria-label={tr("رمز التحقق المرسل إلى بريدك")} aria-invalid={errField === "otp" || undefined} aria-describedby={errField === "otp" ? "login-error" : undefined} dir="ltr" maxLength={6} data-testid="otp-code" name="one-time-code" autoComplete="one-time-code" inputMode="numeric" ref={otpCodeRef} required value={safeOtpCode} onChange={(e) => { clearFieldErr(); setOtpCode(safeCode(eventValue(e)).replace(/\D/g, "").slice(0, 6)); }} placeholder={tr("رمز التحقق المرسل إلى بريدك")} className="w-full bg-[var(--surface-elevated)] rounded-xl border border-[var(--border)] px-3 py-3 text-center tracking-[0.15em] text-sm text-[var(--text)] outline-none focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/30" />}
                    <Button type="submit" data-testid="otp-submit" disabled={safeBusy} style={{ width: "100%" }}>{safeBusy ? t("loading") : safeOtpSent ? tr("تأكيد الرمز والدخول") : tr("إرسال رمز الدخول إلى بريدي")}</Button>
                    {safeOtpSent && <p data-testid="otp-sent-to" className="text-xs text-center text-[var(--text-muted)] font-arabic-body">{tr("أُرسل رمز الدخول إلى")} <span dir="ltr">{maskEmail(safeEmailInput)}</span></p>}
                    {safeOtpSent && <button type="button" data-testid="otp-resend" disabled={otpCooldown > 0 || safeBusy} onClick={requestOtp} className="w-full text-xs text-[var(--primary-text)] font-bold font-arabic-body disabled:opacity-50">{otpCooldown > 0 ? `${tr("إعادة إرسال الرمز")} (${otpCooldown})` : tr("إعادة إرسال الرمز")}</button>}
                    <p className="text-xs text-center text-[var(--text-muted)] font-arabic-body">{tr("بدون كلمة مرور: يصلك رمز دخول على بريدك، والحساب الجديد يُنشأ تلقائياً عند أول دخول.")}</p>
                </form> : showPassword ? <form noValidate onSubmit={submit} className="space-y-3">
                    <Field icon={Mail} type="email" autoComplete="email" name="email" placeholder={t("email")} value={safeEmailInput} onChange={(v) => { clearFieldErr(); setEmail(safeStr(v, 254)); }} testid="login-email" invalid={errField === "email"} />
                    <div className="flex items-center bg-[var(--surface-elevated)] rounded-xl border border-[var(--border)] focus-within:border-[var(--primary)] px-3">
                        <Lock className="w-4 h-4 text-[var(--text-muted)]" />
                        <input aria-label={t("password")} aria-invalid={errField === "password" || undefined} aria-describedby={errField === "password" ? "login-error" : undefined} data-testid="login-password" name="password" autoComplete="current-password" type={safeShowPw ? "text" : "password"} required value={safePassword} onChange={(e) => { clearFieldErr(); const v = eventValue(e); setPassword(v); }} placeholder={t("password")} className="flex-1 min-w-0 w-full bg-transparent outline-none px-3 py-3 text-sm text-[var(--text)] font-arabic-body" />
                        <button type="button" onClick={() => setShowPw(!safeShowPw)} aria-label={tr(safeShowPw ? "إخفاء كلمة المرور" : "إظهار كلمة المرور")} aria-pressed={safeShowPw} className="text-[var(--text-muted)] p-2 -m-1">{safeShowPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}</button>
                    </div>
                    {cap.passwordReset && <div className="flex justify-end"><Link to={returnTo !== "/" ? `${authBase(returnTo)}/forgot-password?returnTo=${encodeURIComponent(returnTo)}` : `${authBase(returnTo)}/forgot-password`} data-testid="forgot-password-link" className="text-xs text-[var(--primary-text)] font-bold font-arabic-body">{t("forgot_password")}</Link></div>}
                    <Button type="submit" data-testid="login-submit" disabled={safeBusy} style={{ width: "100%" }}>{safeBusy ? t("loading") : t("login")}</Button>
                </form> : null}
                {showOtp && showPassword && <button type="button" data-testid="auth-mode-toggle" onClick={() => { setOtpMode(!effectiveOtpMode); setErr(""); }} className="w-full mt-3 text-xs text-[var(--primary-text)] font-bold font-arabic-body">{effectiveOtpMode ? tr("الدخول بكلمة المرور بدلاً من ذلك") : tr("الدخول برمز يصلك على البريد بدلاً من ذلك")}</button>}
                <SocialLoginButtons cap={cap} />
                {cap.loaded && cap.stagingTestLogin && <form noValidate onSubmit={submitStaging} className="space-y-3 mt-4 rounded-xl border border-dashed border-[var(--warning)]/60 p-3" data-testid="staging-login-form">
                    <p className="text-xs text-center text-[var(--text-muted)] font-arabic-body">{tr("دخول حساب اختبار Staging (بيئة الاختبار فقط)")}</p>
                    <Field icon={Mail} type="email" autoComplete="email" name="staging-email" placeholder={t("email")} value={safeEmailInput} onChange={(v) => setEmail(safeStr(v, 254))} testid="staging-login-email" />
                    <input aria-label={tr("رمز دخول حساب الاختبار")} data-testid="staging-login-secret" name="staging-secret" autoComplete="off" type="password" required value={stagingSecret} onChange={(e) => setStagingSecret(eventValue(e).slice(0, 512))} placeholder={tr("رمز دخول حساب الاختبار")} className="w-full bg-[var(--surface-elevated)] rounded-xl border border-[var(--border)] px-3 py-3 text-sm text-[var(--text)] outline-none focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/30" />
                    <Button type="submit" data-testid="staging-login-submit" disabled={safeBusy} style={{ width: "100%" }}>{safeBusy ? t("loading") : tr("دخول حساب الاختبار")}</Button>
                </form>}</>}

                <div className="text-center mt-5 text-sm font-arabic-body text-[var(--text-muted)]">
                    {t("no_account")} <Link to={returnTo !== "/" ? `${authBase(returnTo)}/register?returnTo=${encodeURIComponent(returnTo)}` : `${authBase(returnTo)}/register`} data-testid="goto-register" className="text-[var(--primary-text)] font-bold">{t("register")}</Link>
                </div>
            </div>
        </div>
    );
}

export function RegisterPage() {
    const { register } = useAuth();
    const { t, tr } = useI18n();
    const nav = useSafeNavigate();
    const [searchParams] = useSafeSearchParams();
    const returnTo = sanitizeReturnTo(searchParams.get("returnTo")) || "/";
    const contextCountry = useContextCountry();
    const [form, setForm] = useState({
        name: "", email: "", password: "", phone: "", country_code: contextCountry || "SA", city: "",
    });
    const countryTouchedRef = useRef(false);
    // Detection/URL country may resolve after first paint: adopt it as
    // the signup default until the user picks a country themselves.
    useEffect(() => {
        if (!contextCountry || countryTouchedRef.current) return;
        setForm((prev) => {
            const cur = cleanFormState(prev);
            if (cur.country_code === contextCountry) return prev;
            return { ...cur, country_code: contextCountry, city: "" };
        });
    }, [contextCountry]);
    const { cap, failed: capFailed, retry: retryCap } = useCapabilities();
    const { lang: uiLang } = useI18n();
    const [confirmPw, setConfirmPw] = useState("");
    // Journey-remaining: phone/city/referral are optional — folded
    // behind one toggle (auto-open when an invite link carried a
    // referral code, so the code stays visible and editable).
    // Auto-open once when an invite link carried a referral code,
    // but stay a real toggle afterwards (the old derived
    // derived open state made "hide" a dead button).
    const [optionalOpen, setOptionalOpen] = useState(() => {
        const raw = searchParams.get("ref");
        return typeof raw === "string" && /^[A-Za-z0-9_-]{6,32}$/.test(raw.trim());
    });
    // Seed once from the invite link; the field is then fully the
    // user's — clearing it must opt out, not snap back to ?ref=.
    const [referralInput, setReferralInput] = useState(() => {
        const raw = searchParams.get("ref");
        return typeof raw === "string" && /^[A-Za-z0-9_-]{6,32}$/.test(raw.trim()) ? raw.trim() : "";
    });
    const [consent, setConsent] = useState(false);
    const [countries, setCountries] = useState([]);
    const [countriesFailed, setCountriesFailed] = useState(false);
    const [countriesNonce, setCountriesNonce] = useState(0);
    const [err, setErr] = useState("");
    const [busy, setBusy] = useState(false);
    const signupStartedRef = useRef(false);
    const submitRef = useRef(false);
    const refParam = (() => { const raw = searchParams.get("ref"); return typeof raw === "string" && /^[A-Za-z0-9_-]{6,32}$/.test(raw.trim()) ? raw.trim() : ""; })();
    const referralCode = (() => { const raw = referralInput; return typeof raw === "string" && /^[A-Za-z0-9_-]{6,32}$/.test(raw.trim()) ? raw.trim() : ""; })();
    const referralOpenedRef = useRef(false);
    useEffect(() => {
        // Invitee opened an invite link: record the open once
        // (fire-and-forget; registration still carries the code).
        if (!refParam || referralOpenedRef.current) return;
        referralOpenedRef.current = true;
        let visitorId = "";
        try {
            visitorId = localStorage.getItem("hp_visitor_id") || "";
            if (!/^[A-Za-z0-9_-]{8,128}$/.test(visitorId)) {
                visitorId = `v_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 14)}`;
                localStorage.setItem("hp_visitor_id", visitorId);
            }
        } catch (_) { visitorId = ""; }
        const payload = referralOpenPayload(refParam, visitorId);
        if (payload) { try { rawApi.post("/referral/open", payload).catch(() => {}); } catch (_) {} }
    }, [refParam]);
    useEffect(() => {
        if (signupStartedRef.current) return;
        signupStartedRef.current = true;
        trackEvent("signup_started");
    }, []);

    // Country metadata is requested once per countriesNonce.
    useEffect(() => {
        api.get("/meta/countries")
            .then((res) => { const data = get(res, "data"); setCountries(cleanCountries(Array.isArray(data) ? data : get(data, "items"))); setCountriesFailed(false); })
            .catch(() => { setCountries([]); setCountriesFailed(true); });
    }, [countriesNonce]);


    const safeCountries = cleanCountries(countries);
    const safeFormBase = cleanFormState(form); const safeForm = (() => { const chosen = safeCountries.find((c) => c.code === safeFormBase.country_code); if (chosen && chosen.cities.length && safeFormBase.city && !chosen.cities.some((ct) => ct.name_ar === safeFormBase.city)) return { ...safeFormBase, city: "" }; return safeFormBase; })();
    const safeConfirmPw = typeof confirmPw === "string" ? confirmPw.slice(0, 1024) : "";
    const safeErr = safeStr(err, 500);
    const safeBusy = busy === true;
    const cur = safeCountries.find((c) => c.code === safeForm.country_code) || { code: safeForm.country_code, phone_code: COUNTRY_DIAL[safeForm.country_code] || "", phone_length: COUNTRY_PHONE_LEN[safeForm.country_code] || 9, cities: [], flag: "", name_ar: "" };
    const updForm = (patch) => setForm((prev) => ({ ...cleanFormState(prev), ...patch }));

    const phoneHint = (() => {
        const map = {
            EG: tr("يبدأ بـ 1، 10 أرقام"),
            SA: tr("يبدأ بـ 5، 9 أرقام"),
            AE: tr("يبدأ بـ 50/52/54/55/56/58، 9 أرقام"),
            KW: tr("يبدأ بـ 5/6/9، 8 أرقام"),
            QA: tr("يبدأ بـ 3/5/6/7، 8 أرقام"),
            BH: tr("يبدأ بـ 3/6/9، 8 أرقام"),
            OM: tr("يبدأ بـ 7/9، 8 أرقام"),
        };
        return hasOwn(map, safeForm.country_code) ? map[safeForm.country_code] : "";
    })();

    const submit = async (e) => {
        prevent(e);
        if (submitRef.current) return;
        setErr("");
        const pw = safeForm.password;
        const confirm = safeConfirmPw;
        const pwError = validateNewPassword(pw);
        if (pwError) { setErr(tr(pwError)); return; }
        if (pw !== confirm) { setErr(tr("كلمتا المرور غير متطابقتين")); return; }
        if (consent !== true) { setErr(tr("يلزم الموافقة على الشروط وسياسة الخصوصية لإنشاء الحساب.")); return; }
        if ((referralInput || "").trim() && !referralCode) { setErr(tr("كود الدعوة غير صحيح؛ اتركه فارغاً أو أدخل الكود كاملاً.")); return; }
        if (submitRef.current) return;
        submitRef.current = true;
        setBusy(true);
        try {
            const countryCode = (safeCountries.some((c) => c.code === safeForm.country_code) || SUPPORTED_COUNTRIES.includes(safeForm.country_code)) ? safeForm.country_code : (contextCountry || "SA");
            const chosen = safeCountries.find((c) => c.code === countryCode);
            const cityNames = chosen && Array.isArray(chosen.cities) ? chosen.cities.map((ct) => ct.name_ar) : [];
            const cityValue = safeStr(safeForm.city, 100).trim();
            const locale = ["ar", "en", "ur", "hi", "bn", "fr"].includes(uiLang) ? uiLang : "ar";
            // Every collected field is sent and must take effect
            // server-side: country, city, referral, UI language.
            // Phone is optional (server accepts its absence).
            const submitForm = { name: safeStr(safeForm.name, 100).trim(), email: safeStr(safeForm.email, 254).trim(), password: pw, country_code: countryCode, city: cityNames.length ? (cityNames.includes(cityValue) ? cityValue : "") : cityValue, locale, language: locale, terms_accepted: true };
            const phoneDigits = safeForm.phone.replace(/\D/g, "").slice(0, 15);
            if (phoneDigits) submitForm.phone = phoneDigits;
            const signedIn = await register(referralCode ? { ...submitForm, referral_code: referralCode } : submitForm);
            if (referralCode) {
                // Signed-in open links the new account to the referrer.
                const payload = referralOpenPayload(referralCode);
                if (payload) { try { await rawApi.post("/referral/open", payload); } catch (_) {} }
            }
            nav(postAuthDestination(returnTo, signedIn), { replace: true });
        } catch (e) {
            setErr(errMsg(e));
        } finally { setBusy(false); submitRef.current = false; }
    };

    return (
        <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] px-[14px] py-10" style={{ paddingBottom: "calc(40px + var(--safe-bottom))" }}>
            <div className="w-full max-w-md bg-[var(--surface)] rounded-[20px] border border-[var(--border)] p-6 sm:p-8 shadow-2xl">
                <div className="flex items-center justify-end mb-3">
                    <LangButton />
                </div>
                <div className="flex items-baseline gap-1.5 justify-center mb-2 select-none">
                    <span className="font-arabic font-black text-3xl tracking-tight text-[var(--text)] ">{tr("شاري")}</span>
                    <span className="font-arabic font-bold text-base text-[var(--primary-text)]">{".net"}</span>
                </div>
                <p className="text-sm text-center text-[var(--text-muted)] font-arabic-body mb-2">{tr("هتلاقي البايع والشاري")}</p>
                <h1 className="font-arabic font-bold text-xl text-center text-[var(--text)] mb-1">{t("register")}</h1>
                <p className="text-sm text-center text-[var(--text-muted)] mb-6 font-arabic-body">{tr("انضم لمجتمع الخليج 🇸🇦🇦🇪🇰🇼🇶🇦🇧🇭🇴🇲")} 🇪🇬</p>

                {safeErr && <div data-testid="register-error" className="bg-[var(--danger)]/10  text-[var(--danger)] text-sm rounded-xl p-3 mb-4 font-arabic-body">{safeErr}</div>}
                <CapabilitiesNotice failed={capFailed} retry={retryCap} />
                {countriesFailed && <div data-testid="countries-error" className="rounded-xl bg-[var(--warning)]/10  border border-[var(--warning)]/40 p-3 text-xs text-[var(--text)] font-arabic-body mb-3 flex items-center gap-2"><span className="flex-1">{tr("تعذر تحميل قائمة الدول والمدن؛ يمكنك اختيار دولتك من القائمة الأساسية.")}</span><button type="button" data-testid="countries-retry" onClick={() => setCountriesNonce((n) => n + 1)} className="font-bold text-[var(--primary-text)]">{tr("إعادة المحاولة")}</button></div>}
                {!cap.loaded && !capFailed ? <p data-testid="providers-loading" className="text-sm text-center text-[var(--text-muted)] font-arabic-body py-4">{t("loading")}</p>
                : cap.loaded && !cap.passwordRegister ? (
                    <div data-testid="register-password-unavailable" className="rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] p-4 text-sm text-[var(--text)] font-arabic-body space-y-3">
                        <p>{tr("إنشاء الحساب بكلمة مرور غير مفعّل حالياً. أنشئ حسابك برمز يصلك على بريدك أو بإحدى وسائل الدخول التالية.")}</p>
                        {cap.emailOtp && <Link to={returnTo !== "/" ? `${authBase(returnTo)}/login?returnTo=${encodeURIComponent(returnTo)}` : `${authBase(returnTo)}/login`} data-testid="register-otp-cta" className="block text-center bg-[var(--primary)] text-[var(--on-primary)] min-h-[48px] py-3 rounded-full font-bold text-sm font-arabic">{tr("إنشاء حساب برمز البريد")}</Link>}
                    </div>
                ) : (
                <form onSubmit={submit} className="space-y-3">
                    <Field icon={User} autoComplete="name" name="name" placeholder={t("name")} value={safeForm.name} onChange={(v) => updForm({ name: safeStr(v, 100) })} testid="reg-name" />
                    <Field icon={Mail} type="email" autoComplete="email" name="email" placeholder={t("email")} value={safeForm.email} onChange={(v) => updForm({ email: safeStr(v, 254) })} testid="reg-email" />
                    <PasswordFieldWithStrength value={safeForm.password} onChange={(v) => updForm({ password: typeof v === "string" ? v.slice(0, 1024) : "" })} placeholder={`${t("password")} (8 أحرف على الأقل)`} testid="reg-password" />
                    <PasswordFieldWithStrength value={safeConfirmPw} onChange={setConfirmPw} placeholder={tr("تأكيد كلمة المرور")} testid="reg-confirm-password" />

                    <div className="flex items-center bg-[var(--surface-elevated)] rounded-xl border border-[var(--border)] focus-within:border-[var(--primary)] px-3">
                        <Globe className="w-4 h-4 text-[var(--text-muted)]" />
                        <select aria-label={tr("الدولة")} data-testid="reg-country" name="country" autoComplete="country" value={safeForm.country_code} onChange={(e) => { const v = eventValue(e); if (safeCountries.some((c) => c.code === v) || SUPPORTED_COUNTRIES.includes(v)) { countryTouchedRef.current = true; updForm({ country_code: v, city: "", phone: "" }); } }} className="flex-1 min-w-0 w-full bg-transparent outline-none px-3 py-3 text-sm text-[var(--text)] font-arabic-body">
                            {safeCountries.length && !safeCountries.some((c) => c.code === safeForm.country_code) && (
                                <option value={safeForm.country_code}>{safeForm.country_code}</option>
                            )}
                            {safeCountries.length ? safeCountries.map((c) => <option key={c.code} value={c.code}>{c.flag} {c.name_ar} ({c.phone_code})</option>) : SUPPORTED_COUNTRIES.map((code) => <option key={code} value={code}>{code} ({COUNTRY_DIAL[code]})</option>)}
                        </select>
                    </div>

                    <button type="button" data-testid="reg-optional-toggle" aria-expanded={optionalOpen} onClick={() => setOptionalOpen(!optionalOpen)} className="w-full text-xs text-[var(--primary-text)] font-bold font-arabic-body py-1">{optionalOpen ? tr("إخفاء التفاصيل الاختيارية") : tr("تفاصيل اختيارية (الجوال، المدينة، كود الدعوة)")}</button>
                    {optionalOpen && <>
                    <div>
                        <div className="flex items-center bg-[var(--surface-elevated)] rounded-xl border border-[var(--border)] focus-within:border-[var(--primary)] px-3">
                            <Phone className="w-4 h-4 text-[var(--text-muted)]" />
                            <span className="text-sm text-[var(--text-muted)] font-arabic-body px-2">{cur.phone_code}</span>
                            <input aria-label={tr("رقم الجوال")} data-testid="reg-phone" name="phone" autoComplete="tel-national" type="tel" inputMode="tel" value={safeForm.phone} onChange={(e) => updForm({ phone: normalizePhoneInput(eventValue(e), cur.phone_code, cur.phone_length) })} placeholder={tr("رقم الجوال")} maxLength={clampPhoneLen(cur.phone_length) + 8}
                                className="flex-1 bg-transparent outline-none px-2 py-3 text-sm text-[var(--text)] font-arabic-body" />
                        </div>
                        <p className="text-[12px] text-[var(--text-muted)] mt-1 font-arabic-body">{phoneHint} · {tr("اختياري؛ يمكنك إضافته وتوثيقه لاحقاً من حسابك.")}</p>
                    </div>

                    <div className="flex items-center bg-[var(--surface-elevated)] rounded-xl border border-[var(--border)] focus-within:border-[var(--primary)] px-3">
                        <MapPin className="w-4 h-4 text-[var(--text-muted)]" />
                        {cur.cities.length ? (
                        <select aria-label={tr("المدينة")} data-testid="reg-city" name="city" autoComplete="address-level2" value={safeForm.city} onChange={(e) => { const v = eventValue(e); updForm({ city: cur.cities.some((ct) => ct.name_ar === v) ? v : "" }); }} className="flex-1 min-w-0 w-full bg-transparent outline-none px-3 py-3 text-sm text-[var(--text)] font-arabic-body">
                            <option value="">{tr("اختر المدينة")}</option>
                            {cur.cities.map((ct) => <option key={ct.name_ar} value={ct.name_ar}>{ct.name_ar}</option>)}
                        </select>
                        ) : (
                        <input aria-label={tr("المدينة")} data-testid="reg-city" name="city" autoComplete="address-level2" value={safeForm.city} onChange={(e) => updForm({ city: safeStr(eventValue(e), 100) })} placeholder={tr("المدينة (اختياري)")} className="flex-1 min-w-0 w-full bg-transparent outline-none px-3 py-3 text-sm text-[var(--text)] font-arabic-body" />
                        )}
                    </div>

                    <Field icon={User} autoComplete="off" name="referral" placeholder={tr("كود الدعوة (اختياري)")} value={referralInput} onChange={(v) => setReferralInput(safeStr(v, 64).replace(/[^A-Za-z0-9_-]/g, ""))} testid="reg-referral" required={false} />
                    </>}


                    <label className="flex items-start gap-2 text-xs text-[var(--text-muted)] font-arabic-body">
                        <input type="checkbox" data-testid="reg-consent" checked={consent === true} onChange={(e) => setConsent(e.target.checked === true)} className="mt-0.5" />
                        {/* New tab: reading the policy must not unmount
                            the half-filled register form (or toggle the
                            consent checkbox via the wrapping label). */}
                        <span>{tr("أوافق على")} <Link to="/terms" target="_blank" rel="noreferrer" data-testid="reg-terms-link" className="text-[var(--primary-text)] font-bold">{tr("الشروط والأحكام")}</Link> {tr("و")} <Link to="/privacy" target="_blank" rel="noreferrer" data-testid="reg-privacy-link" className="text-[var(--primary-text)] font-bold">{tr("سياسة الخصوصية")}</Link></span>
                    </label>
                    <Button type="submit" data-testid="reg-submit" disabled={safeBusy} style={{ width: "100%" }}>
                        {safeBusy ? t("loading") : t("register")}
                    </Button>
                </form>
                )}

                <SocialLoginButtons cap={cap} />

                <div className="text-center mt-5 text-sm font-arabic-body text-[var(--text-muted)]">
                    {t("already_have_account")} <Link to={returnTo !== "/" ? `${authBase(returnTo)}/login?returnTo=${encodeURIComponent(returnTo)}` : `${authBase(returnTo)}/login`} data-testid="goto-login" className="text-[var(--primary-text)] font-bold">{t("login")}</Link>
                </div>
            </div>
        </div>
    );
}

export function ForgotPasswordPage() {
    const { t, tr } = useI18n();
    const [searchParams] = useSafeSearchParams();
    const returnTo = sanitizeReturnTo(searchParams.get("returnTo")) || "/";
    const loginHref = returnTo !== "/" ? `${authBase(returnTo)}/login?returnTo=${encodeURIComponent(returnTo)}` : `${authBase(returnTo)}/login`;
    const { cap, failed: capFailed, retry: retryCap } = useCapabilities();
    const [email, setEmail] = useState("");
    const [sent, setSent] = useState(false);
    const [err, setErr] = useState("");
    const [busy, setBusy] = useState(false);
    const submitRef = useRef(false);
    const safeEmailInput = safeStr(email, 254);
    const safeSent = sent === true;
    const safeBusy = busy === true;
    const submit = async (e) => {
        prevent(e);
        if (submitRef.current) return;
        submitRef.current = true;
        const validEmail = safeEmail(safeEmailInput);
        // A malformed address is the user's typo, not an enumeration
        // probe: keep them in the form with a clear message instead
        // of a fake "sent" screen with no way back.
        if (!validEmail) { setErr(tr("أدخل بريداً إلكترونياً صحيحاً")); submitRef.current = false; return; }
        setErr("");
        setBusy(true);
        try {
            await api.post("/auth/forgot-password", { email: validEmail });
            setSent(true);
        } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); submitRef.current = false; }
    };
    return (
        <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] px-[14px] py-10" style={{ paddingBottom: "calc(40px + var(--safe-bottom))" }}>
            <div className="w-full max-w-md bg-[var(--surface)] rounded-[20px] border border-[var(--border)] p-6 sm:p-8 shadow-2xl">
                <div className="flex items-center justify-between mb-3">
                    <Link to={loginHref} className="text-sm text-[var(--text-muted)] hover:text-[var(--primary-text)] font-arabic-body inline-flex items-center gap-1"><ArrowLeft className="w-4 h-4 rtl:rotate-180" aria-hidden="true" />{tr(" العودة")}</Link>
                    <LangButton />
                </div>
                <h1 className="font-arabic font-black text-2xl text-center text-[var(--text)] mb-1">{t("forgot_password")}</h1>
                <p className="text-sm text-center text-[var(--text-muted)] mb-6 font-arabic-body">{tr("سنرسل لك رابط إعادة التعيين على بريدك الإلكتروني")}</p>
                <CapabilitiesNotice failed={capFailed} retry={retryCap} />
                {err && <div data-testid="forgot-error" className="bg-[var(--danger)]/10  text-[var(--danger)] text-sm rounded-xl p-3 mb-4 font-arabic-body">{safeStr(err, 500)}</div>}
                {cap.loaded && !cap.passwordReset ? (
                    <div data-testid="forgot-unavailable" className="rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] p-4 text-sm text-[var(--text)] font-arabic-body space-y-3">
                        <p>{tr("استعادة كلمة المرور غير مفعّلة حالياً. ادخل برمز يصلك على بريدك بدلاً من ذلك.")}</p>
                        <Link to={loginHref} data-testid="forgot-otp-cta" className="block text-center bg-[var(--primary)] text-[var(--on-primary)] min-h-[48px] py-3 rounded-full font-bold text-sm font-arabic">{tr("الدخول برمز البريد")}</Link>
                    </div>
                ) : safeSent ? (
                    <div className="space-y-3">
                        <div className="bg-[var(--success)]/10 text-[var(--success)] rounded-xl p-4 text-sm font-arabic-body">
                            <div className="text-base font-bold mb-1">{tr("إذا كان البريد مسجلاً، فسيتم إرسال رابط إعادة التعيين")}</div>
                            <p className="text-xs text-[var(--text-muted)] mt-2">{tr("تحقق من صندوق البريد الوارد ومجلد الـ Spam. الرابط صالح لمدة ساعة.")}</p>
                        </div>
                        <button type="button" data-testid="forgot-correct-email" onClick={() => setSent(false)} className="w-full text-xs text-[var(--primary-text)] font-bold font-arabic-body">{tr("تصحيح البريد أو إعادة الإرسال")}</button>
                    </div>
                ) : (
                    <form onSubmit={submit} className="space-y-3">
                        <Field icon={Mail} type="email" autoComplete="email" name="email" placeholder={t("email")} value={safeEmailInput} onChange={(v) => setEmail(safeStr(v, 254))} testid="forgot-email" />
                        <Button type="submit" data-testid="forgot-submit" disabled={safeBusy} style={{ width: "100%" }}>
                            {safeBusy ? t("loading") : tr("إرسال رابط الاستعادة")}
                        </Button>
                    </form>
                )}
            </div>
        </div>
    );
}

function passwordStrength(pw) { return policyStrength(pw); }

function PasswordFieldWithStrength(props) {
    const [show, setShow] = useState(false);
    const safeShow = show === true;
    const rawValue = get(props, "value");
    const safeValue = typeof rawValue === "string" ? rawValue.slice(0, PASSWORD_MAX) : "";
    const safePlaceholder = safeStr(get(props, "placeholder"), 200);
    const rawTestid = safeStr(get(props, "testid"), 64);
    const safeTestid = /^[A-Za-z0-9_-]{1,64}$/.test(rawTestid) ? rawTestid : undefined;
    const safeOnChange = (e) => { try { const f = get(props, "onChange"); if (typeof f === "function") f(eventValue(e).slice(0, PASSWORD_MAX)); } catch (_) {} };
    const s = safeValue ? passwordStrength(safeValue) : null;
    return (
        <div>
            <div className="flex items-center bg-[var(--surface-elevated)] rounded-xl border border-[var(--border)] focus-within:border-[var(--primary)] px-3">
                <Lock className="w-4 h-4 text-[var(--text-muted)]" />
                <input aria-label={safePlaceholder} data-testid={safeTestid} name="new-password" autoComplete="new-password" type={safeShow ? "text" : "password"} required minLength={8} maxLength={PASSWORD_MAX} value={safeValue} onChange={safeOnChange} placeholder={safePlaceholder}
                    className="flex-1 min-w-0 w-full bg-transparent outline-none px-3 py-3 text-sm text-[var(--text)] font-arabic-body" />
                <button type="button" onClick={() => setShow(!safeShow)} aria-label={tr(safeShow ? "إخفاء كلمة المرور" : "إظهار كلمة المرور")} aria-pressed={safeShow} className="text-[var(--text-muted)] p-2 -m-1">
                    {safeShow ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
            </div>
            {s && (
                <div className="mt-1.5 flex items-center gap-2">
                    <div className="flex-1 h-1 bg-[var(--surface-elevated)] rounded-full overflow-hidden">
                        <div className={`${s.color} ${s.width} h-full transition-all`}></div>
                    </div>
                    <span className="text-[12px] font-arabic-body text-[var(--text-muted)]">{tr(s.label)}</span>
                </div>
            )}
        </div>
    );
}

export function ResetPasswordPage() {
    const { t, tr } = useI18n();
    const { cap, failed: capFailed, retry: retryCap } = useCapabilities();
    const nav = useSafeNavigate();
    const [params] = useSafeSearchParams();
    const token = safeToken(params.get("token"));
    const returnTo = sanitizeReturnTo(params.get("returnTo")) || "/";
    const loginHref = returnTo !== "/" ? `${authBase(returnTo)}/login?returnTo=${encodeURIComponent(returnTo)}` : `${authBase(returnTo)}/login`;
    const [passwordState, setPassword] = useState("");
    const [confirmState, setConfirmPw] = useState("");
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState("");
    const [success, setSuccess] = useState(false);
    const submitRef = useRef(false);
    const password = typeof passwordState === "string" ? passwordState.slice(0, 1024) : "";
    const confirmPw = typeof confirmState === "string" ? confirmState.slice(0, 1024) : "";
    const safeBusy = busy === true;
    const safeErr = safeStr(err, 500);
    const safeSuccess = success === true;
    const safeConfirmPw = confirmPw;
    const submit = async (e) => {
        prevent(e);
        if (submitRef.current || !token) return;
        setErr("");
        const pwError = validateNewPassword(password);
        if (pwError) { setErr(tr(pwError)); return; }
        if (password !== confirmPw) { setErr(tr("كلمتا المرور غير متطابقتين")); return; }
        if (submitRef.current) return;
        submitRef.current = true;
        setBusy(true);
        try {
            await api.post("/auth/reset-password", { token, new_password: password });
            setSuccess(true); setPassword(""); setConfirmPw("");
            try { setTimeout(() => nav(loginHref, { replace: true }), 2000); } catch (_) {}
        } catch (e) {
            setErr(errMsg(e) || tr("حدث خطأ، حاول لاحقاً"));
        } finally { setBusy(false); submitRef.current = false; }
    };
    return (
        <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] px-[14px] py-10" style={{ paddingBottom: "calc(40px + var(--safe-bottom))" }}>
            <div className="w-full max-w-md bg-[var(--surface)] rounded-[20px] border border-[var(--border)] p-6 sm:p-8 shadow-2xl">
                <div className="flex items-center justify-between mb-2">
                    <Link to={loginHref} data-testid="reset-back-login" className="inline-flex min-h-11 items-center gap-1 text-sm text-[var(--text-muted)] hover:text-[var(--primary-text)] font-arabic-body"><ArrowLeft className="w-4 h-4 rtl:rotate-180" aria-hidden="true" />{tr("العودة")}</Link>
                    <LangButton />
                </div>
                <h1 className="font-arabic font-black text-2xl text-center text-[var(--text)] mb-2">{t("reset_password")}</h1>
                <p className="text-sm text-center text-[var(--text-muted)] mb-6 font-arabic-body">{tr("اختر كلمة مرور قوية وآمنة")}</p>
                <CapabilitiesNotice failed={capFailed} retry={retryCap} />
                {safeSuccess ? (
                    <div className="bg-[var(--success)]/10 text-[var(--success)] rounded-xl p-4 text-sm font-arabic-body text-center">{tr("تم تغيير كلمة المرور بنجاح! جاري تحويلك...")}</div>
                ) : !token ? (
                    <div data-testid="reset-no-token" className="rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] p-4 text-sm text-[var(--text)] font-arabic-body space-y-3 text-center">
                        <p>{tr("رابط إعادة التعيين غير صالح أو منتهٍ. اطلب رابطاً جديداً.")}</p>
                        <Link to={`${authBase(returnTo)}/forgot-password`} data-testid="reset-request-new" className="block bg-[var(--primary)] text-[var(--on-primary)] min-h-[48px] py-3 rounded-full font-bold text-sm font-arabic">{tr("طلب رابط جديد")}</Link>
                    </div>
                ) : cap.loaded && !cap.passwordReset ? (
                    <div data-testid="reset-unavailable" className="rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] p-4 text-sm text-[var(--text)] font-arabic-body space-y-3 text-center">
                        <p>{tr("استعادة كلمة المرور غير مفعّلة حالياً. ادخل برمز يصلك على بريدك بدلاً من ذلك.")}</p>
                        <Link to={loginHref} className="block bg-[var(--primary)] text-[var(--on-primary)] min-h-[48px] py-3 rounded-full font-bold text-sm font-arabic">{tr("الدخول برمز البريد")}</Link>
                    </div>
                ) : (
                    <form onSubmit={submit} className="space-y-3">
                        {safeErr && <div className="bg-[var(--danger)]/10  text-[var(--danger)] text-sm rounded-xl p-3 font-arabic-body">{safeErr}</div>}
                        <PasswordFieldWithStrength value={password} onChange={setPassword} placeholder={tr("كلمة المرور الجديدة")} testid="reset-password" />
                        <PasswordFieldWithStrength value={safeConfirmPw} onChange={setConfirmPw} placeholder={tr("تأكيد كلمة المرور")} testid="reset-confirm-password" />
                        <Button type="submit" data-testid="reset-submit" disabled={safeBusy || !token} style={{ width: "100%" }}>{safeBusy ? t("loading") : tr("حفظ كلمة المرور الجديدة")}</Button>
                    </form>
                )}
            </div>
        </div>
    );
}

function Field(props) {
    const Icon = get(props, "icon");
    const SafeIcon = typeof Icon === "function" || isObj(Icon) ? Icon : null;
    const rawType = get(props, "type");
    const safeType = ["text", "email", "tel", "password"].includes(rawType) ? rawType : "text";
    const safePlaceholder = safeStr(get(props, "placeholder"), 200);
    const rawValue = get(props, "value");
    const safeValue = typeof rawValue === "string" ? rawValue.slice(0, 1024) : "";
    const safeOnChange = (e) => { try { const f = get(props, "onChange"); if (typeof f === "function") f(eventValue(e).slice(0, 1024)); } catch (_) {} };
    const rawTestid = safeStr(get(props, "testid"), 64);
    const safeTestid = /^[A-Za-z0-9_-]{1,64}$/.test(rawTestid) ? rawTestid : undefined;
    const rawMin = get(props, "minLength");
    const safeMinLength = typeof rawMin === "number" && Number.isFinite(rawMin) ? Math.max(0, Math.min(1024, Math.floor(rawMin))) : undefined;
    const safeInvalid = get(props, "invalid") === true;
    const rawRequired = get(props, "required");
    const safeRequired = rawRequired === undefined ? true : rawRequired === true;
    const safeAttr = (k) => { const v = safeStr(get(props, k), 64); return /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : undefined; };
    return (
        <div className="flex items-center bg-[var(--surface-elevated)] rounded-xl border border-[var(--border)] focus-within:border-[var(--primary)] px-3">
            {SafeIcon ? <SafeIcon className="w-4 h-4 text-[var(--text-muted)]" /> : null}
            <input aria-label={safePlaceholder} aria-invalid={safeInvalid || undefined} aria-describedby={safeInvalid ? "login-error" : undefined} dir={safeType === "email" || safeType === "tel" ? "ltr" : undefined} data-testid={safeTestid} type={safeType} name={safeAttr("name")} autoComplete={safeAttr("autoComplete")} required={safeRequired} minLength={safeMinLength} value={safeValue} onChange={safeOnChange} placeholder={safePlaceholder}
                className="flex-1 min-w-0 w-full bg-transparent outline-none px-3 py-3 text-sm text-[var(--text)] font-arabic-body" />
        </div>
    );
}
