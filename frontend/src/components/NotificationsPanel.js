import { useEffect, useRef, useState } from "react";
import { Bell, BellOff, CheckCircle2, XCircle, Loader2 } from "lucide-react";
import { tr } from "@/contexts/I18nContext";
import { isWebPushSupported, getWebPushStatus, subscribeWebPush, unsubscribeWebPush, sendTestPush, getWebPushUnsupportedReason } from "@/lib/webPush";
import api from "@/lib/api";

const UNSUPPORTED_REASONS = {
    "insecure-context": "يتطلب اتصال HTTPS آمن",
    "no-service-worker": "متصفحك لا يدعم Service Workers",
    "no-push-api": "متصفحك لا يدعم Push API — جرّب Chrome/Edge/Firefox",
    "no-notification-api": "متصفحك لا يدعم نظام الإشعارات",
};

/**
 * NotificationsPanel — settings UI for web push & per-type preferences.
 *
 * Two sections:
 *   1. Browser permission / subscription toggle.
 *   2. Per-event preferences (messages, listing_status, deals, watchlist, broadcasts, comments, listing_questions).
 */

const PREF_KEYS = [
    { key: "notifications_enabled", label: "كل الإشعارات" }, // i18n-data: source key rendered via tr(p.label) below
    { key: "messages", label: "رسائل المحادثة الجديدة" },
    { key: "listing_status", label: "موافقة / رفض إعلاناتك" },
    { key: "deals", label: "صفقات اليوم والمزادات" },
    { key: "watchlist", label: "تحديثات قائمة الاهتمام (مثل تخفيض الأسعار)" },
    { key: "comments", label: "التعليقات والردود" },
    { key: "listing_questions", label: "أسئلة وأجوبة" }, // i18n-data: source key rendered via tr(p.label) below
    { key: "broadcasts", label: "إعلانات الإدارة والعروض" },
    { key: "price_alerts", label: "تنبيهات الأسعار" }, // i18n-data: source key rendered via tr(p.label) below
    { key: "category_alerts", label: "تنبيهات التصنيفات" }, // i18n-data: source key rendered via tr(p.label) below
    { key: "jobs", label: "تحديثات الوظائف" }, // i18n-data: source key rendered via tr(p.label) below
    { key: "stale_listing_alerts", label: "تنبيه الإعلان الراكد" }, // i18n-data: source key rendered via tr(p.label) below
];

const KNOWN_STATUSES = ["default", "subscribed", "denied", "granted-unsubscribed"];

function isPlainObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

// Server prefs are booleans when healthy. A malformed payload (string,
// array, "false"/"0" flag values) must not render every switch as on or
// spread into a corrupt object on toggle.
function isPrefOn(value) {
    if (value === true || value === 1) return true;
    return typeof value === "string" && ["true", "1", "yes", "on"].includes(value.trim().toLowerCase());
}

function normalizePrefs(data) {
    if (!isPlainObject(data)) return null;
    // Keep only known keys: an unbounded/malformed payload must not be
    // spread back to the server or retained in state.
    const next = {};
    for (const { key } of PREF_KEYS) {
        if (Object.prototype.hasOwnProperty.call(data, key)) next[key] = isPrefOn(data[key]);
    }
    return next;
}

// Push helpers may resolve with a malformed result or reject outright;
// neither may strand the panel in its busy state or render an unbounded
// raw reason (control/bidi text) into the settings page.
function safePushResult(result) {
    return isPlainObject(result) ? result : { ok: false, reason: "" };
}

function safeReason(reason) {
    return String(reason ?? "")
        .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "")
        .slice(0, 120);
}

function unsupportedReasonLabel(reason) {
    return Object.prototype.hasOwnProperty.call(UNSUPPORTED_REASONS, reason)
        ? UNSUPPORTED_REASONS[reason]
        : null;
}

function safeSupported() {
    try { return !!isWebPushSupported(); } catch (_) { return false; }
}

export default function NotificationsPanel() {
    const supported = safeSupported();
    const [status, setStatus] = useState("default");
    const [busy, setBusy] = useState(false);
    const [prefs, setPrefs] = useState(null);
    const [emailOn, setEmailOn] = useState(false);
    const [quiet, setQuiet] = useState({ start: null, end: null });
    const [msg, setMsg] = useState("");
    const [prefsState, setPrefsState] = useState("loading"); // loading | ready | error
    const busyRef = useRef(false);
    const togglingRef = useRef(new Set());
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    const refreshStatus = async (isCancelled) => {
        try {
            const next = await getWebPushStatus();
            if (!isCancelled?.()) setStatus(KNOWN_STATUSES.includes(next) ? next : "default");
        } catch (_) {
            if (!isCancelled?.()) setStatus("default");
        }
    };

    useEffect(() => {
        let cancelled = false;
        if (supported) refreshStatus(() => cancelled);
        loadPrefs(() => cancelled);
        return () => { cancelled = true; };
    }, [supported]);

    // A failed prefs load used to leave prefs=null forever: the whole
    // per-type section silently vanished with no error and no retry.
    const loadPrefs = (isCancelled) => {
        if (!isCancelled?.()) setPrefsState("loading");
        let pending;
        try { pending = api.get("/push/preferences"); } catch (_) { pending = null; }
        Promise.resolve(pending)
            .then((res) => {
                if (isCancelled?.()) return;
                const next = normalizePrefs(res?.data);
                if (next) {
                    setPrefs(next); setPrefsState("ready");
                    // Email channel is opt-in only (default off).
                    setEmailOn(res?.data?.email_notifications === true
                        || res?.data?.channels?.email === true);
                    const qh = (v) => (Number.isInteger(v) && v >= 0 && v <= 23 ? v : null);
                    setQuiet({ start: qh(res?.data?.quiet_start), end: qh(res?.data?.quiet_end) });
                }
                else setPrefsState("error");
            })
            .catch(() => { if (!isCancelled?.()) setPrefsState("error"); });
    };

    const enable = async () => {
        if (busyRef.current) return;
        busyRef.current = true;
        setBusy(true); setMsg("");
        try {
            const r = safePushResult(await subscribeWebPush());
            if (r.ok) setMsg(tr("تم تفعيل الإشعارات على هذا المتصفح"));
            else if (r.reason === "denied") setMsg(tr("تم رفض الإذن — فعّلها من إعدادات المتصفح"));
            else if (r.reason === "unsupported") setMsg(tr("المتصفح لا يدعم Web Push"));
            else setMsg(tr("تعذّر التفعيل:") + safeReason(r.reason));
            await refreshStatus();
        } catch (err) {
            setMsg(tr("تعذّر التفعيل:") + safeReason(err?.message));
        } finally {
            busyRef.current = false;
            if (mountedRef.current) setBusy(false);
        }
    };

    const disable = async () => {
        if (busyRef.current) return;
        busyRef.current = true;
        setBusy(true); setMsg("");
        try {
            await unsubscribeWebPush();
            setMsg(tr("تم إيقاف الإشعارات على هذا المتصفح"));
            await refreshStatus();
        } catch (_) {
            setMsg(tr("تعذر حفظ التفضيل — حاول مجدداً"));
        } finally {
            busyRef.current = false;
            if (mountedRef.current) setBusy(false);
        }
    };

    const testIt = async () => {
        if (busyRef.current) return;
        busyRef.current = true;
        setBusy(true); setMsg("");
        try {
            const r = safePushResult(await sendTestPush());
            setMsg(r.ok ? tr("تم إرسال إشعار تجريبي — تحقق خلال ثوانٍ") : tr("تعذّر الإرسال:") + safeReason(r.reason));
        } catch (err) {
            setMsg(tr("تعذّر الإرسال:") + safeReason(err?.message));
        } finally {
            busyRef.current = false;
            if (mountedRef.current) setBusy(false);
        }
    };

    const togglePref = async (key) => {
        if (!isPlainObject(prefs) || !PREF_KEYS.some((p) => p.key === key)) return;
        if (togglingRef.current.has(key)) return;
        togglingRef.current.add(key);
        const prevValue = !!prefs[key];
        const nextValue = !prevValue;
        setPrefs((cur) => (isPlainObject(cur) ? { ...cur, [key]: nextValue } : cur));
        try {
            let pending;
            try { pending = api.put("/push/preferences", { [key]: nextValue }); }
            catch (err) { pending = Promise.reject(err); }
            await pending;
        } catch (_) {
            // Revert only if nobody changed this key meanwhile.
            if (mountedRef.current) {
                setPrefs((cur) => (isPlainObject(cur) && cur[key] === nextValue
                    ? { ...cur, [key]: prevValue } : cur));
                setMsg(tr("تعذر حفظ التفضيل — حاول مجدداً"));
            }
        } finally {
            togglingRef.current.delete(key);
        }
    };

    const toggleEmail = async () => {
        if (togglingRef.current.has("email")) return;
        togglingRef.current.add("email");
        const prevValue = emailOn;
        const nextValue = !prevValue;
        setEmailOn(nextValue);
        try {
            let pending;
            try { pending = api.put("/push/preferences", { channels: { email: nextValue } }); }
            catch (err) { pending = Promise.reject(err); }
            await pending;
        } catch (_) {
            if (mountedRef.current) {
                setEmailOn((cur) => (cur === nextValue ? prevValue : cur));
                setMsg(tr("تعذر حفظ التفضيل — حاول مجدداً"));
            }
        } finally {
            togglingRef.current.delete("email");
        }
    };

    // Quiet hours defer push transport only (inbox still lands, calls
    // bypass). Backend contract: quiet_start/quiet_end are whole hours
    // 0-23 or null; start === end means off server-side.
    const saveQuiet = async (next) => {
        const prev = quiet;
        setQuiet(next);
        try {
            await api.put("/push/preferences", {
                quiet_start: next.start, quiet_end: next.end,
            });
        } catch (_) {
            if (mountedRef.current) {
                setQuiet(prev);
                setMsg(tr("تعذر حفظ التفضيل — حاول مجدداً"));
            }
        }
    };
    const hourOptions = (testid, value, onChange, label) => (
        <label className="flex items-center gap-2 text-xs font-arabic-body text-[var(--text-muted)]">
            {label}
            <select
                data-testid={testid}
                aria-label={label}
                value={value === null ? "" : String(value)}
                onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}
                className="min-h-12 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] px-2 text-sm text-[var(--text)]"
            >
                <option value="">{tr("بدون")}</option>
                {Array.from({ length: 24 }, (_, h) => (
                    <option key={h} value={String(h)}>{`${String(h).padStart(2, "0")}:00`}</option>
                ))}
            </select>
        </label>
    );

    return (
        <div data-testid="notifications-panel" className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4 mb-3">
            <div className="flex items-center gap-2 mb-3">
                <Bell className="w-5 h-5 text-[var(--primary-text)]" />
                <h2 className="font-arabic font-bold text-base text-[var(--text)]">{tr("الإشعارات")}</h2>
            </div>

            {/* Browser subscription */}
            <div className="rounded-xl bg-[var(--surface-elevated)] p-3 mb-3">
                <div className="flex items-center justify-between gap-3">
                    <div className="flex-1 min-w-0">
                        <div className="font-arabic font-bold text-sm text-[var(--text)] mb-1">{tr("إشعارات المتصفح")}</div>
                        <div className="text-xs text-[var(--text-muted)] font-arabic-body flex items-center gap-1">
                            {!supported && (
                                <>
                                    <XCircle className="w-3.5 h-3.5 text-[var(--danger)]" />
                                    {(() => {
                                        let reason = "";
                                        try { reason = getWebPushUnsupportedReason(); } catch (_) { reason = ""; }
                                        const label = unsupportedReasonLabel(reason);
                                        return label ? tr(label) : tr("غير مدعوم في هذا المتصفح");
                                    })()}
                                </>
                            )}
                            {supported && status === "subscribed" && <><CheckCircle2 className="w-3.5 h-3.5 text-[var(--success)]" /> {tr("مفعّل على هذا الجهاز")}</>}
                            {supported && status === "denied" && <><XCircle className="w-3.5 h-3.5 text-[var(--danger)]" /> {tr("الإذن مرفوض — فعّلها من إعدادات المتصفح")}</>}
                            {supported && (status === "default" || status === "granted-unsubscribed") && <><BellOff className="w-3.5 h-3.5 text-[var(--text-muted)]" /> {tr("غير مفعّل")}</>}
                        </div>
                    </div>
                    {supported && status === "subscribed" ? (
                        <div className="flex gap-2">
                            <button type="button" data-testid="webpush-test" onClick={testIt} disabled={busy} className="min-h-12 px-4 py-2 rounded-full bg-[var(--surface)] border border-[var(--border)] text-xs font-bold text-[var(--text)] hover:border-[var(--primary)]">
                                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : tr("اختبار")}
                            </button>
                            <button type="button" data-testid="webpush-disable" onClick={disable} disabled={busy} className="min-h-12 px-4 py-2 rounded-full bg-[var(--danger)]/10 text-[var(--danger)] text-xs font-bold border border-[var(--danger)]/30">
                                {tr("إيقاف")}
                            </button>
                        </div>
                    ) : supported && status !== "denied" ? (
                        <button type="button" data-testid="webpush-enable" onClick={enable} disabled={busy} className="min-h-12 px-4 py-2 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] text-xs font-bold disabled:opacity-50">
                            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : tr("تفعيل")}
                        </button>
                    ) : null}
                </div>
                {msg && <div role="status" aria-live="polite" className="mt-2 text-xs text-[var(--text-muted)] font-arabic-body">{msg}</div>}
            </div>

            {/* Per-type prefs */}
            {prefsState === "loading" && !prefs && (
                <div role="status" className="text-xs text-[var(--text-muted)] font-arabic-body">{tr("جاري التحميل...")}</div>
            )}
            {prefsState === "error" && !prefs && (
                <div role="alert" className="flex items-center justify-between gap-3 text-xs font-arabic-body text-[var(--text-muted)]">
                    <span>{tr("تعذر حفظ التفضيل — حاول مجدداً")}</span>
                    <button type="button" data-testid="prefs-retry" onClick={() => loadPrefs()} className="min-h-12 px-4 rounded-full border border-[var(--border)] font-bold text-[var(--text)]">{tr("حاول مجدداً")}</button>
                </div>
            )}
            {prefs && (
                <div className="space-y-1.5">
                    <div className="text-xs text-[var(--text-muted)] font-arabic-body mb-2">{tr("اختر أنواع الإشعارات التي تريد استلامها:")}</div>
                    {PREF_KEYS.map((p) => (
                        <div key={p.key} data-testid={`pref-${p.key}`} className="flex min-h-12 items-center justify-between gap-3 p-2.5 rounded-xl hover:bg-[var(--surface-elevated)] cursor-pointer">
                            <span className="font-arabic-body text-sm text-[var(--text)]">{tr(p.label)}</span>
                            <button
                                type="button"
                                onClick={() => togglePref(p.key)}
                                data-testid={`pref-toggle-${p.key}`}
                                role="switch" aria-checked={!!prefs[p.key]} aria-label={tr(p.label)} className="relative flex h-12 w-14 shrink-0 items-center justify-center rounded-full"
                            >
                                <span className={`relative block h-6 w-11 rounded-full transition-all ${prefs[p.key] ? "bg-[var(--primary)]" : "bg-[var(--border)]"}`}>
                                    <span className={`absolute top-0.5 ${prefs[p.key] ? "start-0.5" : "start-[22px]"} h-5 w-5 rounded-full bg-[var(--surface)] shadow transition-all`}></span>
                                </span>
                            </button>
                        </div>
                    ))}
                    <div data-testid="pref-email_notifications" className="flex min-h-12 items-center justify-between gap-3 p-2.5 rounded-xl hover:bg-[var(--surface-elevated)] cursor-pointer">
                        <span className="font-arabic-body text-sm text-[var(--text)]">{tr("إشعارات البريد الإلكتروني")}</span>
                        <button
                            type="button"
                            onClick={toggleEmail}
                            data-testid="pref-toggle-email_notifications"
                            role="switch" aria-checked={emailOn} aria-label={tr("إشعارات البريد الإلكتروني")} className="relative flex h-12 w-14 shrink-0 items-center justify-center rounded-full"
                        >
                            <span className={`relative block h-6 w-11 rounded-full transition-all ${emailOn ? "bg-[var(--primary)]" : "bg-[var(--border)]"}`}>
                                <span className={`absolute top-0.5 ${emailOn ? "start-0.5" : "start-[22px]"} h-5 w-5 rounded-full bg-[var(--surface)] shadow transition-all`}></span>
                            </span>
                        </button>
                    </div>
                    <div className="text-xs text-[var(--text-muted)] font-arabic-body px-2.5">{tr("تصل إلى بريدك الموثّق فقط، للعروض وحالة إعلاناتك والبحث المحفوظ.")}</div>
                    <div data-testid="pref-quiet-hours" className="flex min-h-12 flex-wrap items-center justify-between gap-3 p-2.5 rounded-xl hover:bg-[var(--surface-elevated)]">
                        <span className="font-arabic-body text-sm text-[var(--text)]">{tr("ساعات الهدوء")}</span>
                        <span className="flex flex-wrap items-center gap-3">
                            {hourOptions("quiet-start", quiet.start, (v) => saveQuiet({ ...quiet, start: v }), tr("من"))}
                            {hourOptions("quiet-end", quiet.end, (v) => saveQuiet({ ...quiet, end: v }), tr("إلى"))}
                        </span>
                    </div>
                    <div className="text-xs text-[var(--text-muted)] font-arabic-body px-2.5">{tr("تتأجل إشعارات الجهاز في هذه الساعات وتصل بعدها. المكالمات الواردة لا تتأجل.")}</div>
                </div>
            )}
        </div>
    );
}
