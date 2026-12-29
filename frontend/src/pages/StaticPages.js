import { Link, useNavigate } from "react-router-dom";
import { ArrowLeft, ChevronLeft, Bell, Globe, Shield, FileText, Info, Mail, HelpCircle, Lock, Trash2, Moon, Coins } from "lucide-react";
import { useAuth as rawUseAuth } from "@/contexts/AuthContext";
import { useTheme as rawUseTheme } from "@/contexts/ThemeContext";
import { useI18n as rawUseI18n, tr as rawTr } from "@/contexts/I18nContext";
import { useEffect, useRef, useState } from "react";
import rawApi from "@/lib/api";
import { APEX_HOST as rawApexHost, CONTACT_EMAIL as rawContactEmail, SUPPORT_EMAIL as rawSupportEmail } from "@/lib/siteConfig";
import NotificationsPanel from "@/components/NotificationsPanel";
import { SessionsPanel, ResendVerificationButton } from "@/components/account/AccountPanels";
import { toast as rawToast } from "sonner";
import { confirmDialog as rawConfirmDialog, promptDialog as rawPromptDialog } from "@/lib/appDialog";
import { PageSEO } from "@/components/SEO";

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
function useAuth() { let r = {}; try { r = rawUseAuth(); } catch (_) { r = {}; } if (!isObj(r)) r = {}; const u = getF(r, "user"); return { user: isObj(u) ? safePrimitives(u) : null, logout: () => { try { if (typeof r.logout === "function") return r.logout(); } catch (_) {} return undefined; } }; }
function useTheme() { let r = {}; try { r = rawUseTheme(); } catch (_) { r = {}; } if (!isObj(r)) r = {}; return { themeMode: ["system", "light", "dark"].includes(getF(r, "themeMode")) ? r.themeMode : "system", isDark: getF(r, "isDark") === true, setThemeMode: (m) => { try { if (["system", "light", "dark"].includes(m) && typeof r.setThemeMode === "function") r.setThemeMode(m); } catch (_) {} } }; }
function cleanMfaStatus(data) { if (!isObj(data)) return null; const rem = getF(data, "recovery_codes_remaining"); return { enabled: getF(data, "enabled") === true, recovery_codes_remaining: rem == null ? null : safeInt(rem, 1000) }; }
function cleanRecoveryCodes(raw) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) { arr = []; } for (const c of arr.slice(0, 20)) { const code = safeStr(c, 64).trim(); if (/^[A-Za-z0-9-]{4,64}$/.test(code) && !seen.has(code)) { seen.add(code); out.push(code); } } return out; }
function cleanMfaSetup(data) { if (!isObj(data)) return null; const secret = safeStr(getF(data, "secret"), 128).trim(); const codes = cleanRecoveryCodes(getF(data, "recovery_codes")); return { secret: /^[A-Za-z2-7= -]{8,128}$/.test(secret) ? secret : "", recovery_codes: codes.length ? codes : undefined, done: getF(data, "done") === true }; }
function mfaError(e, fallback) { return errorDetail(e) || fallback; }
function cleanSections(raw) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) { arr = []; } for (const sec of arr.slice(0, 50)) { try { if (!Array.isArray(sec)) continue; const heading = safeStr(sec[0], 300); const body = safeStr(sec[1], 4000); if (heading && body && !seen.has(heading)) { seen.add(heading); out.push([heading, body]); } } catch (_) {} } return out; }

function MfaSecurityPanel() {
    const { tr } = useI18n();
    const [status, setStatus] = useState(null);
    const [setup, setSetup] = useState(null);
    const [code, setCode] = useState("");
    const [notice, setNotice] = useState("");
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const safeStatus = cleanMfaStatus(status);
    const safeSetup = cleanMfaSetup(setup);
    const safeCode = safeStr(code, 64);
    const safeNotice = safeError(notice);
    const safeBusy = busy === true;
    const refresh = async () => { try { const { data } = await api.get("/auth/mfa/status"); setStatus(cleanMfaStatus(data)); } catch { setStatus(null); } };
    useEffect(() => { let cancelled = false; api.get("/auth/mfa/status").then(({ data }) => { if (!cancelled) setStatus(cleanMfaStatus(data)); }).catch(() => { if (!cancelled) setStatus(null); }); return () => { cancelled = true; }; }, []);
    const guard = async (fn) => { if (busyRef.current) return; busyRef.current = true; setBusy(true); setNotice(""); try { await fn(); } finally { busyRef.current = false; setBusy(false); } };
    const enroll = () => guard(async () => { try { const { data } = await api.post("/auth/mfa/enroll"); const clean = cleanMfaSetup(data); if (clean && clean.secret) setSetup(clean); else setNotice(tr("تعذر بدء التحقق الثنائي")); } catch (e) { setNotice(mfaError(e, tr("تعذر بدء التحقق الثنائي"))); } });
    const verify = () => guard(async () => { try { const { data } = await api.post("/auth/mfa/enroll/verify", { code: safeCode.trim() }); setSetup(cleanMfaSetup({ recovery_codes: getF(data, "recovery_codes"), done: true })); setCode(""); await refresh(); } catch (e) { setNotice(mfaError(e, tr("رمز التحقق غير صحيح"))); } });
    const regenerate = () => guard(async () => { try { const { data } = await api.post("/auth/mfa/recovery-codes", { code: safeCode.trim() }); setSetup(cleanMfaSetup({ recovery_codes: getF(data, "recovery_codes"), done: true })); setCode(""); await refresh(); setNotice(tr("تم إنشاء رموز استرداد جديدة")); } catch (e) { setNotice(mfaError(e, tr("أدخل رمز التحقق الحالي"))); } });
    const disable = () => guard(async () => { try { await api.post("/auth/mfa/disable", { code: safeCode.trim() }); setCode(""); setSetup(null); await refresh(); setNotice(tr("تم تعطيل التحقق الثنائي. سجّل الدخول مرة أخرى.")); } catch (e) { setNotice(mfaError(e, tr("رمز التحقق غير صحيح"))); } });
    return <section className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4 mb-3" data-testid="mfa-security-panel"><div className="flex items-center gap-3 mb-2"><Shield className="w-5 h-5 text-[var(--primary)]" /><div><h2 className="font-arabic font-bold text-sm text-[var(--text)]">{tr("التحقق بخطوتين")}</h2><p className="text-xs text-[var(--text-muted)] font-arabic-body">{safeStatus?.enabled ? tr("مفعّل لحماية تسجيل الدخول") : tr("أضف تطبيق مصادقة لحماية حسابك")}</p></div></div>{safeNotice && <p className="text-xs text-[var(--danger)] mb-2">{safeNotice}</p>}{safeSetup?.recovery_codes ? <div className="rounded-xl bg-[var(--warning)]/10 p-3 text-xs text-[var(--text)]"><b>{tr("احفظ رموز الاسترداد الآن؛ لن تظهر مرة أخرى.")}</b><p className="mt-2 break-all font-mono">{safeSetup.recovery_codes.join(" · ")}</p></div> : safeSetup ? <div className="space-y-2"><p className="text-xs text-[var(--text-muted)]">{tr("أضف هذا المفتاح في تطبيق المصادقة ثم أدخل الرمز:")}</p><code className="block break-all rounded-lg bg-[var(--surface-elevated)] p-2 text-xs">{safeSetup.secret}</code><input aria-label={tr("رمز من 6 أرقام")} value={safeCode} onChange={(e) => setCode(safeStr(e.target.value, 64))} name="one-time-code" autoComplete="one-time-code" inputMode="numeric" maxLength={64} placeholder={tr("رمز من 6 أرقام")} className="w-full rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] px-3 py-2 text-sm" /><button disabled={safeBusy} onClick={verify} className="bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 rounded-xl text-xs font-bold">{tr("تأكيد وتفعيل")}</button></div> : safeStatus?.enabled ? <><div className="flex gap-2"><input aria-label={tr("رمز للتحكم بالحماية")} value={safeCode} onChange={(e) => setCode(safeStr(e.target.value, 64))} name="one-time-code" autoComplete="one-time-code" inputMode="numeric" maxLength={64} placeholder={tr("رمز للتحكم بالحماية")} className="flex-1 rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] px-3 py-2 text-sm" /><button disabled={safeBusy} onClick={regenerate} className="border border-[var(--border)] px-3 rounded-xl text-xs font-bold text-[var(--text)]" data-testid="mfa-regenerate-recovery">{tr("إنشاء رموز جديدة")}</button><button disabled={safeBusy} onClick={disable} className="text-red-600 border border-red-500/40 px-3 rounded-xl text-xs font-bold">{tr("تعطيل")}</button></div><p className="text-[11px] text-[var(--text-muted)] font-arabic-body mt-2" data-testid="mfa-recovery-remaining">{tr("رموز الاسترداد المتبقية")}: {safeStatus.recovery_codes_remaining ?? "—"}</p></> : <button disabled={safeBusy} onClick={enroll} className="bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 rounded-xl text-xs font-bold">{tr("تفعيل التحقق بخطوتين")}</button>}</section>;
}

export function SettingsPage() {
    const { user, logout } = useAuth();
    const { themeMode, setThemeMode, isDark } = useTheme();
    const { t, lang, setLang, available, tr, isAutoLanguage } = useI18n();
    const nav = useNavigate();

    const languageLabel = (code) => ({
        auto: tr("تلقائي حسب الجهاز"),
        ar: tr("العربية"),
        en: "English",
        ur: "اردو",
        hi: "हिन्दी",
        bn: "বাংলা",
        fr: "Français",
    })[LANGS.includes(code) ? code : ""] || safeStr(code, 20);

    const items = [
        { icon: Lock, label: tr("الأمان والخصوصية"), to: "/settings?security=mfa", desc: tr("كلمة المرور، حذف الحساب، البيانات") },
        { icon: HelpCircle, label: tr("المساعدة والدعم"), to: "/contact", desc: tr("تواصل معنا، الأسئلة الشائعة") },
        { icon: FileText, label: tr("الشروط والأحكام"), to: "/terms" },
        { icon: Shield, label: tr("سياسة الخصوصية"), to: "/privacy" },
        { icon: Shield, label: tr("مركز السلامة"), to: "/safety", desc: tr("تجنّب الاحتيال وقواعد الدفع والمقابلة الآمنة") },
        { icon: Coins, label: tr("سياسة الاسترداد ونقاط Coins"), to: "/refunds" },
        { icon: Info, label: tr("عن التطبيق"), to: "/about" },
    ];

    const deleteRef = useRef(false);
    const deleteAccount = async () => {
        if (deleteRef.current || !user) return;
        if (!await confirmDialog(tr("سيتم تعطيل حسابك. هل أنت متأكد؟"))) return;
        if (deleteRef.current) return;
        deleteRef.current = true;
        try {
            // Backend contract requires explicit { confirm: true }
            // (400 confirmation_required otherwise -- the confirm
            // dialog above is that confirmation). The account is
            // soft-deleted and every session revoked server-side
            // immediately; final erasure follows within the 48h
            // admin-review window. Clear the local session too.
            await api.post("/auth/request-account-deletion", { confirm: true });
            toast.success(tr("تم استلام طلب حذف الحساب. سيتم مراجعته من قبل الإدارة خلال 48 ساعة."));
            await logout();
        } catch (_) { toast.error(tr("تعذر إرسال الطلب")); } finally { deleteRef.current = false; }
    };

    return (
        <div className="max-w-3xl mx-auto px-3 sm:px-6 py-4 pb-24">
            <div className="flex items-center gap-2 mb-5">
                <Link to="/profile" className="text-[var(--text-muted)]"><ArrowLeft className="w-5 h-5" /></Link>
                <h1 className="font-arabic font-black text-2xl text-[var(--text)]">{tr("الإعدادات")}</h1>
            </div>

            {/* Theme + Lang quick toggles */}
            <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)] mb-3">
                <div className="flex items-center justify-between py-2">
                    <div className="flex items-center gap-3">
                        <Moon className="w-5 h-5 text-[var(--primary)]" />
                        <span className="font-arabic font-bold text-sm text-[var(--text)]">{tr("الوضع الداكن")}</span>
                    </div>
                    <select aria-label={tr("الوضع الداكن")} value={themeMode} onChange={(e) => setThemeMode(e.target.value)} data-testid="settings-theme-select" className="bg-[var(--surface-elevated)] rounded-xl px-3 py-1.5 text-xs border border-[var(--border)] text-[var(--text)] outline-none font-arabic-body">
                        <option value="system">{tr("تلقائي حسب إعدادات الجهاز")}</option>
                        <option value="light">{tr("فاتح")}</option>
                        <option value="dark">{tr("داكن")}</option>
                    </select>
                </div>
                <div className="flex items-center justify-between py-2 border-t border-[var(--border)]">
                    <div className="flex items-center gap-3">
                        <Globe className="w-5 h-5 text-[var(--primary)]" />
                        <span className="font-arabic font-bold text-sm text-[var(--text)]">{tr("اللغة")}</span>
                    </div>
                    <select aria-label={tr("اللغة")} value={isAutoLanguage ? "auto" : lang} onChange={(e) => setLang(e.target.value)} data-testid="settings-lang-select" className="bg-[var(--surface-elevated)] rounded-xl px-3 py-1.5 text-xs border border-[var(--border)] text-[var(--text)] outline-none font-arabic-body">
                        {available.map((l) => <option key={l} value={l}>{languageLabel(l)}</option>)}
                    </select>
                </div>
            </div>

            {user && <MfaSecurityPanel />}
            {user && <SessionsPanel />}
            {user && <ResendVerificationButton />}

            <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] divide-y divide-[var(--border)] mb-3 overflow-hidden">
                {items.map((it) => (
                    <Link key={it.label} to={it.to} data-testid={`settings-${it.label}`} className="flex items-center gap-3 p-4 hover:bg-[var(--surface-elevated)]">
                        <it.icon className="w-5 h-5 text-[var(--primary)] shrink-0" />
                        <div className="flex-1">
                            <div className="font-arabic font-bold text-sm text-[var(--text)]">{it.label}</div>
                            {it.desc && <div className="text-xs text-[var(--text-muted)] font-arabic-body mt-0.5">{it.desc}</div>}
                        </div>
                        <ChevronLeft className="w-4 h-4 text-[var(--text-muted)] rotate-180" />
                    </Link>
                ))}
            </div>

            {user && <NotificationsPanel />}

            {user && <button data-testid="delete-account-btn" onClick={deleteAccount} className="w-full bg-red-50 dark:bg-red-900/20 text-red-600 rounded-2xl p-4 font-arabic font-bold text-sm flex items-center justify-center gap-2">
                <Trash2 className="w-4 h-4" /> {tr("طلب حذف الحساب")}
            </button>}
        </div>
    );
}

export function StaticPage({ title, path, description, children }) {
    const safeTitle = safeStr(title, 300);
    return (
        <div className="max-w-3xl mx-auto px-3 sm:px-6 py-4 pb-24">
            {path && <PageSEO title={safeTitle} description={safeStr(description, 300)} path={path} />}
            <Link to="/" className="text-sm text-[var(--text-muted)] hover:text-[var(--primary)] font-arabic-body inline-flex items-center gap-1 mb-3"><ArrowLeft className="w-4 h-4" />{tr(" العودة")}</Link>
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
        [tr("المحتوى والسلوك المحظور"), tr("يُمنع نشر ما يخالف الأنظمة، أو السلع المسروقة أو المقلدة، أو ما يحظر بيعه في بلدك، كما يُمنع الاحتيال وانتحال الشخصية والإساءة إلى المستخدمين وإرسال الرسائل المزعجة ونشر بيانات شخصية للغير دون إذن والتحايل على أنظمة المنصة أو إساءة استخدام نقاط Coins.")],
        [tr("العروض والمزادات"), tr("العرض أو المزايدة عبر المنصة تعبير عن الاهتمام فقط، ولا ينشئ بيعاً ملزماً بذاته. لا يكتمل أي اتفاق إلا إذا اتفق الطرفان صراحة على السلعة والسعر والتسليم، وبعد فحص السلعة. لا تضمن المنصة إتمام أي صفقة أو التزام أي طرف بعرضه.")],
        [tr("الإشراف والتعليق"), tr("قد نراجع المحتوى ونخفي أو نحذف ما يخالف هذه الشروط، وقد نقيّد أو نعلّق أو نغلق الحسابات المخالفة أو الاحتيالية، دون إشعار مسبق عند الضرورة لحماية المستخدمين أو الامتثال للأنظمة. يمكنك الاعتراض على أي إجراء عبر صفحة التواصل معنا.")],
        [tr("السلامة عند المقابلة والدفع"), tr("قابل الطرف الآخر في مكان عام آمن، وافحص السلعة قبل الدفع، ولا تحوّل مالاً مقدماً لشخص لا تعرفه. احذر الروابط المشبوهة وطلبات رموز التحقق: لن تطلب منك المنصة كلمة المرور أو رمز التحقق أبداً.")],
        [tr("المحفظة ونقاط Coins"), tr("المحفظة داخل المنصة للنقاط فقط: نقاط Coins ليست مالاً ولا رصيداً نقدياً، ولا يمكن شراؤها أو سحبها أو تحويلها إلى نقد؛ تُكسب فقط من النشاط داخل المنصة وتُنفق على تمييز الإعلانات، وتنتهي صلاحيتها بعد 180 يوماً من كسبها وفق سياسة الاسترداد ونقاط Coins. النشر والتجديد مجانيان دائماً.")],
        [tr("حدود المسؤولية"), tr("تُقدَّم المنصة كما هي، في حدود ما يسمح به القانون. لا نضمن صحة أي إعلان أو هوية أي مستخدم أو جودة أي سلعة أو إتمام أي صفقة، ولسنا مسؤولين عن خسائر تنشأ من صفقات بين المستخدمين أو من محتوى ينشره الغير أو من انقطاع خارج عن سيطرتنا المعقولة. لا شيء في هذه الشروط يحد من مسؤولية لا يجوز تحديدها بموجب القانون.")],
        [tr("تغيير هذه الشروط"), tr("قد نحدّث هذه الشروط من وقت لآخر وننشر النسخة المحدّثة في هذه الصفحة مع تاريخ التحديث. استمرارك في استخدام المنصة بعد النشر يعني قبولك النسخة المحدّثة. وسنسعى إلى الإشعار داخل المنصة أو بالبريد الإلكتروني عن التغييرات الجوهرية حيثما أمكن.")],
    ];
    return (
        <StaticPage title={tr("الشروط والأحكام")} path="/terms" description={tr("شروط استخدام منصة شاري للإعلانات المبوبة المباشرة بين البائع والمشتري")}>
            <p>{tr("أهلاً بك في شاري. باستخدامك هذا التطبيق فإنك توافق على الشروط التالية:")}</p>
            <p className="text-xs text-[var(--text-muted)]">{tr("آخر تحديث")}: 2026-12-10</p>
            <LegalSections sections={sections} />
            <p><Link to="/refunds" className="font-bold text-[var(--primary)]">{tr("سياسة الاسترداد ونقاط Coins")}</Link></p>
            <p>{tr("للاستفسار عن هذه السياسة راسلنا على:")} <a href={`mailto:${CONTACT_EMAIL}`} className="font-bold text-[var(--primary)]">{CONTACT_EMAIL}</a></p>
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
        [tr("PostHog وGoogle Analytics"), tr("نستخدم خدمة PostHog لتحليل استخدام الواجهة، وقد يشمل ذلك تسجيل جلسات لتفاعلات الواجهة لفهم الأعطال وتحسين التجربة. كما قد يعمل Google Analytics 4 فقط عندما يكون معرّفه مضبوطاً في بيئة النشر، مع تفعيل إخفاء عنوان IP. قد تُعالَج بيانات التحليل هذه لدى هذين المزوّدين خارج بلدك.")],
        [tr("ميزات الذكاء الاصطناعي"), tr("عند استخدام ميزات الذكاء الاصطناعي، قد يُرسَل نص إعلانك أو صورته أو سؤالك إلى مزوّدي ذكاء اصطناعي خارجيين يضبطهم مشغّل المنصة، مثل Gemini أو مزوّد متوافق مع OpenAI، لإنتاج اقتراح سعر أو وصف أو رد، أو للمساعدة في الإشراف على المحتوى. لا ترسل عبر هذه الميزات بيانات حساسة لا تحتاجها الميزة.")],
        [tr("البريد الإلكتروني"), tr("نرسل رسائل التحقق واستعادة كلمة المرور والتنبيهات عبر خدمة Resend، التي تعالج بريدك الإلكتروني ومحتوى الرسالة لغرض الإرسال فقط.")],
        [tr("ملفات تعريف الارتباط والتخزين المحلي"), tr("نستخدم ملفات تعريف الارتباط والتخزين المحلي في متصفحك لحفظ جلستك ورموز تسجيل الدخول واللغة والمظهر والدولة والتفضيلات ومسودات الإعلانات، إضافة إلى معرّفات التحليل لدى PostHog وGoogle Analytics عند عملهما. حذف هذه البيانات من المتصفح قد يسجّل خروجك ويفقد تفضيلاتك.")],
        [tr("التحقق من الجوال والهوية"), tr("عند توثيق رقم جوالك قد يُرسَل رقمك إلى خدمة Twilio Verify لإرسال رمز التحقق والتحقق منه. وتوثيق الهوية يتم خارج المنصة أو بمراجعة الإدارة؛ نسجّل نتيجة التوثيق وتاريخ انتهائه وطريقته، ولا نطلب إرسال صور وثائق الهوية عبر محادثات المنصة. وإن قدّمت وثيقة للإدارة لغرض التوثيق، تُستخدم لمراجعة التوثيق فقط وتُحفظ بقدر ما يلزم لذلك والامتثال للأنظمة.")],
        [tr("المكالمات الصوتية"), tr("المكالمات الصوتية داخل المنصة تعمل بتقنية WebRTC بين الطرفين. لبدء الاتصال قد يتصل جهازك بخادم Google STUN (stun.l.google.com) فيظهر له عنوان IP الخاص بك، وقد تمر الوسائط المشفرة عبر خادم TURN إن كان مضبوطاً في بيئة النشر. لا نسجّل المكالمات الصوتية.")],
        [tr("تسجيل الدخول عبر مزوّدين خارجيين"), tr("إن اخترت تسجيل الدخول عبر Google أو Apple أو X أو Snapchat، يشاركنا المزوّد — بموافقتك لديه — معرّف حسابك واسمه وبريده الإلكتروني بقدر ما يتيحه، ونستخدمها لإنشاء حسابك وتسجيل دخولك. يخضع تعامل المزوّد مع بياناتك لسياسة الخصوصية الخاصة به.")],
        [tr("سكريبتات خارجية ومراقبة الأخطاء"), tr("قد تُفعَّل خدمة Sentry اختيارياً في بيئة النشر لمراقبة أخطاء الخادم، فتتلقى تقارير الأخطاء وبيانات تقنية عن الجهاز والطلب دون إرسال بيانات شخصية افتراضياً. إن لم تُفعَّل الخدمة لا تُرسَل إليها بيانات.")],
        [tr("المشاركة وعدم بيع البيانات"), tr("لا نبيع بياناتك لأي طرف ثالث. نشارك البيانات فقط مع مزوّدي الخدمة المذكورين في هذه السياسة لتشغيل المنصة، أو عند وجود طلب قانوني ملزم، أو لحماية الحقوق والسلامة ومنع الاحتيال. وما تنشره في إعلانك أو ملفك الشخصي يراه الجمهور، فلا تنشر ما لا تريد إظهاره.")],
        [tr("الاحتفاظ بالبيانات وحذف الحساب"), tr("نحتفظ ببياناتك ما دام حسابك نشطاً أو بقدر ما يلزم لتشغيل الخدمة والامتثال للأنظمة ومنع الاحتيال. يمكنك طلب حذف حسابك من الإعدادات؛ يُراجَع الطلب من الإدارة ولا يُنفَّذ فوراً، وقد تبقى نسخ احتياطية أو سجلات أمنية لفترة إضافية قبل حذفها أو جعلها مجهولة.")],
        [tr("ملخص مدد الاحتفاظ"), tr("باختصار: بيانات الحساب والإعلانات والمحادثات تبقى ما دام الحساب نشطاً أو بقدر ما يلزم للخدمة والامتثال ومنع الاحتيال؛ رموز التحقق وحالات تسجيل الدخول الخارجي قصيرة العمر وتنتهي تلقائياً؛ مسودات الإعلانات غير المنشورة تنتهي وتُحذف مع وسائطها اليتيمة؛ سجلات التحليل والأمان والنسخ الاحتياطية قد تبقى فترة إضافية بعد حذف الحساب قبل حذفها أو جعلها مجهولة. لا نطبّق حالياً حذفاً تلقائياً شاملاً بموعد موحّد لكل البيانات.")],
        [tr("حقوقك والتواصل معنا"), tr("يمكنك تعديل بيانات ملفك وإيقاف الإشعارات بنفسك، ويمكنك مراسلتنا لطلب الاطلاع على بياناتك أو تصحيحها أو حذفها أو الاعتراض على معالجة معينة، وسنرد بقدر ما يتيحه القانون المطبق عليك.")],
    ];
    return (
        <StaticPage title={tr("سياسة الخصوصية")} path="/privacy" description={tr("سياسة خصوصية شاري: ما نجمعه وكيف نستخدمه ونحميه")}>
            <p>{tr("نحرص على حماية بياناتك. إليك ما نجمعه وكيف نستخدمه:")}</p>
            <p className="text-xs text-[var(--text-muted)]">{tr("آخر تحديث")}: 2026-12-10</p>
            <LegalSections sections={sections} />
            <p>{tr("للاستفسار عن هذه السياسة راسلنا على:")} <a href={`mailto:${CONTACT_EMAIL}`} className="font-bold text-[var(--primary)]">{CONTACT_EMAIL}</a></p>
        </StaticPage>
    );
}
export function RefundsPage() {
    const sections = [
        [tr("طبيعة نقاط Coins"), tr("نقاط Coins نقاط ترويجية داخل المنصة فقط: ليست عملة ولا مالاً ولا رصيداً نقدياً، ولا قيمة نقدية لها، ولا يمكن شراؤها من المنصة أو سحبها أو تحويلها إلى نقد أو إلى حساب بنكي، ولا بيعها أو نقلها مقابل مال، ولا تستحق عليها أي فوائد. لا توجد أي وسيلة دفع أو شحن لشراء النقاط.")],
        [tr("كسب النقاط وإنفاقها"), tr("تُكسب النقاط فقط من نشاطك: نشر إعلانات معتمدة، ودعوات مؤهلة، ومكافأة ترحيب عند توثيق الحساب، وفتح روابط مشاركة إعلاناتك، وفق القواعد والمبالغ المعروضة في محفظتك وقت الكسب، وقد تتغير هذه المبالغ والقواعد. بعض المكافآت تبقى قيد الانتظار فترة قبل إضافتها، ويوجد حد أقصى للكسب الشهري، وقد تُسترجع مكافأة نشر إذا حُذف الإعلان أو رُفض خلال فترة الاسترجاع المعلنة. وتُنفق النقاط على تمييز الإعلانات لمدة ساعة أو ساعتين أو 24 ساعة، ويُخصم الإنفاق من رصيد Coins فقط بعد تأكيدك السعر النهائي المعروض؛ وقد يرتفع سعر التمييز مؤقتاً عند ازدحام التمييز في قسمك ومدينتك، ويُعرض عليك السعر المرتفع قبل أي خصم ولا يُخصم دون تأكيدك. النشر والتجديد مجانيان دائماً ولا يتطلبان نقاطاً.")],
        [tr("فترة الانتظار والاسترجاع وتأهل الدعوة"), tr("تبقى مكافأة النشر قيد الانتظار 48 ساعة قبل إضافتها إلى رصيدك، ولا تُكسب مكافأة عن إعلان مكرر المحتوى، وتُسترجع مكافأة النشر كاملة إذا حُذف الإعلان أو رُفض خلال 7 أيام من اعتماده. وتتأهل الدعوة عندما يوثّق المدعو حسابه وينشر إعلاناً معتمداً ويمر 7 أيام على إنشاء حسابه.")],
        [tr("تنفيذ الترويج"), tr("يبدأ تمييز الإعلان بعد نجاح خصم النقاط، ويظهر الإعلان مميزاً للمدة التي اخترتها. ترتيب الظهور وعدد المشاهدات والرسائل يتأثر بعوامل أخرى، ولا نضمن بيع السلعة أو عدداً محدداً من المشاهدات أو الرسائل. يوجد حد لعدد الإعلانات المميزة في وقت واحد يرتفع مع مستواك، وحد لنسبة الإعلانات المميزة في كل قسم ومدينة.")],
        [tr("متى نعيد النقاط"), tr("إذا خُصمت نقاطك بسبب خطأ تقني أو خصم مكرر، أو لم يُنفَّذ الترويج بسبب المنصة، راسلنا وسنراجع الحالة؛ وبعد تحقق الإدارة نعيد النقاط المخصومة إلى رصيد Coins الخاص بك. الإعادة تكون نقاطاً لا نقداً. ولا تُعاد النقاط لمجرد عدم بيع السلعة أو تغيير الرأي بعد بدء ترويج نُفِّذ فعلاً.")],
        [tr("صفقات البائع والمشتري"), tr("المنصة لا تستلم ثمن السلع ولا تحتفظ به، لذلك لا تستطيع رد ثمن أي صفقة بين مستخدمين. أي استرداد لثمن سلعة يتفق عليه البائع والمشتري مباشرة بينهما، ويمكنك إبلاغنا عن أي احتيال مشتبه به لمراجعته من جهة الإشراف.")],
        [tr("انتهاء صلاحية النقاط"), tr("تنتهي صلاحية نقاط Coins بعد 180 يوماً من تاريخ كسب كل دفعة منها، وتُخصم النقاط الأقرب إلى الانتهاء أولاً عند الإنفاق. ننبّهك داخل المنصة قبل انتهاء أي نقاط بأربعة عشر يوماً على الأقل، وتظهر النقاط التي تقترب من الانتهاء في محفظتك. النقاط المكتسبة قبل بدء تطبيق هذا الانتهاء لا تنتهي صلاحيتها. النقاط المنتهية لا تُعاد ولا تُعوَّض نقداً.")],
        [tr("إساءة الاستخدام والاحتيال"), tr("إنشاء حسابات وهمية أو إحالة النفس أو التلاعب بروابط المشاركة لكسب النقاط قد يؤدي إلى عكس النقاط المكتسبة بهذه الطرق وتعليق الحساب. كما قد تُصحَّح النقاط الممنوحة بخطأ واضح في الرصيد.")],
    ];
    return (
        <StaticPage title={tr("سياسة الاسترداد ونقاط Coins")} path="/refunds" description={tr("سياسة نقاط Coins على شاري: الكسب والإنفاق ومتى تُعاد النقاط")}>
            <p>{tr("توضح هذه السياسة طبيعة نقاط Coins وكيف تُكسب وتُنفق ومتى تُعاد إلى رصيدك.")}</p>
            <p className="text-xs text-[var(--text-muted)]">{tr("آخر تحديث")}: 2026-12-10</p>
            <LegalSections sections={sections} />
            <p>{tr("للاستفسار عن هذه السياسة راسلنا على:")} <a href={`mailto:${CONTACT_EMAIL}`} className="font-bold text-[var(--primary)]">{CONTACT_EMAIL}</a></p>
            <p>{tr("اذكر بريد حسابك وتاريخ الخصم والإعلان المعني حتى نتمكن من التحقق بسرعة.")}</p>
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
            <p><Link to="/contact" className="font-bold text-[var(--primary)]">{tr("تواصل معنا")}</Link></p>
            <p>{tr("للاستفسار عن هذه السياسة راسلنا على:")} <a href={`mailto:${CONTACT_EMAIL}`} className="font-bold text-[var(--primary)]">{CONTACT_EMAIL}</a></p>
        </StaticPage>
    );
}

export function AboutPage() {
    return (
        <StaticPage title={tr("عن شاري")} path="/about" description={tr("عن شاري: منصة إعلانات مبوبة مباشرة بين البائع والمشتري بدون وسيط")}>
            <div className="flex justify-center mb-4">
                <img src="/logo-haraj-320.png" alt={tr("شاري")} width={96} height={96} loading="lazy" decoding="async" className="w-24 h-24 object-contain" />
            </div>
            <p>{tr("شاري هي منصة بيع وشراء عربية حديثة لدول الخليج، مدعومة بالذكاء الاصطناعي لجعل عملية البيع والشراء أسرع وأذكى وأكثر أماناً.")}</p>
            <p>{tr("نهدف إلى ربط البائعين والمشترين في الخليج العربي عبر تجربة فاخرة وسلسة، مع ميزات حصرية مثل:")}</p>
            <ul className="list-disc ms-5 space-y-1">
                <li>{tr("اقتراح السعر بالذكاء الاصطناعي")}</li>
                <li>{tr("عارض صور احترافي وفيديو")}</li>
                <li>{tr("شات مباشر بكل الوسائط")}</li>
                <li>{tr("خرائط وإعلانات قريبة منك")}</li>
                <li>{tr("5+ لغات لخدمة كل المقيمين")}</li>
            </ul>
            <p className="text-center font-bold text-[var(--primary)] mt-4">{tr("الإصدار 1.5 — 2026")}</p>
        </StaticPage>
    );
}
export function ContactPage() {
    const [form, setForm] = useState({ subject: "", message: "" });
    const [busy, setBusy] = useState(false);
    const [ok, setOk] = useState(false);
    const busyRef = useRef(false);
    const safeForm = { subject: safeStr(getF(form, "subject"), 200), message: safeStr(getF(form, "message"), 5000) };
    const safeBusy = busy === true; const safeOk = ok === true;
    const submit = async (e) => {
        try { e.preventDefault(); } catch (_) {}
        if (busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        try {
            await api.post("/contact", { subject: safeForm.subject.trim(), message: safeForm.message.trim() });
            setOk(true); setForm({ subject: "", message: "" });
        } catch (_) { toast.error(tr("تعذر إرسال الطلب")); } finally { busyRef.current = false; setBusy(false); }
    };
    return (
        <StaticPage title={tr("تواصل معنا")} path="/contact" description={tr("تواصل مع فريق شاري للأعمال والإعلان وطلبات الشراكة والدعم")}>
            <p className="font-bold">{tr("للأعمال والإعلان وطلبات الشراكة:")}</p>
            <p className="flex items-center gap-1.5"><Mail className="w-4 h-4" /> {CONTACT_EMAIL}</p>
            <p className="flex items-center gap-1.5"><Mail className="w-4 h-4" /> {SUPPORT_EMAIL}</p>
            <p>{tr("🌐 الموقع: shaary.net").replace("shaary.net", APEX_HOST)}</p>
            <p>{tr("💬 آلية التواصل: عند إرسال هذا النموذج تصلنا رسالتك على لوحة الإدارة وسيتم الرد على بريدك الإلكتروني خلال 24-48 ساعة. تأكد من إدخال بريد إلكتروني صحيح.")}</p>
            {safeOk ? (
                <div className="bg-[var(--success)]/10 text-[var(--success)] rounded-xl p-3 font-bold">{tr("✅ تم استلام رسالتك. سنرد عليك قريباً.")}</div>
            ) : (
                <form onSubmit={submit} className="space-y-3">
                    <input aria-label={tr("الموضوع")} data-testid="contact-subject" required value={safeForm.subject} onChange={(e) => setForm({ ...safeForm, subject: safeStr(e.target.value, 200) })} maxLength={200} placeholder={tr("الموضوع")} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)]" />
                    <textarea aria-label={tr("اكتب رسالتك...")} data-testid="contact-message" required rows={5} value={safeForm.message} onChange={(e) => setForm({ ...safeForm, message: safeStr(e.target.value, 5000) })} maxLength={5000} placeholder={tr("اكتب رسالتك...")} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)]"></textarea>
                    <button data-testid="contact-send" disabled={safeBusy} className="bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 rounded-full font-bold text-sm font-arabic disabled:opacity-50">
                        {safeBusy ? tr("جاري الإرسال...") : tr("إرسال")}
                    </button>
                </form>
            )}
        </StaticPage>
    );
}
