import { useCallback, useEffect, useState } from "react";
import { LifeBuoy } from "lucide-react";
import { useI18n } from "@/contexts/I18nContext";
import { API_BASE } from "@/lib/api";

// S13 account-ban appeal page. A banned account cannot log in; after
// identity proof (OTP/Telegram) the login response carries a
// short-lived appeal-scoped token, kept in sessionStorage by the
// login flow under "shaary_ban_appeal_token". This page files/reads
// the appeal with that token only — it never creates a session.
const TOKEN_KEY = "shaary_ban_appeal_token";

function appealToken() {
    try {
        const fromQuery = new URLSearchParams(window.location.search)
            .get("appeal_token");
        if (fromQuery) {
            sessionStorage.setItem(TOKEN_KEY, fromQuery);
            window.history.replaceState(null, "", window.location.pathname);
            return fromQuery;
        }
        return sessionStorage.getItem(TOKEN_KEY) || "";
    } catch (_) { return ""; }
}

export default function BanAppealPage() {
    const { t } = useI18n();
    const [token] = useState(appealToken);
    const [items, setItems] = useState([]);
    const [status, setStatus] = useState("");
    const [reason, setReason] = useState("");
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState("");
    const [error, setError] = useState("");

    const call = useCallback(async (method, body) => {
        const res = await fetch(`${API_BASE}/account/ban-appeal`, {
            method,
            headers: {
                "content-type": "application/json",
                ...(token ? { authorization: `Bearer ${token}` } : {}),
            },
            ...(body ? { body: JSON.stringify(body) } : {}),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.code || data?.detail || "failed");
        return data;
    }, [token]);

    const load = useCallback(async () => {
        if (!token) return;
        try {
            const data = await call("GET");
            setStatus(typeof data.account_status === "string"
                ? data.account_status : "");
            setItems(Array.isArray(data.items) ? data.items.slice(0, 20) : []);
        } catch (_) { setError(t("تعذر تحميل البيانات")); }
    }, [call, token, t]);
    useEffect(() => { load(); }, [load]);

    const submit = async (e) => {
        e.preventDefault();
        const text = reason.trim().slice(0, 2000);
        if (text.length < 10 || busy) return;
        setBusy(true); setMessage(""); setError("");
        try {
            await call("POST", { reason: text });
            setReason("");
            setMessage(t("تم إرسال الاستئناف وسيُراجع من فريق الدعم"));
            await load();
        } catch (_) { setError(t("تعذر حفظ البيانات")); }
        finally { setBusy(false); }
    };

    const statusLabel = (st) => ({
        pending: t("قيد المراجعة"), approved: t("تم قبول الاستئناف"),
        rejected: t("تم رفض الاستئناف"),
    }[st] || st);

    return (
        <main className="max-w-3xl mx-auto px-4 py-8 pb-24" data-testid="ban-appeal-page">
            <h1 className="font-arabic font-black text-2xl text-[var(--text)] flex items-center gap-2">
                <LifeBuoy className="w-6 h-6 text-[var(--primary-text)]" />
                {t("استئناف حظر الحساب")}
            </h1>
            <p className="text-sm text-[var(--text-muted)] font-arabic-body mt-2">
                {t("إذا حُظر حسابك وترى أن القرار غير صحيح، اشرح السبب وسيُراجع استئنافك مجانًا.")}
            </p>
            {!token && (
                <div className="mt-6 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 text-sm font-arabic-body" data-testid="ban-appeal-no-token">
                    {t("سجل الدخول أولاً برمز التحقق، وسيظهر لك رابط الاستئناف إذا كان حسابك محظورًا.")}
                </div>
            )}
            {message && <div role="status" className="mt-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-sm font-arabic-body">{message}</div>}
            {error && <div role="alert" className="mt-4 rounded-xl border border-[var(--danger)]/30 bg-[var(--danger)]/10 p-3 text-sm text-[var(--danger)] font-arabic-body">{error}</div>}
            {token && status === "active" && (
                <div className="mt-6 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 text-sm font-arabic-body">
                    {t("حسابك نشط ولا يحتاج إلى استئناف.")}
                </div>
            )}
            {token && status !== "active" && (
                <form onSubmit={submit} className="mt-6 space-y-3">
                    <textarea
                        aria-label={t("سبب الاستئناف")}
                        value={reason}
                        onChange={(e) => setReason(e.target.value.slice(0, 2000))}
                        placeholder={t("اشرح لماذا ترى أن الحظر غير صحيح")}
                        minLength={10}
                        required
                        className="field min-h-32 w-full"
                        data-testid="ban-appeal-reason"
                    />
                    {reason.trim().length < 10 && (
                        <p data-testid="ban-appeal-hint" className="text-xs text-[var(--text-muted)] font-arabic-body">
                            {t("اكتب 10 أحرف على الأقل لتفعيل الإرسال")} ({reason.trim().length}/10)
                        </p>
                    )}
                    <button type="submit" disabled={busy || reason.trim().length < 10}
                        className="min-h-12 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 font-arabic font-bold disabled:opacity-50"
                        data-testid="ban-appeal-submit">
                        {t("إرسال الاستئناف")}
                    </button>
                </form>
            )}
            {items.length > 0 && (
                <div className="mt-8 space-y-3" data-testid="ban-appeal-history">
                    {items.map((a) => (
                        <article key={a.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
                            <div className="flex justify-between gap-3">
                                <span className="text-xs rounded-full px-2.5 py-1 bg-[var(--primary)]/10 text-[var(--primary-text)] font-bold">
                                    {statusLabel(a.status)}
                                </span>
                                <time className="text-xs text-[var(--text-muted)]">{a.created_at || ""}</time>
                            </div>
                            <p className="text-sm font-arabic-body mt-2 whitespace-pre-wrap">{a.reason}</p>
                            {a.decision_note && <p className="text-sm font-arabic-body mt-2 text-[var(--text-muted)]">{a.decision_note}</p>}
                        </article>
                    ))}
                </div>
            )}
        </main>
    );
}
