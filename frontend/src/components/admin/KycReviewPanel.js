import { useCallback, useEffect, useState } from "react";
import { BadgeCheck, RefreshCw, X } from "lucide-react";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";

// KYC identity-document review queue (Task D). Documents arrive masked
// (number tail only); images are fetched one at a time as authenticated
// blobs (never a public URL) and every view is audit-logged server-side.
// Approving claims ONLY that the document was reviewed and matched the
// account name — the green badge is not a platform guarantee.

const REASONS = [
    ["unreadable", "المستند غير مقروء"], // i18n-data: tr() key
    ["expired_document", "المستند منتهي الصلاحية"], // i18n-data: tr() key
    ["name_mismatch", "الاسم لا يطابق الحساب"], // i18n-data: tr() key
    ["document_mismatch", "المستند لا يطابق البيانات"], // i18n-data: tr() key
    ["suspected_forgery", "اشتباه تزوير"], // i18n-data: tr() key
    ["duplicate_account", "مستند مستخدم في حساب آخر"], // i18n-data: tr() key
    ["other", "سبب آخر"], // i18n-data: tr() key
];

function KycRow({ item, onDone }) {
    const [reason, setReason] = useState("unreadable");
    const [busy, setBusy] = useState("");
    const [error, setError] = useState("");
    const [imageUrl, setImageUrl] = useState("");
    const [detail, setDetail] = useState(null);

    // Phase1 audit: wire the admin detail endpoint (queue rows are a
    // summary; detail carries decision/retention state).
    const loadDetail = async () => {
        setBusy("detail"); setError("");
        try {
            const { data } = await api.get(`/admin/kyc/${item.id}`);
            setDetail(data);
        } catch (e) {
            setError(formatApiError(e.response?.data?.detail)
                || tr("تعذر تحميل البيانات"));
        } finally { setBusy(""); }
    };

    const view = async (side) => {
        setBusy(side); setError("");
        try {
            const { data } = await api.get(
                `/admin/kyc/${item.id}/document/${side}`,
                { responseType: "blob" });
            setImageUrl((prev) => {
                if (prev) URL.revokeObjectURL(prev);
                return URL.createObjectURL(data);
            });
        } catch (e) {
            setError(formatApiError(e.response?.data?.detail)
                || tr("تعذر تحميل المستند"));
        } finally { setBusy(""); }
    };

    const decide = async (decision) => {
        setBusy(decision); setError("");
        try {
            await api.post(`/admin/kyc/${item.id}/decision`, {
                decision,
                reason_code: decision === "reject" ? reason : undefined,
            });
            onDone?.();
        } catch (e) {
            setError(formatApiError(e.response?.data?.detail)
                || tr("تعذر تنفيذ الإجراء"));
        } finally { setBusy(""); }
    };

    const revoke = async () => {
        setBusy("revoke"); setError("");
        try {
            await api.post(`/admin/kyc/users/${item.user_id}/revoke`);
            onDone?.();
        } catch (e) {
            setError(formatApiError(e.response?.data?.detail)
                || tr("تعذر تنفيذ الإجراء"));
        } finally { setBusy(""); }
    };

    return (
        <div data-testid={`kyc-row-${item.id}`}
            className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <span className="font-arabic font-black text-sm text-[var(--text)]">
                    {item.user_name || item.user_id}
                </span>
                <span className="rounded-full bg-[var(--surface-elevated)] text-[var(--text-muted)] px-2 py-0.5 text-[10px] font-arabic font-bold">
                    {item.country_code} · {item.document_type} · <span dir="ltr">{item.document_number_masked}</span>
                </span>
                {item.duplicate_suspect && (
                    <span className="rounded-full bg-red-500/15 text-red-600 px-2 py-0.5 text-[10px] font-arabic font-bold">
                        {tr("مستند مكرر محتمل")}
                    </span>
                )}
                {item.docs_purged && (
                    <span className="rounded-full bg-[var(--surface-elevated)] text-[var(--text-muted)] px-2 py-0.5 text-[10px] font-arabic font-bold">
                        {tr("حُذفت صور المستند")}
                    </span>
                )}
            </div>
            <p className="text-xs text-[var(--text-muted)] font-arabic-body">
                {tr("تحقق أن صورة المستند واضحة وسارية وأن الاسم يطابق اسم الحساب. الاعتماد يعني مراجعة المستند فقط، وليس ضمانًا للبائع.")}
                {item.doc_expires_on ? ` · ${tr("انتهاء المستند")}: ${String(item.doc_expires_on).slice(0, 10)}` : ""}
            </p>
            {imageUrl && (
                <img src={imageUrl} alt={tr("صورة مستند الهوية")}
                    className="max-h-80 w-auto rounded-xl border border-[var(--border)]" />
            )}
            {detail && (
                <p data-testid={`kyc-detail-${item.id}`}
                    className="text-xs text-[var(--text-muted)] font-arabic-body">
                    {tr("الحالة")}: {detail.status}
                    {detail.created_at ? ` · ${String(detail.created_at).slice(0, 10)}` : ""}
                    {detail.decided_at ? ` · ${String(detail.decided_at).slice(0, 10)}` : ""}
                    {detail.reason_code ? ` · ${detail.reason_code}` : ""}
                </p>
            )}
            {error && <div role="alert" className="text-sm text-red-600 font-arabic-body">{error}</div>}
            <div className="flex flex-wrap gap-2">
                <button onClick={loadDetail} disabled={!!busy}
                    data-testid={`kyc-detail-btn-${item.id}`}
                    className="rounded-xl bg-[var(--surface-elevated)] text-[var(--text)] px-4 py-2 font-arabic font-bold text-xs disabled:opacity-50 min-h-11">
                    {tr("التفاصيل")}
                </button>
                {!item.docs_purged && (
                    <>
                        <button onClick={() => view("front")} disabled={!!busy}
                            data-testid={`kyc-view-front-${item.id}`}
                            className="rounded-xl bg-[var(--surface-elevated)] text-[var(--text)] px-4 py-2 font-arabic font-bold text-xs disabled:opacity-50">
                            {tr("عرض وجه المستند")}
                        </button>
                        {item.has_back && (
                            <button onClick={() => view("back")} disabled={!!busy}
                                data-testid={`kyc-view-back-${item.id}`}
                                className="rounded-xl bg-[var(--surface-elevated)] text-[var(--text)] px-4 py-2 font-arabic font-bold text-xs disabled:opacity-50">
                                {tr("عرض ظهر المستند")}
                            </button>
                        )}
                    </>
                )}
                {item.status === "pending" && (
                    <>
                        <button onClick={() => decide("approve")} disabled={!!busy}
                            data-testid={`kyc-approve-${item.id}`}
                            className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 text-white px-4 py-2 font-arabic font-bold text-xs disabled:opacity-50">
                            <BadgeCheck className="w-4 h-4" />{tr("اعتماد التوثيق")}
                        </button>
                        <select aria-label={tr("سبب الرفض")} value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            className="rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] text-[var(--text)] px-3 py-2 font-arabic text-xs">
                            {REASONS.map(([code, label]) => (
                                <option key={code} value={code}>{tr(label)}</option>
                            ))}
                        </select>
                        <button onClick={() => decide("reject")} disabled={!!busy}
                            data-testid={`kyc-reject-${item.id}`}
                            className="inline-flex items-center gap-1 rounded-xl bg-red-600 text-white px-4 py-2 font-arabic font-bold text-xs disabled:opacity-50">
                            <X className="w-4 h-4" />{tr("رفض")}
                        </button>
                    </>
                )}
                {item.status === "approved" && (
                    <button onClick={revoke} disabled={!!busy}
                        data-testid={`kyc-revoke-${item.id}`}
                        className="rounded-xl bg-red-600 text-white px-4 py-2 font-arabic font-bold text-xs disabled:opacity-50">
                        {tr("إلغاء شارة التوثيق")}
                    </button>
                )}
            </div>
        </div>
    );
}

export default function KycReviewPanel({ country }) {
    const [items, setItems] = useState([]);
    const [status, setStatus] = useState("pending");
    const [enabled, setEnabled] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    const load = useCallback(() => {
        setLoading(true); setError("");
        api.get("/admin/kyc/queue", {
            params: { status, country_code: country || "ALL" },
        }).then(({ data }) => {
            setItems(data.items || []);
            setEnabled(data.enabled);
        }).catch((e) => {
            setError(formatApiError(e.response?.data?.detail)
                || tr("تعذر تحميل البيانات"));
        }).finally(() => setLoading(false));
    }, [status, country]);
    useEffect(() => { load(); }, [load]);

    return (
        <section data-testid="kyc-review-panel" className="space-y-3">
            {enabled === false && (
                <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm font-arabic-body text-[var(--text)]">
                    {tr("ميزة توثيق الهوية بالمستند مغلقة حاليًا بانتظار الاعتماد القانوني من المالك.")}
                </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
                {["pending", "approved", "rejected"].map((s) => (
                    <button key={s} onClick={() => setStatus(s)}
                        data-testid={`kyc-queue-${s}`}
                        className={`rounded-full px-4 py-2 font-arabic font-bold text-xs ${status === s ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "bg-[var(--surface)] text-[var(--text-muted)] border border-[var(--border)]"}`}>
                        {tr(s === "pending" ? "بانتظار المراجعة" : s === "approved" ? "معتمد" : "مرفوض")}
                    </button>
                ))}
                <button onClick={load} aria-label={tr("إعادة المحاولة")}
                    className="ms-auto rounded-full bg-[var(--surface)] border border-[var(--border)] p-2 text-[var(--text-muted)]">
                    <RefreshCw className="w-4 h-4" />
                </button>
            </div>
            {loading && <p className="font-arabic text-sm text-[var(--text-muted)]">{tr("جاري التحميل...")}</p>}
            {error && <div role="alert" className="text-sm text-red-600 font-arabic-body">{error}</div>}
            {!loading && items.length === 0 && (
                <p className="font-arabic-body text-sm text-[var(--text-muted)]">{tr("لا توجد طلبات")}</p>
            )}
            {items.map((item) => <KycRow key={item.id} item={item} onDone={load} />)}
        </section>
    );
}
