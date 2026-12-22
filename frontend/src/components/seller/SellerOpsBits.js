import { useState } from "react";
import { CheckCircle2, Clock, Gauge, TriangleAlert } from "lucide-react";
import api, { formatApiError } from "@/lib/api";
import { useI18n, tr } from "@/contexts/I18nContext";
import {
    APPEAL_DENY_LABELS, APPEAL_STATUS_LABELS, QUALITY_GRADE_LABELS,
    QUALITY_TIP_LABELS, RECONFIRM_REASON_LABELS, REJECTION_REASON_LABELS,
    REPORT_STATUS_LABELS, gradeForScore, isAppealable, isRejectedListing,
    labelKey, reportSlaState,
} from "@/lib/sellerOps";
import { confirmDialog, promptDialog } from "@/lib/appDialog";

// Batch 3 slice B shared seller-ops pieces: quality summary, rejection
// reason + appeal form, still-available reconfirm prompt, confirmed-
// available badge and the reporter timeline/SLA. Used by the seller
// dashboard, my-listings and my-reports so the three never diverge.

export function useDateFmt() {
    const { lang } = useI18n();
    const locale = lang === "ar" ? "ar-SA" : lang === "fr" ? "fr-FR" : "en-US";
    return (value, withTime = false) => {
        if (!value) return "";
        const d = new Date(value);
        if (!Number.isFinite(d.getTime())) return "";
        return withTime ? d.toLocaleString(locale) : d.toLocaleDateString(locale);
    };
}

const chip = "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-arabic font-bold";

/** Compact quality chip + tip list for owner surfaces. */
export function QualitySummary({ score, grade, tips }) {
    if (typeof score !== "number" || !Number.isFinite(score)) return null;
    const gradeKey = labelKey(QUALITY_GRADE_LABELS, grade || gradeForScore(score));
    const tipKeys = (Array.isArray(tips) ? tips : [])
        .map((t) => labelKey(QUALITY_TIP_LABELS, t)).filter(Boolean);
    const tone = score >= 70 ? "bg-[var(--success)]/15 text-[var(--success)]"
        : score >= 50 ? "bg-[var(--warning)]/15 text-[var(--warning)]"
            : "bg-[var(--danger)]/15 text-[var(--danger)]";
    return (
        <div data-testid="quality-summary">
            <span className={`${chip} ${tone}`}>
                <Gauge className="w-3 h-3" />
                {tr("جودة الإعلان")}: <span className="font-latin">{score}/100</span>
                {gradeKey ? ` — ${tr(gradeKey)}` : ""}
            </span>
            {tipKeys.length > 0 && (
                <ul className="mt-1.5 space-y-0.5 text-[11px] font-arabic-body text-[var(--text-muted)]">
                    {tipKeys.map((k) => <li key={k}>• {tr(k)}</li>)}
                </ul>
            )}
        </div>
    );
}

/** Buyer-facing freshness badge; renders only with a fresh stamp. */
export function ConfirmedAvailableBadge({ at, className = "" }) {
    const fmt = useDateFmt();
    if (!at) return null;
    return (
        <span data-testid="confirmed-available-badge"
            className={`${chip} bg-[var(--success)]/15 text-[var(--success)] ${className}`}>
            <CheckCircle2 className="w-3 h-3 shrink-0" />
            {tr("أكّد البائع التوفر")} · {fmt(at)}
        </span>
    );
}

/** Rejection reason + appeal state/form for one own listing. */
export function AppealBlock({ listing, onDone }) {
    const fmt = useDateFmt();
    const [open, setOpen] = useState(false);
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [sent, setSent] = useState(false);
    if (!isRejectedListing(listing)) return null;
    const reasonKey = labelKey(REJECTION_REASON_LABELS, listing.rejection_reason_code);
    const appealKey = labelKey(APPEAL_STATUS_LABELS,
        sent ? "pending" : listing.appeal_status);
    const denyKey = labelKey(APPEAL_DENY_LABELS, listing.appeal_decision_reason_code);
    const submit = async () => {
        if (message.trim().length < 10) {
            setError(tr("اكتب شرحًا للاستئناف لا يقل عن 10 أحرف"));
            return;
        }
        setBusy(true); setError("");
        try {
            await api.post(`/listings/${listing.id}/appeal`, { message: message.trim() });
            setSent(true); setOpen(false);
            onDone?.();
        } catch (e) {
            setError(formatApiError(e.response?.data?.detail) || tr("تعذر إرسال الاستئناف"));
        } finally { setBusy(false); }
    };
    return (
        <div data-testid={`appeal-block-${listing.id}`}
            className="rounded-2xl border border-[var(--danger)]/40 bg-[var(--danger)]/5 p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
                <span className={`${chip} bg-[var(--danger)]/15 text-[var(--danger)]`}>
                    <TriangleAlert className="w-3 h-3" />{tr("مرفوض")}
                </span>
                {reasonKey && <span className="text-xs font-arabic font-bold text-[var(--text)]">{tr("سبب الرفض")}: {tr(reasonKey)}</span>}
                {listing.rejected_at && <span className="text-[11px] text-[var(--text-muted)] font-arabic-body">{fmt(listing.rejected_at)}</span>}
            </div>
            {listing.rejection_reason_note && (
                <p className="text-xs font-arabic-body text-[var(--text)]">{listing.rejection_reason_note}</p>
            )}
            {appealKey && (
                <p className="text-xs font-arabic font-bold text-[var(--primary)]" data-testid={`appeal-status-${listing.id}`}>
                    {tr(appealKey)}
                    {denyKey ? ` — ${tr(denyKey)}` : ""}
                </p>
            )}
            {listing.appeal_decision_note && (
                <p className="text-xs font-arabic-body text-[var(--text-muted)]">{listing.appeal_decision_note}</p>
            )}
            {isAppealable(listing) && !sent && !open && (
                <button type="button" data-testid={`appeal-open-${listing.id}`}
                    onClick={() => setOpen(true)}
                    className="rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-2 text-xs font-arabic font-bold">
                    {tr("استئناف قرار الرفض")}
                </button>
            )}
            {open && (
                <div className="space-y-2">
                    <label className="block text-xs font-arabic font-bold text-[var(--text)]" htmlFor={`appeal-msg-${listing.id}`}>
                        {tr("اشرح لماذا يجب إعادة مراجعة إعلانك")}
                    </label>
                    <textarea id={`appeal-msg-${listing.id}`} data-testid={`appeal-message-${listing.id}`}
                        value={message} onChange={(e) => setMessage(e.target.value)}
                        rows={3} maxLength={1000}
                        className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-arabic-body text-[var(--text)] outline-none focus:border-[var(--primary)]" />
                    <div className="flex flex-wrap items-center gap-2">
                        <button type="button" data-testid={`appeal-submit-${listing.id}`}
                            disabled={busy || message.trim().length < 10} onClick={submit}
                            className="rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-2 text-xs font-arabic font-bold disabled:opacity-50">
                            {busy ? tr("جاري التحميل...") : tr("إرسال الاستئناف")}
                        </button>
                        <button type="button" onClick={() => setOpen(false)}
                            className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs font-arabic font-bold text-[var(--text)]">
                            {tr("إلغاء")}
                        </button>
                        <span className="text-[11px] font-latin text-[var(--text-muted)]">{message.trim().length}/1000</span>
                    </div>
                    <p className="text-[11px] font-arabic-body text-[var(--text-muted)]">
                        {tr("الاستئناف مرة واحدة لكل رفض، ويبقى الإعلان مخفيًا حتى إعادة المراجعة.")}
                    </p>
                </div>
            )}
            {error && <p className="text-xs font-arabic-body text-[var(--danger)]" role="alert">{error}</p>}
        </div>
    );
}

/** Still-available prompt for one due listing (dashboard/my-listings). */
export function ReconfirmPrompt({ item, onDone }) {
    const fmt = useDateFmt();
    const [busy, setBusy] = useState("");
    const [error, setError] = useState("");
    const [done, setDone] = useState("");
    if (!item?.id) return null;
    const reasonKey = labelKey(RECONFIRM_REASON_LABELS, item.reason);
    const act = async (action) => {
        if (action === "sold"
            && !await confirmDialog(tr("تعليم هذا الإعلان كمباع؟ سيختفي من نتائج البحث."))) return;
        setBusy(action); setError("");
        try {
            await api.post(`/listings/${item.id}/reconfirm`, { action });
            setDone(action);
            onDone?.(item.id, action);
        } catch (e) {
            setError(formatApiError(e.response?.data?.detail) || tr("تعذر تنفيذ الإجراء"));
        } finally { setBusy(""); }
    };
    if (done) {
        return (
            <p data-testid={`reconfirm-done-${item.id}`}
                className="text-xs font-arabic font-bold text-[var(--success)]">
                {done === "sold" ? tr("تم تعليمه كمباع") : tr("تم تأكيد التوفر — شكرًا لك")}
            </p>
        );
    }
    return (
        <div data-testid={`reconfirm-prompt-${item.id}`}
            className="rounded-2xl border border-[var(--warning)]/50 bg-[var(--warning)]/5 p-3 space-y-2">
            <p className="text-xs font-arabic font-bold text-[var(--text)] flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-[var(--warning)] shrink-0" />
                {tr("هل ما زال هذا الإعلان متاحًا؟")}
                {reasonKey ? <span className="font-arabic-body font-normal text-[var(--text-muted)]">({tr(reasonKey)})</span> : null}
            </p>
            <p className="text-[11px] font-arabic-body text-[var(--text-muted)]">
                {item.last_confirmed_at ? `${tr("آخر تأكيد")}: ${fmt(item.last_confirmed_at)}` : ""}
                {item.expires_at ? ` · ${tr("ينتهي في")} ${fmt(item.expires_at)}` : ""}
                {item.grace_ends_at ? ` · ${tr("أجب قبل")} ${fmt(item.grace_ends_at)} ${tr("وإلا انتهى الإعلان تلقائيًا")}` : ""}
            </p>
            <div className="flex flex-wrap gap-2">
                <button type="button" data-testid={`reconfirm-available-${item.id}`}
                    disabled={!!busy} onClick={() => act("still_available")}
                    className="rounded-xl bg-[var(--success)] text-white px-3 py-2 text-xs font-arabic font-bold disabled:opacity-50">
                    {tr("ما زال متاحًا")}
                </button>
                <button type="button" data-testid={`reconfirm-sold-${item.id}`}
                    disabled={!!busy} onClick={() => act("sold")}
                    className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs font-arabic font-bold text-[var(--text)] disabled:opacity-50">
                    {tr("تم البيع")}
                </button>
            </div>
            {error && <p className="text-xs font-arabic-body text-[var(--danger)]" role="alert">{error}</p>}
        </div>
    );
}

/** Reporter-facing status timeline + SLA line. */
export function ReportTimeline({ report }) {
    const fmt = useDateFmt();
    const sla = reportSlaState(report);
    const entries = Array.isArray(report?.timeline) ? report.timeline : [];
    return (
        <div data-testid={`report-timeline-${report?.id}`} className="space-y-2">
            {entries.length > 0 && (
                <ol className="space-y-1.5">
                    {entries.map((e, i) => {
                        const k = labelKey(REPORT_STATUS_LABELS, e.status);
                        return (
                            <li key={`${e.status}-${i}`} className="flex items-center gap-2 text-xs font-arabic-body">
                                <span className={`w-2 h-2 rounded-full shrink-0 ${i === entries.length - 1 ? "bg-[var(--primary)]" : "bg-[var(--border)]"}`} />
                                <span className="font-arabic font-bold text-[var(--text)]">{k ? tr(k) : e.status}</span>
                                <span className="text-[var(--text-muted)]">{fmt(e.at, true)}</span>
                            </li>
                        );
                    })}
                </ol>
            )}
            {sla && (sla.targetHours != null || sla.dueAt) && (
                <p className="text-[11px] font-arabic-body text-[var(--text-muted)] flex flex-wrap items-center gap-1.5">
                    <Clock className="w-3 h-3 shrink-0" />
                    {sla.targetHours != null ? `${tr("الهدف الزمني للمراجعة")}: ${sla.targetHours} ${tr("ساعة")}` : ""}
                    {sla.dueAt ? ` · ${tr("الموعد المستهدف")}: ${fmt(sla.dueAt, true)}` : ""}
                    {sla.overdue && (
                        <span className={`${chip} bg-[var(--danger)]/15 text-[var(--danger)]`} data-testid={`report-overdue-${report.id}`}>
                            {tr("تجاوز الموعد المستهدف")}
                        </span>
                    )}
                </p>
            )}
        </div>
    );
}
