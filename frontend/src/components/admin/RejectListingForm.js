import { useState } from "react";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { REJECTION_REASON_CODES, REJECTION_REASON_LABELS } from "@/lib/sellerOps";

// Batch 3: admin reject REQUIRES reason_code (closed 12-code enum) +
// reason_note — the seller sees both and may appeal once. Shared by
// ModerationPanel and OverviewPanel so neither can 422 on a bare post.

export default function RejectListingForm({ listingId, onDone, onCancel }) {
    const [reasonCode, setReasonCode] = useState("");
    const [note, setNote] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const valid = REJECTION_REASON_CODES.includes(reasonCode)
        && note.trim().length >= 3;
    const submit = async () => {
        if (!valid) {
            setError(tr("اختر سبب الرفض واكتب ملاحظة لا تقل عن 3 أحرف"));
            return;
        }
        setBusy(true); setError("");
        try {
            await api.post(`/admin/listings/${listingId}/reject`, {
                reason_code: reasonCode, reason_note: note.trim(),
            });
            onDone?.();
        } catch (e) {
            const detail = e.response?.data?.detail;
            setError(detail === "invalid_reason_code"
                ? tr("اختر سبب الرفض واكتب ملاحظة لا تقل عن 3 أحرف")
                : formatApiError(detail) || tr("تعذر تنفيذ الإجراء"));
        } finally { setBusy(false); }
    };
    return (
        <div data-testid={`reject-form-${listingId}`}
            className="w-full rounded-2xl border border-[var(--warning)]/50 bg-[var(--warning)]/5 p-3 space-y-2">
            <label className="block text-xs font-arabic font-bold text-[var(--text)]"
                htmlFor={`reject-code-${listingId}`}>
                {tr("سبب الرفض")} *
            </label>
            <select id={`reject-code-${listingId}`} data-testid={`reject-code-${listingId}`}
                value={reasonCode} onChange={(e) => setReasonCode(e.target.value)}
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-arabic-body text-[var(--text)] outline-none focus:border-[var(--primary)]">
                <option value="">{tr("اختر سبب الرفض")}</option>
                {REJECTION_REASON_CODES.map((code) => (
                    <option key={code} value={code}>{tr(REJECTION_REASON_LABELS[code])}</option>
                ))}
            </select>
            <label className="block text-xs font-arabic font-bold text-[var(--text)]"
                htmlFor={`reject-note-${listingId}`}>
                {tr("ملاحظة للبائع")} *
            </label>
            <textarea aria-label={tr("اشرح للبائع ما يجب إصلاحه — سيرى هذه الملاحظة ويمكنه الاستئناف")} id={`reject-note-${listingId}`} data-testid={`reject-note-${listingId}`}
                value={note} onChange={(e) => setNote(e.target.value)}
                rows={2} maxLength={500}
                placeholder={tr("اشرح للبائع ما يجب إصلاحه — سيرى هذه الملاحظة ويمكنه الاستئناف")}
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-arabic-body text-[var(--text)] outline-none focus:border-[var(--primary)]" />
            <div className="flex flex-wrap gap-2">
                <button type="button" data-testid={`reject-submit-${listingId}`}
                    disabled={busy || !valid} onClick={submit}
                    className="rounded-full bg-[var(--warning)] text-white px-3 py-1.5 text-xs font-arabic font-bold disabled:opacity-50">
                    {busy ? tr("جاري التحميل...") : tr("تأكيد الرفض")}
                </button>
                <button type="button" onClick={onCancel}
                    className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-arabic font-bold text-[var(--text)]">
                    {tr("إلغاء")}
                </button>
            </div>
            {error && <p className="text-xs font-arabic-body text-[var(--danger)]" role="alert">{error}</p>}
        </div>
    );
}
