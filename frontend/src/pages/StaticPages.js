import { Link, useLocation, useNavigate } from "react-router-dom";
import { ChevronLeft, Bell, Globe, Shield, FileText, Info, Mail, HelpCircle, Lock, Trash2, Moon } from "lucide-react";
import { useAuth as rawUseAuth } from "@/contexts/AuthContext";
import { useTheme as rawUseTheme } from "@/contexts/ThemeContext";
import { useI18n as rawUseI18n, tr as rawTr } from "@/contexts/I18nContext";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import rawApi from "@/lib/api";
import { APEX_HOST as rawApexHost, CONTACT_EMAIL as rawContactEmail, SUPPORT_EMAIL as rawSupportEmail } from "@/lib/siteConfig";
import NotificationsPanel from "@/components/NotificationsPanel";
import { SessionsPanel, ResendVerificationButton } from "@/components/account/AccountPanels";
import { AccountSettingsPanels } from "@/components/account/AccountSettingsPanels";
import SessionUnknownCard from "@/components/account/SessionUnknownCard";
import { useCountry as rawUseCountry } from "@/contexts/CountryContext";
import { formatAuthError } from "@/lib/authErrors";
import { QRCodeSVG } from "qrcode.react";
import { toast as rawToast } from "sonner";
import { confirmDialog as rawConfirmDialog, promptDialog as rawPromptDialog } from "@/lib/appDialog";
import { PageSEO } from "@/components/SEO";
import { ShaaryMark } from "@/components/ui";

const BIDI_RE = /[\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c\ufeff\u{e0000}-\u{e007f}]/gu;
const LONE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
function safeStr(v, max = 300) { try { if (typeof v !== "string") return ""; return v.replace(BIDI_RE, "").replace(LONE_RE, "").slice(0, max).replace(LONE_RE, ""); } catch (_) { return ""; } }
function safeNum(v, max = 1e15) { try { if (typeof v === "boolean" || v == null || typeof v === "object") return 0; if (typeof v === "string" && !/^\d{1,15}(\.\d{1,4})?$/.test(v.trim())) return 0; const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0; } catch (_) { return 0; } }
function safeInt(v, max = 1e9) { return Math.floor(safeNum(v, max)); }
function numOrNull(v) { try { if (v == null) return null; const n = safeNum(v); return n > 0 ? n : null; } catch (_) { return null; } }
function safeId(v) { try { const s = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v : ""; return /^[A-Za-z0-9_-]{1,64}$/.test(s) && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : null; } catch (_) { return null; } }
function safeKey(v) { try { const s = typeof v === "string" ? v : ""; return /^[A-Za-z0-9_-]{1,64}$/.test(s) && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : ""; } catch (_) { return ""; } }
function safeSlug(v) { try { const s = safeStr(v, 128).trim(); return s && !/[\s\/\\?#%<>"'`\u0000-\u001f]/.test(s) && s !== ".." && s !== "." && !s.startsWith(".") && !s.endsWith(".") && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : ""; } catch (_) { return ""; } }
function isObj(v) { try { return !!v && typeof v === "object" && !Array.isArray(v); } catch (_) { return false; } }
function getF(o, k) { try { return isObj(o) || Array.isArray(o) ? o[k] : undefined; } catch (_) { return undefined; } }
function safeUrl(v) { try { const s = safeStr(v, 2048).trim(); if (!s || /[\s\\]/.test(s)) return ""; if (s.startsWith("/") && !s.startsWith("//")) return safeInternalPath(s); const u = new URL(s); return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password ? u.href : ""; } catch (_) { return ""; } }
function safeInternalPath(v) { try { const s = safeStr(v, 2048).trim(); if (!s.startsWith("/") || s.startsWith("//") || /[\s\\\u0000-\u001f]/.test(s) || /%(?:2f|5c|00)/i.test(s)) return ""; let dec = s; try { dec = decodeURIComponent(s); } catch (_) { return ""; } if (dec.startsWith("//") || dec.includes("\\") || /^[a-z][a-z0-9+.-]*:/i.test(dec.slice(1))) return ""; if (/[?&](?:token|access_token|refresh_token|password|otp|code|secret)=/i.test(s)) { const u = new URL(s, "https://x.invalid"); for (const k of ["token","access_token","refresh_token","password","otp","code","secret"]) u.searchParams.delete(k); return u.pathname + u.search + u.hash; } return s; } catch (_) { return ""; } }
function safeDateTime(v) { try { const s = safeStr(v, 64).trim(); if (!s) return null; const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s); const d = new Date(s); if (Number.isNaN(d.getTime())) return null; if (m) { const chk = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); if (chk.getUTCFullYear() !== +m[1] || chk.getUTCMonth() !== +m[2] - 1 || chk.getUTCDate() !== +m[3]) return null; } const y = d.getUTCFullYear(); return y >= 2000 && y <= 2100 ? d.toISOString() : null; } catch (_) { return null; } }
function safeCountry(v) { try { const s = typeof v === "string" ? v.trim().toUpperCase() : ""; return /^[A-Z]{2}$/.test(s) ? s : ""; } catch (_) { return ""; } }
function safeLang(v) { try { const s = typeof v === "string" ? v.trim() : ""; return /^[a-z]{2}(-[A-Za-z]{2})?$/.test(s) ? s : ""; } catch (_) { return ""; } }
function safeCurrency(v) { try { const s = typeof v === "string" ? v.trim().toUpperCase() : ""; return /^[A-Z]{3}$/.test(s) ? s : ""; } catch (_) { return ""; } }
function redact(s) { return s.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]").replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, "[redacted]").replace(/\b(token|access_token|refresh_token|password|secret|otp|code)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]").replace(/\b[A-Za-z0-9+/=_-]{40,}\b/g, "[redacted]"); }
function safeError(v, max = 500) { try { return redact(safeStr(typeof v === "string" ? v : "", max)).trim(); } catch (_) { return ""; } }
function errorDetail(e) { try { const d = getF(getF(getF(e, "response"), "data"), "detail"); if (typeof d === "string") return safeError(d); if (Array.isArray(d)) return safeError(d.map((x) => safeStr(getF(x, "msg") || getF(x, "message") || (typeof x === "string" ? x : ""), 200)).filter(Boolean).join(" ")); return ""; } catch (_) { return ""; } }
function safePrimitives(raw, maxStr = 500) { const out = {}; try { if (!isObj(raw)) return out; for (const k of Object.keys(raw).slice(0, 100)) { if (k === "__proto__" || k === "constructor" || k === "prototype" || /token|password|secret|otp/i.test(k)) continue; try { const v = raw[k]; if (typeof v === "string") out[k] = safeStr(v, maxStr); else if (typeof v === "number" && Number.isFinite(v)) out[k] = Math.max(-1e15, Math.min(v, 1e15)); else if (typeof v === "boolean" || v === null) out[k] = v; } catch (_) {} } } catch (_) {} return out; }
function safeDeep(v, depth = 0) { try { if (typeof v === "string") return safeStr(v, 1000); if (typeof v === "number") return Number.isFinite(v) ? Math.max(-1e15, Math.min(v, 1e15)) : 0; if (typeof v === "boolean" || v === null) return v; if (depth >= 4) return null; if (Array.isArray(v)) { const out = []; for (const it of v.slice(0, 100)) { try { out.push(safeDeep(it, depth + 1)); } catch (_) { out.push(null); } } return out; } if (isObj(v)) { const out = {}; for (const k of Object.keys(v).slice(0, 100)) { if (!/^[A-Za-z0-9_-]{1,64}$/.test(k) || k === "__proto__" || k === "constructor" || k === "prototype" || /token|password|secret/i.test(k)) continue; try { out[k] = safeDeep(v[k], depth + 1); } catch (_) {} } return out; } return null; } catch (_) { return null; } }
function cleanList(raw, cleaner, cap = 200) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) { arr = []; } for (const it of arr.slice(0, cap)) { let c = null; try { c = cleaner(it); } catch (_) { c = null; } const key = c && (c.id || c.key || c.code); if (c && key && !seen.has(key)) { seen.add(key); out.push(c); } } return out; }
function safeCursor(v) { try { const s = typeof v === "string" ? v : ""; return s.length >= 1 && s.length <= 1024 && !/[\s\\\u0000-\u001f\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c\ufeff]/.test(s) && s !== "__proto__" ? s : null; } catch (_) { return null; } }
function safeApiPath(v) { try { const s = safeStr(v, 2048).trim(); if (!s.startsWith("/") || s.startsWith("//") || /[\s\\\u0000-\u001f]/.test(s) || /%(?:2e|2f|5c|00)/i.test(s)) return ""; if (s.split(/[/?#]/).some((seg) => seg === ".." || seg === ".")) return ""; return s; } catch (_) { return ""; } }
function safeParams(raw) { const out = {}; try { if (!isObj(raw)) return out; for (const k of Object.keys(raw).slice(0, 50)) { if (!/^[A-Za-z0-9_.\[\]-]{1,64}$/.test(k) || k === "__proto__" || k === "constructor" || k === "prototype") continue; try { const v = raw[k]; if (typeof v === "string") { const s = safeStr(v, 512); if (s) out[k] = s; } else if (typeof v === "number" && Number.isFinite(v)) out[k] = v; else if (typeof v === "boolean") out[k] = v; } catch (_) {} } } catch (_) {} return out; }
function safeBody(raw) { const out = {}; try { if (!isObj(raw)) return out; for (const k of Object.keys(raw).slice(0, 50)) { if (!/^[A-Za-z0-9_-]{1,64}$/.test(k) || k === "__proto__" || k === "constructor" || k === "prototype") continue; try { const v = raw[k]; if (typeof v === "string") out[k] = /password|token|code|secret/i.test(k) ? v.slice(0, 8192) : safeStr(v, 8192); else if (typeof v === "number" && Number.isFinite(v)) out[k] = v; else if (typeof v === "boolean" || v === null) out[k] = v; } catch (_) {} } } catch (_) {} return out; }
function wrapApi(rawApi) { const call = (method) => (path, a, b) => { const p = safeApiPath(path); if (!p) return Promise.reject(new Error("bad path")); const isPost = method === "post"; const body = isPost ? safeBody(a) : undefined; const opts = isPost ? b : a; const safeOpts = isObj(opts) ? { ...safePrimitives(opts), params: safeParams(getF(opts, "params")) } : undefined; return Promise.resolve().then(() => isPost ? rawApi.post(p, body, safeOpts) : rawApi.get(p, safeOpts)).then((res) => { let data = null; try { data = getF(res, "data"); } catch (_) { data = null; } return { data }; }); }; return { get: call("get"), post: call("post") }; }

const api = wrapApi(rawApi);
function tr(v) { try { const r = rawTr(v); return typeof r === "string" ? safeStr(r, 4000) : safeStr(v, 4000); } catch (_) { return safeStr(v, 4000); } }
const toast = { error: (m) => { try { rawToast.error(safeError(m) || tr("تعذر إرسال الطلب")); } catch (_) {} }, success: (m) => { try { rawToast.success(safeStr(m, 500)); } catch (_) {} } };
async function confirmDialog(msg) { try { return (await rawConfirmDialog(safeStr(msg, 1000))) === true; } catch (_) { return false; } }
async function promptDialog(msg) { try { const r = await rawPromptDialog(safeStr(msg, 1000)); return typeof r === "string" ? safeStr(r, 1000) : null; } catch (_) { return null; } }
function safeEmail(v) { const e = safeStr(v, 254).trim(); return /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(e) ? e : ""; }
const CONTACT_EMAIL = safeEmail(rawContactEmail);
const SUPPORT_EMAIL = safeEmail(rawSupportEmail);
const APEX_HOST = (() => { const h = safeStr(rawApexHost, 253).trim().toLowerCase(); return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(h) ? h : ""; })();
const LANGS = ["auto", "ar", "en", "ur", "hi", "bn", "fr"];
function useI18n() { let r = {}; try { r = rawUseI18n(); } catch (_) { r = {}; } if (!isObj(r)) r = {}; let available = []; try { available = Array.isArray(r.available) ? [...new Set(r.available.filter((l) => LANGS.includes(l)))] : []; } catch (_) { available = []; } if (!available.length) available = LANGS.slice(); return { t: (k) => { try { const v = typeof r.t === "function" ? r.t(safeKey(k)) : ""; return typeof v === "string" ? safeStr(v, 500) : safeKey(k); } catch (_) { return safeKey(k); } }, tr, lang: LANGS.includes(getF(r, "lang")) ? r.lang : "ar", available, isAutoLanguage: getF(r, "isAutoLanguage") === true, setLang: (l) => { try { if (LANGS.includes(l) && typeof r.setLang === "function") r.setLang(l); } catch (_) {} } }; }
function useAuth() { let r = {}; try { r = rawUseAuth(); } catch (_) { r = {}; } if (!isObj(r)) r = {}; const u = getF(r, "user"); const st = getF(r, "sessionState"); const user = useMemo(() => (isObj(u) ? safePrimitives(u) : null), [u]); return { user, sessionState: ["checking","authenticated","guest","unknown"].includes(st) ? st : (isObj(u) ? "authenticated" : "guest"), loading: getF(r, "loading") === true, logout: () => { try { if (typeof r.logout === "function") return r.logout(); } catch (_) {} return undefined; } }; }
function useCountry() { let r = {}; try { r = rawUseCountry(); } catch (_) { r = {}; } if (!isObj(r)) r = {}; return { country: safeCountry(getF(r, "country")), setCountry: (c) => { try { if (typeof r.setCountry === "function") r.setCountry(safeCountry(c)); } catch (_) {} } }; }
function useTheme() { let r = {}; try { r = rawUseTheme(); } catch (_) { r = {}; } if (!isObj(r)) r = {}; return { themeMode: ["system", "light", "dark"].includes(getF(r, "themeMode")) ? r.themeMode : "system", isDark: getF(r, "isDark") === true, setThemeMode: (m) => { try { if (["system", "light", "dark"].includes(m) && typeof r.setThemeMode === "function") r.setThemeMode(m); } catch (_) {} } }; }
function cleanMfaStatus(data) { if (!isObj(data)) return null; const rem = getF(data, "recovery_codes_remaining"); return { enabled: getF(data, "enabled") === true, recovery_codes_remaining: rem == null ? null : safeInt(rem, 1000) }; }
function cleanRecoveryCodes(raw) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) { arr = []; } for (const c of arr.slice(0, 20)) { const code = safeStr(c, 64).trim(); if (/^[A-Za-z0-9-]{4,64}$/.test(code) && !seen.has(code)) { seen.add(code); out.push(code); } } return out; }
function cleanMfaSetup(data) { if (!isObj(data)) return null; const secret = safeStr(getF(data, "secret"), 128).trim(); const codes = cleanRecoveryCodes(getF(data, "recovery_codes")); const otp = safeStr(getF(data, "otpauth_url") || getF(data, "otpauth_uri"), 512).trim(); return { secret: /^[A-Za-z2-7= -]{8,128}$/.test(secret) ? secret : "", otpauth_url: otp.startsWith("otpauth://totp/") ? otp : "", recovery_codes: codes.length ? codes : undefined, done: getF(data, "done") === true }; }
function mfaError(e, fallback) { return formatAuthError(e, tr, fallback); }
function cleanSections(raw) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) { arr = []; } for (const sec of arr.slice(0, 50)) { try { if (!Array.isArray(sec)) continue; const heading = safeStr(sec[0], 300); const body = safeStr(sec[1], 4000); if (heading && body && !seen.has(heading)) { seen.add(heading); out.push([heading, body]); } } catch (_) {} } return out; }

function MfaSecurityPanel() {
    const { tr } = useI18n();
    const { user } = useAuth();
    const [status, setStatus] = useState(undefined); // undefined=loading, null=error
    const [setup, setSetup] = useState(null);
    const [code, setCode] = useState("");
    const [currentPassword, setCurrentPassword] = useState("");
    const [notice, setNotice] = useState("");
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const safeStatus = cleanMfaStatus(status);
    const safeSetup = cleanMfaSetup(setup);
    const safeCode = safeStr(code, 64);
    const safeNotice = safeError(notice);
    const safeBusy = busy === true;
    const refresh = useCallback(async () => {
        try { const { data } = await api.get("/auth/mfa/status"); setStatus(cleanMfaStatus(data) || null); }
        catch { setStatus(null); }
    }, []);
    useEffect(() => { refresh(); }, [refresh]);
    const guard = async (fn) => { if (busyRef.current) return; busyRef.current = true; setBusy(true); setNotice(""); try { await fn(); } finally { busyRef.current = false; setBusy(false); } };
    const enroll = () => guard(async () => {
        try {
            const body = safeStr(currentPassword, 256) ? { current_password: safeStr(currentPassword, 256) } : {};
            const { data } = await api.post("/auth/mfa/enroll", body);
            setCurrentPassword("");
            const clean = cleanMfaSetup(data);
            if (clean && clean.secret) setSetup(clean);
            else setNotice(tr("تعذر بدء التحقق الثنائي"));
        } catch (e) { setNotice(mfaError(e, tr("تعذر بدء التحقق الثنائي"))); }
    });
    const verify = () => guard(async () => {
        try {
            const { data } = await api.post("/auth/mfa/enroll/verify", { code: safeCode.trim() });
            setSetup(cleanMfaSetup({ recovery_codes: getF(data, "recovery_codes"), done: true }));
            setCode("");
            await refresh();
        } catch (e) { setNotice(mfaError(e, tr("رمز التحقق غير صحيح"))); }
    });
    const regenerate = () => guard(async () => {
        let confirmed = false;
        try { confirmed = await confirmDialog(tr("إنشاء رموز استرداد جديدة سيُبطل الرموز القديمة فوراً. متابعة؟")); } catch (_) { confirmed = false; }
        if (!confirmed) return;
        try {
            const { data } = await api.post("/auth/mfa/recovery-codes", { code: safeCode.trim() });
            setSetup(cleanMfaSetup({ recovery_codes: getF(data, "recovery_codes"), done: true }));
            setCode("");
            await refresh();
            setNotice(tr("تم إنشاء رموز استرداد جديدة"));
        } catch (e) { setNotice(mfaError(e, tr("أدخل رمز التحقق الحالي"))); }
    });
    const disable = () => guard(async () => {
        let confirmed = false;
        try { confirmed = await confirmDialog(tr("تعطيل التحقق بخطوتين يقلل حماية حسابك. متابعة؟")); } catch (_) { confirmed = false; }
        if (!confirmed) return;
        try {
            await api.post("/auth/mfa/disable", { code: safeCode.trim() });
            setCode(""); setSetup(null);
            await refresh();
            setNotice(tr("تم تعطيل التحقق الثنائي. سجّل الدخول مرة أخرى."));
        } catch (e) { setNotice(mfaError(e, tr("رمز التحقق غير صحيح"))); }
    });
    const copyText = async (text, doneMsg) => {
        try { await navigator.clipboard.writeText(text); toast.success(doneMsg); }
        catch (_) { setNotice(tr("تعذر النسخ؛ انسخ النص يدوياً.")); }
    };
    const downloadCodes = (codes) => {
        try {
            const blob = new Blob([codes.join("\n") + "\n"], { type: "text/plain" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url; a.download = "shaary-recovery-codes.txt";
            document.body.appendChild(a); a.click(); a.remove();
            URL.revokeObjectURL(url);
        } catch (_) { setNotice(tr("تعذر تنزيل الرموز؛ انسخها يدوياً.")); }
    };
    const accountLabel = safeStr(user && user.email, 120) || "account";
    const otpauth = safeSetup && (safeSetup.otpauth_url
        || (safeSetup.secret
            ? `otpauth://totp/Shaary:${encodeURIComponent(accountLabel)}?secret=${safeSetup.secret.replace(/\s/g, "")}&issuer=Shaary`
            : ""));
    return (
        <section className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4 mb-3" data-testid="mfa-security-panel" id="mfa">
            <div className="flex items-center gap-3 mb-2">
                <Shield className="w-5 h-5 text-[var(--primary-text)]" />
                <div>
                    <h2 className="font-arabic font-bold text-sm text-[var(--text)]">{tr("التحقق بخطوتين")}</h2>
                    <p className="text-xs text-[var(--text-muted)] font-arabic-body">
                        {status === undefined ? tr("جاري التحميل...")
                            : status === null ? tr("تعذر التحقق من حالة التحقق بخطوتين.")
                            : safeStatus?.enabled ? tr("مفعّل لحماية تسجيل الدخول")
                            : tr("أضف تطبيق مصادقة لحماية حسابك")}
                    </p>
                </div>
            </div>
            {safeNotice && <p role="status" className="text-xs text-[var(--danger)] mb-2 font-arabic-body">{safeNotice}</p>}
            {status === null && !safeSetup ? (
                <button type="button" data-testid="mfa-status-retry" onClick={refresh}
                    className="border border-[var(--border)] px-3 rounded-xl text-xs font-bold text-[var(--text)] min-h-12">
                    {tr("إعادة المحاولة")}
                </button>
            ) : safeSetup?.recovery_codes ? (
                <div className="rounded-xl bg-[var(--warning)]/10 p-3 text-xs text-[var(--text)]">
                    <b>{tr("احفظ رموز الاسترداد الآن؛ لن تظهر مرة أخرى.")}</b>
                    <p className="mt-2 break-all font-mono" data-testid="mfa-recovery-codes">{safeSetup.recovery_codes.join(" · ")}</p>
                    <div className="flex gap-2 mt-3">
                        <button type="button" data-testid="mfa-codes-copy"
                            onClick={() => copyText(safeSetup.recovery_codes.join("\n"), tr("تم نسخ رموز الاسترداد"))}
                            className="border border-[var(--border)] px-3 rounded-xl text-xs font-bold text-[var(--text)] min-h-12">{tr("نسخ الرموز")}</button>
                        <button type="button" data-testid="mfa-codes-download"
                            onClick={() => downloadCodes(safeSetup.recovery_codes)}
                            className="border border-[var(--border)] px-3 rounded-xl text-xs font-bold text-[var(--text)] min-h-12">{tr("تنزيل الرموز")}</button>
                    </div>
                </div>
            ) : safeSetup ? (
                <div className="space-y-2">
                    <p className="text-xs text-[var(--text-muted)] font-arabic-body">{tr("امسح رمز QR بتطبيق المصادقة، أو أضف المفتاح يدوياً، ثم أدخل الرمز:")}</p>
                    {otpauth && (
                        <div className="bg-[var(--surface)] p-3 rounded-xl w-fit" data-testid="mfa-qr">
                            <QRCodeSVG value={otpauth} size={160} />
                        </div>
                    )}
                    <div className="flex items-center gap-2">
                        <code className="flex-1 break-all rounded-lg bg-[var(--surface-elevated)] p-2 text-xs" data-testid="mfa-secret">{safeSetup.secret}</code>
                        <button type="button" data-testid="mfa-secret-copy"
                            onClick={() => copyText(safeSetup.secret, tr("تم نسخ المفتاح"))}
                            className="border border-[var(--border)] px-3 rounded-xl text-xs font-bold text-[var(--text)] min-h-12">{tr("نسخ")}</button>
                    </div>
                    <input aria-label={tr("رمز من 6 أرقام")} value={safeCode}
                        onChange={(e) => setCode(safeStr(e.target.value, 64))}
                        name="one-time-code" autoComplete="one-time-code" inputMode="numeric"
                        maxLength={64} placeholder={tr("رمز من 6 أرقام")}
                        className="w-full rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] px-3 py-2 text-sm min-h-12" />
                    <button type="button" disabled={safeBusy} onClick={verify}
                        className="bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 rounded-xl text-xs font-bold min-h-12">{tr("تأكيد وتفعيل")}</button>
                </div>
            ) : status === undefined ? null : safeStatus?.enabled ? (
                <>
                    <div className="flex flex-wrap gap-2">
                        <input aria-label={tr("رمز للتحكم بالحماية")} value={safeCode}
                            onChange={(e) => setCode(safeStr(e.target.value, 64))}
                            name="one-time-code" autoComplete="one-time-code" inputMode="numeric"
                            maxLength={64} placeholder={tr("رمز للتحكم بالحماية")}
                            className="flex-1 rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] px-3 py-2 text-sm min-h-12" />
                        <button type="button" disabled={safeBusy} onClick={regenerate}
                            className="border border-[var(--border)] px-3 rounded-xl text-xs font-bold text-[var(--text)] min-h-12"
                            data-testid="mfa-regenerate-recovery">{tr("إنشاء رموز جديدة")}</button>
                        <button type="button" disabled={safeBusy} onClick={disable}
                            data-testid="mfa-disable"
                            className="text-[var(--danger)] border border-[var(--danger)]/40 px-3 rounded-xl text-xs font-bold min-h-12">{tr("تعطيل")}</button>
                    </div>
                    <p className="text-[12px] text-[var(--text-muted)] font-arabic-body mt-2" data-testid="mfa-recovery-remaining">
                        {tr("رموز الاسترداد المتبقية")}: {safeStatus.recovery_codes_remaining ?? "—"}
                    </p>
                </>
            ) : (
                <div className="space-y-2">
                    <p className="text-xs text-[var(--text-muted)] font-arabic-body">{tr("أدخل كلمة المرور الحالية لتأكيد هويتك قبل تفعيل التحقق بخطوتين")}</p>
                    <input aria-label={tr("كلمة المرور الحالية")} type="password"
                        value={safeStr(currentPassword, 256)}
                        onChange={(e) => setCurrentPassword(safeStr(e.target.value, 256))}
                        name="current-password" autoComplete="current-password" maxLength={256}
                        placeholder={tr("كلمة المرور الحالية")}
                        className="w-full rounded-2xl bg-[var(--surface-elevated)] border border-[var(--border)] px-3 py-2 text-sm min-h-12"
                        data-testid="mfa-current-password" />
                    <button type="button" disabled={safeBusy} onClick={enroll}
                        className="bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 rounded-xl text-xs font-bold min-h-12">{tr("تفعيل التحقق بخطوتين")}</button>
                </div>
            )}
        </section>
    );
}

export function SettingsPage() {
    const { user, logout, sessionState, loading } = useAuth();
    const { themeMode, setThemeMode } = useTheme();
    const { t, lang, setLang, available, tr, isAutoLanguage } = useI18n();
    const { country: browseCountry, setCountry } = useCountry();
    const nav = useNavigate();
    const location = useLocation();
    // Journey-remaining settings anchors: /settings#security (and the
    // legacy ?security=mfa deep link) lands on the exact panel
    // instead of the top of a long page; chips jump between sections.
    useEffect(() => {
        const hash = safeStr(location.hash, 64).replace(/^#/, "");
        const security = new URLSearchParams(safeStr(location.search, 256)).get("security");
        const target = ["appearance", "activity", "account", "security", "sessions", "notifications", "legal"].includes(hash)
            ? hash : (security === "mfa" ? "security" : "");
        if (!target) return undefined;
        const timer = setTimeout(() => {
            try { document.getElementById(`settings-${target}`)?.scrollIntoView({ behavior: "smooth", block: "start" }); } catch (_) {}
        }, 120);
        return () => clearTimeout(timer);
    }, [location.hash, location.search, user]);

    const languageLabel = (code) => ({
        auto: tr("تلقائي حسب الجهاز"),
        ar: tr("العربية"),
        en: "English",
        ur: "اردو",
        hi: "हिन्दी",
        bn: "বাংলا", // i18n-data: Arabic source key, translated via t()/tr() at render
        fr: "Français",
    })[LANGS.includes(code) ? code : ""] || safeStr(code, 20);

    // Legal/support only: account controls live in the panels below,
    // exactly once (no duplicate profile/settings menu items).
    const items = [
        { icon: HelpCircle, label: tr("المساعدة والدعم"), to: user ? "/support" : "/contact", desc: tr("تواصل معنا، الأسئلة الشائعة") },
        { icon: FileText, label: tr("الشروط والأحكام"), to: "/terms" },
        { icon: Shield, label: tr("سياسة الخصوصية"), to: "/privacy" },
        { icon: Shield, label: tr("مركز السلامة"), to: "/safety", desc: tr("تجنّب الاحتيال وقواعد الدفع والمقابلة الآمنة") },
        { icon: Shield, label: tr("سياسة المجانية وعدم الدفع"), to: "/refunds" },
        { icon: Info, label: tr("عن التطبيق"), to: "/about" },
    ];

    if (loading && sessionState === "checking") {
        return <div className="p-10 text-center font-arabic">{t("loading")}</div>;
    }
    // Offline/5xx is not "guest": no account panels, no sign-in
    // invitation pretending the session ended.
    if (sessionState === "unknown" && !user) return <SessionUnknownCard />;

    const browseOptions = [
        ["SA", "السعودية"], ["AE", "الإمارات"], ["KW", "الكويت"], // i18n-data: Arabic source key, translated via t()/tr() at render
        ["QA", "قطر"], ["BH", "البحرين"], ["OM", "عُمان"], ["EG", "مصر"], // i18n-data: Arabic source key, translated via t()/tr() at render
    ];

    return (
        <div className="max-w-3xl mx-auto px-3 sm:px-6 py-4 pb-8">
            {/* No own back link: the global BackBar renders above
                this page (settings is not back-suppressed). */}
            <div className="flex items-center gap-2 mb-5">
                <h1 className="font-arabic font-black text-2xl text-[var(--text)]">{tr("الإعدادات")}</h1>
            </div>

            {sessionState === "unknown" && user && (
                <div data-testid="settings-session-unknown" className="rounded-2xl bg-[var(--warning-bg)] border border-[var(--warning)]/40 p-3 text-xs text-[var(--text)] font-arabic-body mb-3">
                    {tr("تعذر التحقق من جلستك حالياً؛ قد لا تُحفظ التغييرات حتى يعود الاتصال.")}
                </div>
            )}

            {!user && (
                <div data-testid="settings-guest" className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)] mb-3 text-center">
                    <p className="text-sm text-[var(--text-muted)] font-arabic-body mb-3">
                        {tr("سجّل دخولك لإدارة حسابك وأمانه وخصوصيتك.")}
                    </p>
                    <Link to={`/login?returnTo=${encodeURIComponent("/settings")}`}
                        data-testid="settings-guest-login"
                        className="inline-flex min-h-11 items-center bg-[var(--primary)] text-[var(--primary-fg)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm">
                        {tr("تسجيل الدخول")}
                    </Link>
                    <Link to={`/register?returnTo=${encodeURIComponent("/settings")}`}
                        data-testid="settings-guest-register"
                        className="ms-2 inline-flex min-h-11 items-center border border-[var(--border)] text-[var(--text)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm">
                        {tr("حساب جديد")}
                    </Link>
                </div>
            )}

            <nav data-testid="settings-anchors" className="flex gap-2 flex-wrap mb-4" aria-label={tr("أقسام الإعدادات")}>
                {[["appearance", "المظهر واللغة والدولة"], ...(user ? [["activity", "نشاطي"], ["account", "الحساب"], ["security", "الخصوصية والأمان"], ["sessions", "الجلسات"], ["notifications", "الإشعارات"]] : []), ["legal", "المساعدة والسياسات"]].map(([id, label]) => ( // i18n-data: labels rendered via tr(label)
                    <a key={id} href={`#${id}`} data-testid={`settings-anchor-${id}`} className="min-h-11 inline-flex items-center rounded-full px-3.5 py-1.5 text-xs font-arabic font-bold border bg-[var(--surface)] border-[var(--border)] text-[var(--text)]">{tr(label)}</a>
                ))}
            </nav>

            {/* Theme + language + browsing country: available to guests too */}
            <h2 data-testid="settings-section-appearance" className="px-1 pt-2 pb-2 text-base font-arabic font-black text-[var(--text)]">{tr("المظهر واللغة والدولة")}</h2>
            <div id="settings-appearance" className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)] mb-3 scroll-mt-24">
                <div className="flex items-center justify-between py-2">
                    <div className="flex items-center gap-3">
                        <Moon className="w-5 h-5 text-[var(--primary-text)]" />
                        <span className="font-arabic font-bold text-sm text-[var(--text)]">{tr("الوضع الداكن")}</span>
                    </div>
                    <select aria-label={tr("الوضع الداكن")} value={themeMode} onChange={(e) => setThemeMode(e.target.value)} data-testid="settings-theme-select" className="bg-[var(--surface-elevated)] rounded-xl px-3 py-1.5 text-xs border border-[var(--border)] text-[var(--text)] outline-none font-arabic-body min-h-12">
                        <option value="system">{tr("تلقائي حسب إعدادات الجهاز")}</option>
                        <option value="light">{tr("فاتح")}</option>
                        <option value="dark">{tr("داكن")}</option>
                    </select>
                </div>
                <div className="flex items-center justify-between py-2 border-t border-[var(--border)]">
                    <div className="flex items-center gap-3">
                        <Globe className="w-5 h-5 text-[var(--primary-text)]" />
                        <span className="font-arabic font-bold text-sm text-[var(--text)]">{tr("اللغة")}</span>
                    </div>
                    <select aria-label={tr("اللغة")} value={isAutoLanguage ? "auto" : lang} onChange={(e) => setLang(e.target.value)} data-testid="settings-lang-select" className="bg-[var(--surface-elevated)] rounded-xl px-3 py-1.5 text-xs border border-[var(--border)] text-[var(--text)] outline-none font-arabic-body min-h-12">
                        {available.map((l) => <option key={l} value={l}>{languageLabel(l)}</option>)}
                    </select>
                </div>
                {!user && (
                    <div className="flex items-center justify-between py-2 border-t border-[var(--border)]">
                        <div className="flex items-center gap-3">
                            <Globe className="w-5 h-5 text-[var(--primary-text)]" />
                            <span className="font-arabic font-bold text-sm text-[var(--text)]">{tr("دولة التصفح")}</span>
                        </div>
                        <select aria-label={tr("دولة التصفح")} value={browseCountry || "SA"}
                            onChange={(e) => setCountry(e.target.value)}
                            data-testid="settings-browse-country"
                            className="bg-[var(--surface-elevated)] rounded-xl px-3 py-1.5 text-xs border border-[var(--border)] text-[var(--text)] outline-none font-arabic-body min-h-12">
                            {browseOptions.map(([code, name]) => (
                                <option key={code} value={code}>{tr(name)}</option>
                            ))}
                        </select>
                    </div>
                )}
            </div>

            {user && (
                <>
                    <h2 data-testid="settings-section-activity" className="px-1 pt-2 pb-2 text-base font-arabic font-black text-[var(--text)]">{tr("نشاطي")}</h2>
                    <div id="settings-activity" className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] divide-y divide-[var(--border)] mb-3 overflow-hidden scroll-mt-24">
                        <Link to="/my-listings" data-testid="settings-link-my-listings" className="flex min-h-11 items-center gap-3 p-4 hover:bg-[var(--surface-elevated)]"><FileText className="w-5 h-5 text-[var(--primary-text)] shrink-0" aria-hidden="true" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("إعلاناتي")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180" aria-hidden="true" /></Link>
                        <Link to="/favorites" data-testid="settings-link-favorites" className="flex min-h-11 items-center gap-3 p-4 hover:bg-[var(--surface-elevated)]"><Shield className="w-5 h-5 text-[var(--primary-text)] shrink-0" aria-hidden="true" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("المفضلة")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180" aria-hidden="true" /></Link>
                        <Link to="/notifications" data-testid="settings-link-notifications" className="flex min-h-11 items-center gap-3 p-4 hover:bg-[var(--surface-elevated)]"><Bell className="w-5 h-5 text-[var(--primary-text)] shrink-0" aria-hidden="true" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("الإشعارات")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180" aria-hidden="true" /></Link>
                        <Link to="/profile" data-testid="settings-link-profile" className="flex min-h-11 items-center gap-3 p-4 hover:bg-[var(--surface-elevated)]"><Info className="w-5 h-5 text-[var(--primary-text)] shrink-0" aria-hidden="true" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("حسابي")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180" aria-hidden="true" /></Link>
                    </div>
                    <h2 data-testid="settings-section-account" className="px-1 pt-2 pb-2 text-base font-arabic font-black text-[var(--text)]">{tr("الحساب")}</h2>
                    <div id="settings-account" className="scroll-mt-24"><AccountSettingsPanels onDeleted={async () => { await logout(); nav("/"); }} /></div>
                    <h2 data-testid="settings-section-security" className="px-1 pt-2 pb-2 text-base font-arabic font-black text-[var(--text)]">{tr("الخصوصية والأمان")}</h2>
                    <div id="settings-security" className="scroll-mt-24"><MfaSecurityPanel /></div>
                    <div id="settings-sessions" className="scroll-mt-24"><SessionsPanel /></div>
                    <ResendVerificationButton />
                    <h2 data-testid="settings-section-notifications" className="px-1 pt-2 pb-2 text-base font-arabic font-black text-[var(--text)]">{tr("الإشعارات")}</h2>
                    <div id="settings-notifications" className="scroll-mt-24"><NotificationsPanel /></div>
                </>
            )}

            <h2 data-testid="settings-section-legal" className="px-1 pt-2 pb-2 text-base font-arabic font-black text-[var(--text)]">{tr("المساعدة والسياسات")}</h2>
            <div id="settings-legal" className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] divide-y divide-[var(--border)] mb-3 overflow-hidden scroll-mt-24">
                {items.map((it) => (
                    <Link key={it.to} to={it.to} data-testid={`settings-link-${it.to.slice(1)}`} className="flex items-center gap-3 p-4 hover:bg-[var(--surface-elevated)] min-h-12">
                        <it.icon className="w-5 h-5 text-[var(--primary-text)] shrink-0" />
                        <div className="flex-1">
                            <div className="font-arabic font-bold text-sm text-[var(--text)]">{it.label}</div>
                            {it.desc && <div className="text-xs text-[var(--text-muted)] font-arabic-body mt-0.5">{it.desc}</div>}
                        </div>
                        <ChevronLeft className="w-4 h-4 text-[var(--text-muted)] ltr:rotate-180" />
                    </Link>
                ))}
            </div>

            {user && (
                <button type="button" data-testid="settings-logout"
                    onClick={async () => { await logout(); nav("/"); }}
                    className="w-full bg-[var(--danger-bg)] text-[var(--danger)] rounded-2xl p-4 font-arabic font-bold text-sm flex items-center justify-center gap-2 min-h-12">
                    {t("logout")}
                </button>
            )}
        </div>
    );
}

export function StaticPage({ title, path, description, children }) {
    const safeTitle = safeStr(title, 300);
    const location = useLocation();
    const { lang } = useI18n();
    // Country-prefixed form (/{cc}/privacy) canonicalizes to itself
    // with ar-{CC} hreflang alternates + x-default for the unprefixed
    // page — the same pattern as the country homes/deals and the
    // edge middleware. The unprefixed page keeps its plain canonical.
    const pathname = safeStr(location.pathname, 128);
    const countryMatch = /^\/(sa|ae|kw|qa|bh|om|eg)(\/(?:terms|privacy|refunds|safety|about|contact))$/.exec(pathname);
    const seoPath = countryMatch && countryMatch[2] === path ? pathname : path;
    const alternates = countryMatch && countryMatch[2] === path
        ? [...["SA", "AE", "KW", "QA", "BH", "OM", "EG"].map((cc) => ({
            lang: `ar-${cc}`, path: `/${cc.toLowerCase()}${path}`,
        })), { lang: "x-default", path }]
        : undefined;
    return (
        <div className="max-w-3xl mx-auto px-3 sm:px-6 py-4 pb-8" data-testid={path ? `static-page-${path.slice(1)}` : undefined}>
            {path && <PageSEO title={safeTitle} description={safeStr(description, 300)} path={seoPath} lang={lang === "auto" ? "ar" : lang} alternates={alternates} />}
            <h1 className="font-arabic font-black text-2xl sm:text-3xl text-[var(--text)] mb-5">{safeTitle}</h1>
            <div className="bg-[var(--surface)] rounded-3xl p-6 border border-[var(--border)] font-arabic-body text-sm text-[var(--text)] leading-relaxed space-y-4">
                {children}
            </div>
        </div>
    );
}

function LegalSections({ sections }) {
    return cleanSections(sections).map(([heading, body]) => (
        <section key={heading}>
            <h2 className="font-arabic font-bold text-base text-[var(--text)]">{heading}</h2>
            <p className="mt-1">{body}</p>
        </section>
    ));
}

export function TermsPage() {
    const sections = [
        [tr("دور المنصة وعدم الاحتفاظ بالأموال"), tr("شاري منصة وسيطة فقط: تعرض الإعلانات وتتيح التواصل بين البائعين والمشترين، وليست طرفاً في أي عملية بيع أو شراء. لا نستلم ثمن أي سلعة ولا نحتفظ به ولا نحوّله، ولا نقدّم خدمة حجز أموال أو ضمان للصفقات. الدفع والتسليم يتمان مباشرة بين الطرفين وعلى مسؤوليتهما.")],
        [tr("حسابك ومسؤولياتك"), tr("أنت مسؤول عن صحة البيانات التي تقدمها، وعن حماية كلمة المرور وسرية حسابك، وعن كل نشاط يتم عبر حسابك. أبلغنا فوراً عن أي استخدام غير مصرّح به. يجب أن تكون لديك الأهلية القانونية للتعاقد وفق أنظمة بلدك لاستخدام المنصة وإبرام الصفقات.")],
        [tr("دقة الإعلانات والتراخيص"), tr("البائع وحده مسؤول عن صحة وصف إعلانه وصوره وسعره، وعن ملكيته للسلعة وحقه في بيعها. وعلى البائع الحصول على أي تراخيص يتطلبها نشاطه في بلده، مثل رخصة فال للإعلان العقاري في السعودية حيثما تنطبق، وإظهار رقم الترخيص عندما تطلبه الأنظمة أو المنصة.")],
        [tr("المحتوى والسلوك المحظور"), tr("يُمنع نشر ما يخالف الأنظمة، أو السلع المسروقة أو المقلدة، أو ما يحظر بيعه في بلدك، كما يُمنع الاحتيال وانتحال الشخصية والإساءة إلى المستخدمين وإرسال الرسائل المزعجة ونشر بيانات شخصية للغير دون إذن والتحايل على أنظمة المنصة.")],
        [tr("العروض والمزادات"), tr("العرض أو المزايدة عبر المنصة تعبير عن الاهتمام فقط، ولا ينشئ بيعاً ملزماً بذاته. لا يكتمل أي اتفاق إلا إذا اتفق الطرفان صراحة على السلعة والسعر والتسليم، وبعد فحص السلعة. لا تضمن المنصة إتمام أي صفقة أو التزام أي طرف بعرضه.")],
        [tr("الإشراف والتعليق"), tr("قد نراجع المحتوى ونخفي أو نحذف ما يخالف هذه الشروط، وقد نقيّد أو نعلّق أو نغلق الحسابات المخالفة أو الاحتيالية، دون إشعار مسبق عند الضرورة لحماية المستخدمين أو الامتثال للأنظمة. يمكنك الاعتراض على أي إجراء عبر صفحة التواصل معنا.")],
        [tr("السلامة عند المقابلة والدفع"), tr("قابل الطرف الآخر في مكان عام آمن، وافحص السلعة قبل الدفع، ولا تحوّل مالاً مقدماً لشخص لا تعرفه. احذر الروابط المشبوهة وطلبات رموز التحقق: لن تطلب منك المنصة كلمة المرور أو رمز التحقق أبداً.")],
        [tr("كل الميزات مجانية"), tr("النشر والتجديد والتواصل وكل أدوات البائع مجانية دائماً. لا توجد اشتراكات ولا رسوم ظهور ولا إعلانات مدفوعة داخل المنصة.")],
        [tr("ظهور عادل بلا شراء"), tr("ترتيب الإعلانات يعتمد على الصلة ببحثك وحداثة النشر وجودة الإعلان، ولا يمكن شراء أولوية في الترتيب أو تمييز مدفوع.")],
        [tr("الفئات المنظمة والعقار"), tr("بعض الفئات منظمة قانوناً في بعض الدول. الإعلانات العقارية في السعودية لا تُنشر حالياً على المنصة حتى يكتمل امتثال المنصة لمتطلبات الهيئة العامة للعقار (التسجيل والربط وتوثيق المعلنين وترخيص الإعلان)؛ وحفظ مسودة لا يعني قبول نشرها. وأي رقم ترخيص يكتبه المعلن في إعلانه هو رقم مُعلن منه، لا تتحقق منه المنصة لدى الجهة المصدِرة ولا تعرضه بوصفه تحققاً رسمياً، وعلى المعلن التأكد من صحته وسريانه.")],
        [tr("معنى الشارات والثقة"), tr("شارات المنصة إشارات داخلية فقط: تأكيد التحكم في الجوال أو البريد، وعمر الحساب، وعدد الصفقات التي أكّدها الطرفان داخل المنصة، والتقييمات المرتبطة بها. هي ليست تحققاً رسمياً من الهوية ولا من سجل تجاري ولا من ملكية سلعة، ولا ضماناً لأمانة أي مستخدم أو إتمام أي صفقة. تحقق بنفسك من الطرف الآخر والسلعة ومستنداتها قبل أي دفع.")],
        [tr("حدود المسؤولية"), tr("تُقدَّم المنصة كما هي، في حدود ما يسمح به القانون. لا نضمن صحة أي إعلان أو هوية أي مستخدم أو جودة أي سلعة أو إتمام أي صفقة، ولسنا مسؤولين عن خسائر تنشأ من صفقات بين المستخدمين أو من محتوى ينشره الغير أو من انقطاع خارج عن سيطرتنا المعقولة. لا شيء في هذه الشروط يحد من مسؤولية لا يجوز تحديدها بموجب القانون.")],
        [tr("تغيير هذه الشروط"), tr("قد نحدّث هذه الشروط من وقت لآخر وننشر النسخة المحدّثة في هذه الصفحة مع تاريخ التحديث. استمرارك في استخدام المنصة بعد النشر يعني قبولك النسخة المحدّثة. وسنسعى إلى الإشعار داخل المنصة أو بالبريد الإلكتروني عن التغييرات الجوهرية حيثما أمكن.")],
    ];
    return (
        <StaticPage title={tr("الشروط والأحكام")} path="/terms" description={tr("شروط استخدام منصة شاري للإعلانات المبوبة المباشرة بين البائع والمشتري")}>
            <p>{tr("أهلاً بك في شاري. باستخدامك هذا التطبيق فإنك توافق على الشروط التالية:")}</p>
            <p className="text-xs text-[var(--text-muted)]">{tr("آخر تحديث")}: 2026-12-30</p>
            <LegalSections sections={sections} />
            <p><Link to="/refunds" className="font-bold text-[var(--primary-text)]">{tr("سياسة المجانية وعدم الدفع")}</Link></p>
            <p>{tr("للاستفسار عن هذه السياسة راسلنا على:")} <a href={`mailto:${CONTACT_EMAIL}`} className="font-bold text-[var(--primary-text)]">{CONTACT_EMAIL}</a></p>
        </StaticPage>
    );
}
export function PrivacyPage() {
    const sections = [
        [tr("بيانات الحساب والملف الشخصي"), tr("نجمع الاسم والبريد الإلكتروني ورقم الجوال إن قدمته وصورة الملف الشخصي والدولة والمدينة التي تختارها، وبيانات تسجيل الدخول عند استخدام مزوّدي هوية خارجيين، وذلك لإنشاء حسابك وتشغيله والتواصل معك بشأن الخدمة.")],
        [tr("الإعلانات والوسائط والمحادثات"), tr("نصوص إعلاناتك وصورها ومقاطع الفيديو فيها تُرفع وتُخزَّن لدى خدمة Cloudinary وتُعرض علناً لمن يتصفح المنصة. ورسائل المحادثة والوسائط المرسلة فيها تُخزَّن لتشغيل المحادثة، وقد تُراجع عند الإبلاغ عن إساءة أو للامتثال للأنظمة.")],
        [tr("الموقع وعنوان IP"), tr("لتحديد دولتك تلقائياً قد يُرسَل عنوان IP الخاص بك إلى خدمات تحديد الموقع ip-api.com وipapi.co وipinfo.io. ولا نطلب موقعك الدقيق إلا بإذن جهازك أو متصفحك، مثلاً لعرض الإعلانات القريبة أو مشاركة موقعك في محادثة، ويمكنك رفض الإذن أو إيقافه من إعدادات الجهاز.")],
        [tr("الجهاز والإشعارات"), tr("نجمع معلومات أساسية عن الجهاز والمتصفح لتشغيل الخدمة وتأمينها. وإن فعّلت الإشعارات، نخزّن رموز إشعارات Expo للتطبيق ورموز Web Push للمتصفح لإرسال تنبيهات الرسائل والعروض، ويمكنك إيقاف الإشعارات من إعدادات الجهاز أو المتصفح في أي وقت.")],
        [tr("تحليلاتنا الداخلية"), tr("نسجّل أحداث استخدام داخل المنصة، مثل مشاهدات الصفحات والإعلانات وعمليات البحث والجلسات، في سجلات تحليل خاصة بنا لقياس الأداء وتحسين الخدمة ومنع إساءة الاستخدام والاحتيال.")],
        [tr("تحليلات بموافقتك فقط"), tr("تحليلاتنا بموافقتك فقط: تحليلات داخلية، وPostHog وGoogle Analytics إن فُعّلا، دون تسجيل جلسات أبداً. لا يُحمَّل أي تتبع ولا تُنشأ معرّفات زائر أو جلسة قبل موافقتك الصريحة من شريط الموافقة، ورفضك أو سحب موافقتك يوقف التتبع ويحذف المعرّفات من متصفحك. تُحذف سجلات التحليل الداخلية تلقائياً بعد 180 يوماً.")],
        [tr("ميزات الذكاء الاصطناعي"), tr("عند استخدام ميزات الذكاء الاصطناعي، قد يُرسَل نص إعلانك أو صورته أو سؤالك إلى مزوّدي ذكاء اصطناعي خارجيين يضبطهم مشغّل المنصة، مثل Gemini أو مزوّد متوافق مع OpenAI، لإنتاج اقتراح سعر أو وصف أو رد، أو للمساعدة في الإشراف على المحتوى. لا ترسل عبر هذه الميزات بيانات حساسة لا تحتاجها الميزة.")],
        [tr("البريد الإلكتروني"), tr("نرسل رسائل التحقق واستعادة كلمة المرور والتنبيهات عبر خدمة Resend، التي تعالج بريدك الإلكتروني ومحتوى الرسالة لغرض الإرسال فقط.")],
        [tr("ملفات تعريف الارتباط والتخزين المحلي"), tr("نستخدم ملفات تعريف الارتباط والتخزين المحلي في متصفحك لحفظ جلستك ورموز تسجيل الدخول واللغة والمظهر والدولة والتفضيلات ومسودات الإعلانات، ومعرّفات تحليلاتنا الداخلية إن وافقت عليها. حذف هذه البيانات من المتصفح قد يسجّل خروجك ويفقد تفضيلاتك.")],
        [tr("التحقق من الجوال والشارات"), tr("عند تأكيد رقم جوالك قد يُرسَل رقمك إلى خدمة Twilio Verify لإرسال رمز التحقق والتحقق منه، وهذا يثبت التحكم في الرقم فقط لا هويتك الرسمية. لا نطلب صور وثائق هوية ولا نتحقق رسمياً من الهوية أو السجل التجاري حالياً، وشارات الثقة إشارات داخلية (جوال/بريد مؤكد، عمر حساب، صفقات أكّدها الطرفان) لا تعني تحققاً رسمياً ولا ضماناً. لا ترسل صورة هويتك عبر محادثات المنصة لأي شخص.")],
        [tr("المكالمات الصوتية"), tr("المكالمات الصوتية داخل المنصة تعمل بتقنية WebRTC بين الطرفين. لبدء الاتصال قد يتصل جهازك بخادم Google STUN (stun.l.google.com) فيظهر له عنوان IP الخاص بك، وقد تمر الوسائط المشفرة عبر خادم TURN إن كان مضبوطاً في بيئة النشر. لا نسجّل المكالمات الصوتية.")],
        [tr("تسجيل الدخول عبر مزوّدين خارجيين"), tr("إن اخترت تسجيل الدخول عبر Google أو Apple أو X أو Snapchat، يشاركنا المزوّد — بموافقتك لديه — معرّف حسابك واسمه وبريده الإلكتروني بقدر ما يتيحه، ونستخدمها لإنشاء حسابك وتسجيل دخولك. يخضع تعامل المزوّد مع بياناتك لسياسة الخصوصية الخاصة به.")],
        [tr("سكريبتات خارجية ومراقبة الأخطاء"), tr("قد تُفعَّل خدمة Sentry اختيارياً في بيئة النشر لمراقبة أخطاء الخادم، فتتلقى تقارير الأخطاء وبيانات تقنية عن الجهاز والطلب دون إرسال بيانات شخصية افتراضياً. إن لم تُفعَّل الخدمة لا تُرسَل إليها بيانات.")],
        [tr("المشاركة وعدم بيع البيانات"), tr("لا نبيع بياناتك لأي طرف ثالث. نشارك البيانات فقط مع مزوّدي الخدمة المذكورين في هذه السياسة لتشغيل المنصة، أو عند وجود طلب قانوني ملزم، أو لحماية الحقوق والسلامة ومنع الاحتيال. وما تنشره في إعلانك أو ملفك الشخصي يراه الجمهور، فلا تنشر ما لا تريد إظهاره.")],
        [tr("الاحتفاظ بالبيانات وحذف الحساب"), tr("نحتفظ ببياناتك ما دام حسابك نشطاً أو بقدر ما يلزم لتشغيل الخدمة والامتثال للأنظمة ومنع الاحتيال. يمكنك طلب حذف حسابك من الإعدادات؛ بعد مهلة مراجعة 48 ساعة يُمسح حسابك نهائياً بما فيه صورك من التخزين، وقد تبقى نسخ احتياطية أو سجلات أمنية لفترة إضافية قبل حذفها أو جعلها مجهولة.")],
        [tr("ملخص مدد الاحتفاظ"), tr("باختصار: بيانات الحساب والإعلانات والمحادثات تبقى ما دام الحساب نشطاً أو بقدر ما يلزم للخدمة والامتثال ومنع الاحتيال؛ رموز التحقق وحالات تسجيل الدخول الخارجي قصيرة العمر وتنتهي تلقائياً؛ مسودات الإعلانات غير المنشورة تنتهي وتُحذف مع وسائطها اليتيمة؛ سجلات التحليل والأمان والنسخ الاحتياطية قد تبقى فترة إضافية بعد حذف الحساب قبل حذفها أو جعلها مجهولة. لا نطبّق حالياً حذفاً تلقائياً شاملاً بموعد موحّد لكل البيانات.")],
        [tr("جدول الاحتفاظ باختصار"), tr("الحساب والإعلانات والمحادثات: ما دام الحساب نشطاً. بعد طلب حذف الحساب ومهلة مراجعة 48 ساعة يُمسح الحساب ووسائطه من التخزين، وقد تبقى النسخ الاحتياطية وسجلات الأمان فترة إضافية محدودة ثم تُحذف أو تُجهَّل. سجلات التحليلات الداخلية: تُحذف بعد 180 يوماً. رموز التحقق وحالات تسجيل الدخول الخارجي: قصيرة العمر وتنتهي تلقائياً. مسودات الإعلانات غير المنشورة ووسائطها اليتيمة: تنتهي وتُحذف دورياً. لا نبيع بياناتك، ولا نستخدمها لإعلانات موجهة من طرف ثالث.")],
        [tr("حقوقك والتواصل معنا"), tr("يمكنك تعديل بيانات ملفك وإيقاف الإشعارات بنفسك، ويمكنك مراسلتنا لطلب الاطلاع على بياناتك أو تصحيحها أو حذفها أو الاعتراض على معالجة معينة، وسنرد بقدر ما يتيحه القانون المطبق عليك.")],
    ];
    return (
        <StaticPage title={tr("سياسة الخصوصية")} path="/privacy" description={tr("سياسة خصوصية شاري: ما نجمعه وكيف نستخدمه ونحميه")}>
            <p>{tr("نحرص على حماية بياناتك. إليك ما نجمعه وكيف نستخدمه:")}</p>
            <p className="text-xs text-[var(--text-muted)]">{tr("آخر تحديث")}: 2026-12-30</p>
            <LegalSections sections={sections} />
            <p>{tr("للاستفسار عن هذه السياسة راسلنا على:")} <a href={`mailto:${CONTACT_EMAIL}`} className="font-bold text-[var(--primary-text)]">{CONTACT_EMAIL}</a></p>
        </StaticPage>
    );
}
export function RefundsPage() {
    const sections = [
        [tr("كل الميزات مجانية"), tr("النشر والتجديد والتواصل وكل أدوات البائع مجانية دائماً. لا توجد اشتراكات ولا رسوم ظهور ولا إعلانات مدفوعة داخل المنصة.")],
        [tr("ظهور عادل بلا شراء"), tr("ترتيب الإعلانات يعتمد على الصلة ببحثك وحداثة النشر وجودة الإعلان، ولا يمكن شراء أولوية في الترتيب أو تمييز مدفوع.")],
        [tr("صفقات مباشرة بين الطرفين"), tr("المنصة لا تستلم ثمن السلع ولا تحتفظ به ولا تحجزه، لذلك لا تستطيع رد ثمن أي صفقة بين مستخدمين. أي اتفاق على رد ثمن سلعة يكون مباشرة بين البائع والمشتري، ويمكنك إبلاغنا عن أي احتيال مشتبه به لمراجعته من جهة الإشراف.")],
        [tr("احذر طلبات الدفع المقدم"), tr("لن تطلب منك المنصة تحويل مال أو شراء بطاقات أو دفع رسوم لفتح ميزة. أبلغ عن أي حساب يطلب ذلك عبر صفحة الدعم.")],
    ];
    return (
        <StaticPage title={tr("سياسة المجانية وعدم الدفع")} path="/refunds" description={tr("سياسة المجانية وعدم الدفع على شاري: كل الميزات مجانية والظهور عادل")}>
            <p>{tr("توضح هذه السياسة أن كل ميزات شاري مجانية، وأن المنصة لا تستلم أموال الصفقات.")}</p>
            <p className="text-xs text-[var(--text-muted)]">{tr("آخر تحديث")}: 2026-12-30</p>
            <LegalSections sections={sections} />
            <p>{tr("للاستفسار عن هذه السياسة راسلنا على:")} <a href={`mailto:${CONTACT_EMAIL}`} className="font-bold text-[var(--primary-text)]">{CONTACT_EMAIL}</a></p>
        </StaticPage>
    );
}

export function SafetyPage() {
    const sections = [
        [tr("أنماط الاحتيال الشائعة"), tr("احذر: رابط دفع أو توصيل خارج المنصة، طلب مسح رمز QR، طلب رمز التحقق الذي وصلك، طلب عربون أو تحويل قبل رؤية السلعة، الإصرار على الانتقال إلى واتساب من أول رسالة، وسعر أقل بكثير من السوق مع استعجال للدفع.")],
        [tr("لا ترسل مالاً مقدماً أبداً"), tr("المنصة لا تستلم ثمن السلع ولا تحتفظ به ولا تحجزه، ولا توجد خدمة دفع أو توصيل عبر روابط في المحادثة. لا تحوّل عربوناً أو رسوم شحن أو أي مبلغ قبل معاينة السلعة واستلامها، مهما بدا العرض مغرياً.")],
        [tr("لا تشارك رمز التحقق أبداً"), tr("لن تطلب منك المنصة أو أي بائع أو مشترٍ حقيقي رمز التحقق (OTP) أو كلمة المرور أو الرقم السري أو رمز CVV. من يطلب الرمز الذي وصلك يحاول سرقة حسابك أو مالك؛ أوقف المحادثة وبلّغ فوراً.")],
        [tr("الروابط ورموز QR"), tr("لا تفتح روابط دفع أو شحن أو تأكيد حساب تصل في المحادثة، ولا تمسح رمز QR يرسله الطرف الآخر، ولا تُدخل بياناتك البنكية في صفحة وصلتك من محادثة. الدفع الآمن يكون بعد المعاينة والاستلام مباشرة بين الطرفين.")],
        [tr("المقابلة الآمنة"), tr("قابل الطرف الآخر في مكان عام مضاء وفي وقت مناسب، واصطحب شخصاً معك عند الصفقات الكبيرة، وافحص السلعة ومستندات ملكيتها قبل الدفع، ولا تشارك عنوان منزلك أو موقعك الدقيق قبل الاتفاق.")],
        [tr("كيف تبلّغ عن محاولة احتيال"), tr("استخدم زر الإبلاغ في المحادثة أو الإعلان أو ملف المستخدم، واحظر الطرف الآخر، ولا تحذف المحادثة قبل الإبلاغ حتى تصلنا الرسائل كما هي. يمكنك أيضاً مراسلتنا من صفحة التواصل معنا مع ذكر الإعلان وتاريخ المحادثة.")],
        [tr("إذا أرسلت مالاً أو شاركت رمزاً"), tr("تواصل مع بنكك فوراً لطلب إيقاف التحويل أو البطاقة، وغيّر كلمات مرور حساباتك، وبلّغ الجهات المختصة في بلدك، ثم أبلغنا عبر زر الإبلاغ وصفحة التواصل حتى نراجع الحساب الآخر ونقيّده عند ثبوت الاحتيال.")],
        [tr("ملاحظات حسب الدولة"), tr("السعودية: تحقق من ترخيص الإعلان العقاري حيث ينطبق ووثّق نقل ملكية المركبات والعقارات عبر القنوات الرسمية. الإمارات والكويت وقطر والبحرين وعُمان: تحقق من ترخيص النشاط التجاري أو العقاري حيث ينطبق ووثّق نقل الملكية رسمياً. مصر: قابل في مكان عام وافحص مستندات الملكية والتوكيلات بعناية قبل أي دفع. في كل الدول: بلّغ بنكك والجهات المختصة فوراً عند أي احتيال.")],
    ];
    return (
        <StaticPage title={tr("مركز السلامة")} path="/safety" description={tr("مركز سلامة شاري: تجنّب الاحتيال عند البيع والشراء المباشر")}>
            <p>{tr("دليلك لتجنّب الاحتيال عند البيع والشراء: تعرّف على أنماط الاحتيال الشائعة، وقواعد الدفع والمقابلة الآمنة، وكيف تبلّغ عن أي محاولة مشبوهة.")}</p>
            <p className="text-xs text-[var(--text-muted)]">{tr("آخر تحديث")}: 2026-12-10</p>
            <LegalSections sections={sections} />
            <p><Link to="/contact" className="font-bold text-[var(--primary-text)]">{tr("تواصل معنا")}</Link></p>
            <p>{tr("للاستفسار عن هذه السياسة راسلنا على:")} <a href={`mailto:${CONTACT_EMAIL}`} className="font-bold text-[var(--primary-text)]">{CONTACT_EMAIL}</a></p>
        </StaticPage>
    );
}

export function AboutPage() {
    return (
        <StaticPage title={tr("عن شاري")} path="/about" description={tr("عن شاري: منصة إعلانات مبوبة مباشرة بين البائع والمشتري بدون وسيط")}>
            <div className="flex justify-center mb-4">
                <ShaaryMark size={96} />
            </div>
            <p>{tr("شاري منصة إعلانات مبوبة عربية في سبع دول، تصل البائع بالمشتري مباشرة دون وسيط، وكل ميزاتها مجانية.")}</p>
            <p>{tr("نهدف إلى ربط البائعين والمشترين بتجربة سريعة وسلسة، مع ميزات مثل:")}</p>
            <ul className="list-disc ms-5 space-y-1">
                <li>{tr("اقتراح السعر بالذكاء الاصطناعي")}</li>
                <li>{tr("عارض صور احترافي وفيديو")}</li>
                <li>{tr("شات مباشر بكل الوسائط")}</li>
                <li>{tr("خرائط وإعلانات قريبة منك")}</li>
                <li>{tr("6 لغات لخدمة كل المقيمين")}</li>
            </ul>
            <p className="text-center font-bold text-[var(--primary-text)] mt-4">{tr("الإصدار 1.5 — 2026")}</p>
        </StaticPage>
    );
}
export function ContactPage() {
    const { user } = useAuth();
    const [form, setForm] = useState({ name: "", email: "", subject: "", message: "" });
    const [busy, setBusy] = useState(false);
    const [ok, setOk] = useState(false);
    const busyRef = useRef(false);
    const safeForm = { name: safeStr(getF(form, "name"), 100) || safeStr(getF(user, "name"), 100), email: safeStr(getF(form, "email"), 254) || safeEmail(getF(user, "email")), subject: safeStr(getF(form, "subject"), 200), message: safeStr(getF(form, "message"), 4000) };
    const safeBusy = busy === true; const safeOk = ok === true;
    const submit = async (e) => {
        try { e.preventDefault(); } catch (_) {}
        if (busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        try {
            await api.post("/contact", { name: safeForm.name.trim(), email: safeForm.email.trim(), subject: safeForm.subject.trim(), message: safeForm.message.trim() });
            setOk(true); setForm({ name: "", email: "", subject: "", message: "" });
        } catch (_) { toast.error(tr("تعذر إرسال الطلب")); } finally { busyRef.current = false; setBusy(false); }
    };
    return (
        <StaticPage title={tr("تواصل معنا")} path="/contact" description={tr("تواصل مع فريق شاري للدعم والاستفسارات")}>
            <p className="font-bold">{tr("المساعدة والدعم")}</p>
            <p className="flex items-center gap-1.5"><Mail className="w-4 h-4" /> {CONTACT_EMAIL}</p>
            <p className="flex items-center gap-1.5"><Mail className="w-4 h-4" /> {SUPPORT_EMAIL}</p>
            <p>{tr("الموقع: shaary.net").replace("shaary.net", APEX_HOST)}</p>
            <p>{tr("آلية التواصل: عند إرسال هذا النموذج تصلنا رسالتك على لوحة الإدارة وسيتم الرد على بريدك الإلكتروني خلال 24-48 ساعة. تأكد من إدخال بريد إلكتروني صحيح.")}</p>
            {user && <p className="rounded-xl bg-[var(--primary-tint-bg)] border border-[var(--border)] p-3"><Link to="/support" data-testid="contact-support-tickets" className="font-bold text-[var(--primary-text)]">{tr("أنت مسجّل الدخول: أنشئ تذكرة دعم وتابع الردود عليها من حسابك")}</Link></p>}
            {safeOk ? (
                <div className="bg-[var(--success)]/10 text-[var(--success)] rounded-xl p-3 font-bold">{tr("تم استلام رسالتك. سنرد عليك قريباً.")}</div>
            ) : (
                <form onSubmit={submit} className="space-y-3">
                    <input aria-label={tr("الاسم")} data-testid="contact-name" required autoComplete="name" value={safeForm.name} onChange={(e) => setForm({ ...safeForm, name: safeStr(e.target.value, 100) })} maxLength={100} placeholder={tr("الاسم")} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)]" />
                    <input aria-label={tr("البريد الإلكتروني")} data-testid="contact-email" required type="email" autoComplete="email" value={safeForm.email} onChange={(e) => setForm({ ...safeForm, email: safeStr(e.target.value, 254) })} maxLength={254} placeholder={tr("البريد الإلكتروني")} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)]" />
                    <input aria-label={tr("الموضوع")} data-testid="contact-subject" required value={safeForm.subject} onChange={(e) => setForm({ ...safeForm, subject: safeStr(e.target.value, 200) })} maxLength={200} placeholder={tr("الموضوع")} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)]" />
                    <textarea aria-label={tr("اكتب رسالتك...")} data-testid="contact-message" required rows={5} value={safeForm.message} onChange={(e) => setForm({ ...safeForm, message: safeStr(e.target.value, 4000) })} maxLength={4000} placeholder={tr("اكتب رسالتك...")} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)]"></textarea>
                    <button type="submit" data-testid="contact-send" disabled={safeBusy} className="bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 rounded-full font-bold text-sm font-arabic disabled:opacity-50">
                        {safeBusy ? tr("جاري الإرسال...") : tr("إرسال")}
                    </button>
                </form>
            )}
        </StaticPage>
    );
}
