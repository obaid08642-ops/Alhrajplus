import { useEffect, useRef, useState } from "react";
import { tr } from "@/contexts/I18nContext";
import { Icon } from "./ui";
import useFocusTrap from "@/hooks/useFocusTrap";
import {
    REPORT_REASONS, REPORT_REASON_LABELS, normalizeReportReason,
} from "@/lib/reportReasons";

// S08-C: one confirm + canonical reason + optional details dialog for
// every web report entry point (listing/user/comment/question/
// message). onSubmit(reason, details) must throw on failure: the
// dialog stays open and shows the error instead of silent success.
export default function ReportDialog(props) {
    // Inner component mounts only while open so the focus trap
    // engages on open and restores focus on close.
    if (!props.open) return null;
    return <ReportDialogInner {...props} />;
}

function ReportDialogInner({
    open, title, initialReason = "other", initialDetails = "",
    contextPreview = "", onClose, onSubmit,
}) {
    const trapRef = useFocusTrap(() => {
        if (!busyRef.current && typeof onClose === "function") onClose();
    });
    const [reason, setReason] = useState(() => normalizeReportReason(initialReason));
    const [details, setDetails] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const busyRef = useRef(false);

    useEffect(() => {
        if (open) {
            setReason(normalizeReportReason(initialReason));
            setDetails(typeof initialDetails === "string"
                ? initialDetails.slice(0, 1000) : "");
            setError("");
        }
    }, [open, initialReason, initialDetails]);

    const submit = async (e) => {
        if (e && typeof e.preventDefault === "function") e.preventDefault();
        if (busyRef.current || typeof onSubmit !== "function") return;
        busyRef.current = true;
        setBusy(true); setError("");
        try {
            await onSubmit(normalizeReportReason(reason),
                details.trim().slice(0, 1000));
            if (typeof onClose === "function") onClose();
        } catch (err) {
            const detail = err?.response?.data?.detail;
            setError(typeof detail === "string" && detail
                && !/^[a-z0-9_]+$/.test(detail)
                ? detail.slice(0, 300) : tr("تعذر إرسال البلاغ"));
        } finally {
            busyRef.current = false;
            setBusy(false);
        }
    };

    return (
        <div className="fixed inset-0 z-[80] bg-[var(--media-overlay)] backdrop-blur-sm flex items-center justify-center p-4">
            <form ref={trapRef} onSubmit={submit}
                role="dialog" aria-modal="true" aria-label={title || tr("إبلاغ")}
                data-testid="report-dialog"
                className="w-full max-w-md max-h-[92dvh] overflow-y-auto bg-[var(--surface)] rounded-3xl border border-[var(--border)] shadow-2xl p-5 font-arabic">
                <div className="flex items-center justify-between mb-4">
                    <h2 className="font-black text-lg text-[var(--text)]">
                        {title || tr("إبلاغ")}
                    </h2>
                    <button type="button" disabled={busy}
                        onClick={() => { if (typeof onClose === "function") onClose(); }}
                        className="text-[var(--text-muted)] min-w-12 min-h-12 inline-flex items-center justify-center rounded-full hover:bg-[var(--surface-elevated)]"
                        aria-label={tr("إغلاق")}><Icon name="close" className="w-5 h-5" /></button>
                </div>
                <div data-testid="report-context-snapshot"
                    className="rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-2.5 mb-3">
                    <p className="text-xs font-bold text-[var(--text)]">
                        {tr("لقطة السياق التي ستُرفق بالبلاغ")}
                    </p>
                    {typeof contextPreview === "string" && contextPreview.trim() ? (
                        <p className="text-xs font-arabic-body text-[var(--text-muted)] mt-1 whitespace-pre-wrap break-words">
                            {contextPreview.trim().slice(0, 500)}
                        </p>
                    ) : null}
                    <p className="text-[12px] font-arabic-body text-[var(--text-muted)] mt-1">
                        {tr("سيحفظ النظام نسخة من المحتوى المُبلَّغ عنه وقت الإرسال ليراها المراجع، حتى لو حُذف أو عُدّل لاحقًا.")}
                    </p>
                </div>
                <label className="block text-xs font-bold text-[var(--text)] mb-1">
                    {tr("اختر سبب الإبلاغ")}
                </label>
                <select aria-label={tr("اختر سبب الإبلاغ")} value={reason}
                    data-testid="report-reason-select"
                    onChange={(e) => setReason(normalizeReportReason(e.target.value))}
                    className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-3 min-h-12 border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] mb-3">
                    {REPORT_REASONS.map((code) => (
                        <option key={code} value={code}>
                            {tr(REPORT_REASON_LABELS[code])}
                        </option>
                    ))}
                </select>
                <label className="block text-xs font-bold text-[var(--text)] mb-1">
                    {tr("تفاصيل")} ({tr("اختياري")})
                </label>
                <textarea aria-label={tr("تفاصيل")} value={details}
                    data-testid="report-details-input" rows={3} maxLength={1000}
                    onChange={(e) => setDetails(e.target.value.slice(0, 1000))}
                    placeholder={tr("تفاصيل")}
                    className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-3 border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] mb-3" />
                {error && (
                    <p className="text-xs font-arabic-body text-[var(--danger)] mb-3"
                        role="alert" data-testid="report-dialog-error">{error}</p>
                )}
                <div className="flex gap-2">
                    <button type="submit" disabled={busy}
                        data-testid="report-submit-btn"
                        className="flex-1 bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl py-3 min-h-12 font-black disabled:opacity-60">
                        {busy ? tr("جارٍ الإرسال...") : tr("إرسال البلاغ")}
                    </button>
                    <button type="button" disabled={busy}
                        data-testid="report-cancel-btn"
                        onClick={() => { if (typeof onClose === "function") onClose(); }}
                        className="rounded-xl px-4 py-3 min-h-12 font-bold border border-[var(--border)] text-[var(--text)] disabled:opacity-60">
                        {tr("إلغاء")}
                    </button>
                </div>
            </form>
        </div>
    );
}
