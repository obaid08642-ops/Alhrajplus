import { useState, useRef } from "react";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { REJECTION_REASON_CODES, REJECTION_REASON_LABELS } from "@/lib/sellerOps";

// Batch 3: admin reject REQUIRES reason_code (closed 12-code enum) +
// reason_note — the seller sees both and may appeal once. Shared by
// ModerationPanel and OverviewPanel so neither can 422 on a bare post.

const cleanText = (v, max) => (typeof v === "string"
    ? v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "").slice(0, max)
    : "");
const safeId = (v) => {
    const s = typeof v === "number" && Number.isFinite(v) ? String(v)
        : typeof v === "string" ? v.trim().slice(0, 64) : "";
    return /^[\w-]+$/.test(s) ? s : "";
};
const safeCodes = () => (Array.isArray(REJECTION_REASON_CODES)
    ? REJECTION_REASON_CODES.filter((c) => typeof c === "string" && c).slice(0, 64) : []);
const safeLabel = (code) => {
    const labels = REJECTION_REASON_LABELS && typeof REJECTION_REASON_LABELS === "object"
        ? REJECTION_REASON_LABELS : {};
    return typeof labels[code] === "string" && labels[code] ? labels[code] : code;
};

export default function RejectListingForm({ listingId, onDone, onCancel }) {
    const [reasonCode, setReasonCode] = useState("");
    const [note, setNote] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const busyRef = useRef(false);
    const id = safeId(listingId);
    const codes = safeCodes();
    const cleanNote = cleanText(note, 500).trim();
    const valid = Boolean(id) && codes.includes(reasonCode)
        && cleanNote.length >= 3;
    const submit = async () => {
        if (busyRef.current) return;
        if (!valid) {
            setError(tr("اختر سبب الرفض واكتب ملاحظة لا تقل عن 3 أحرف"));
            return;
        }
        busyRef.current = true;
        setBusy(true); setError("");
        try {
            await api.post(`/admin/listings/${encodeURIComponent(id)}/reject`, {
                // Canonical: server stores `reason` as moderation_reason
                // shown to the seller; code/note kept for alias readers.
                reason: `${tr(safeLabel(reasonCode))} — ${cleanNote}`.slice(0, 500),
                reason_code: reasonCode, reason_note: cleanNote,
            });
        } catch (e) {
            const detail = e && e.response && e.response.data ? e.response.data.detail : undefined;
            let formatted = "";
            try { formatted = cleanText(formatApiError(detail), 300); } catch (_) { formatted = ""; }
            setError(detail === "invalid_reason_code"
                ? tr("اختر سبب الرفض واكتب ملاحظة لا تقل عن 3 أحرف")
                : formatted || tr("تعذر تنفيذ الإجراء"));
            busyRef.current = false; setBusy(false);
            return;
        }
        busyRef.current = false; setBusy(false);
        if (typeof onDone === "function") onDone();
    };
    return (
        <div data-testid={`reject-form-${id}`}
            className="w-full rounded-2xl border border-[var(--warning)]/50 bg-[var(--warning)]/5 p-3 space-y-2">
            <label className="block text-xs font-arabic font-bold text-[var(--text)]"
                htmlFor={`reject-code-${id}`}>
                {tr("سبب الرفض")} *
            </label>
            <select id={`reject-code-${id}`} data-testid={`reject-code-${id}`}
                value={reasonCode} onChange={(e) => setReasonCode(e.target.value)}
                className="w-full min-h-[48px] rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-arabic-body text-[var(--text)] outline-none focus:border-[var(--primary)] focus-visible:ring-2 focus-visible:ring-[var(--primary)]">
                <option value="">{tr("اختر سبب الرفض")}</option>
                {codes.map((code) => (
                    <option key={code} value={code}>{tr(safeLabel(code))}</option>
                ))}
            </select>
            <label className="block text-xs font-arabic font-bold text-[var(--text)]"
                htmlFor={`reject-note-${id}`}>
                {tr("ملاحظة للبائع")} *
            </label>
            <textarea aria-label={tr("اشرح للبائع ما يجب إصلاحه — سيرى هذه الملاحظة ويمكنه الاستئناف")} id={`reject-note-${id}`} data-testid={`reject-note-${id}`}
                value={note} onChange={(e) => setNote(cleanText(e.target.value, 500))}
                rows={2} maxLength={500}
                placeholder={tr("اشرح للبائع ما يجب إصلاحه — سيرى هذه الملاحظة ويمكنه الاستئناف")}
                className="w-full min-h-[48px] rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-arabic-body text-[var(--text)] outline-none focus:border-[var(--primary)] focus-visible:ring-2 focus-visible:ring-[var(--primary)]" />
            <div className="flex flex-wrap gap-2">
                <button type="button" data-testid={`reject-submit-${id}`}
                    disabled={busy || !valid} aria-busy={busy} onClick={submit}
                    className="min-h-[48px] rounded-full bg-[var(--warning)] text-[var(--on-warning)] px-4 py-2 text-xs font-arabic font-bold disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-[var(--primary)]">
                    {busy ? tr("جاري التحميل...") : tr("تأكيد الرفض")}
                </button>
                <button type="button" disabled={busy}
                    onClick={() => { if (typeof onCancel === "function") onCancel(); }}
                    className="min-h-[48px] rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-xs font-arabic font-bold text-[var(--text)] disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-[var(--primary)]">
                    {tr("إلغاء")}
                </button>
            </div>
            {error && <p className="text-xs font-arabic-body text-[var(--danger)]" role="alert">{error}</p>}
        </div>
    );
}
