import { useEffect, useRef, useState } from "react";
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


// Malformed-payload guards: API rows/props may be null, objects, or
// oversized; nothing below may crash render or leak into a request.
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const safeText = (v, max) => (typeof v === "string" ? v.trim().slice(0, max)
    : typeof v === "number" && Number.isFinite(v) ? String(v).slice(0, max) : "");
const safeId = (v) => safeText(v, 128);
const safeScore = (v) => (typeof v === "number" && Number.isFinite(v)
    ? Math.min(100, Math.max(0, Math.round(v))) : null);
const safeDate = (v) => {
    if (typeof v !== "string" && typeof v !== "number") return null;
    const d = new Date(v); const y = d.getFullYear();
    return Number.isFinite(d.getTime()) && y >= 2000 && y <= 2100 ? d : null;
};
const isFreshStamp = (v, now) => {
    const d = safeDate(v);
    return !!d && d.getTime() <= (typeof now === "number" ? now : Date.now()) + 5 * 60000;
};
const errText = (e, fallback) => {
    try {
        return safeText(typeof formatApiError === "function"
            ? formatApiError(e?.response?.data?.detail) : "", 300) || fallback;
    } catch (_) { return fallback; }
};
function normTips(tips) {
    const seen = new Set(); const out = [];
    for (const t of Array.isArray(tips) ? tips : []) {
        const k = safeText(t, 64);
        if (!k || seen.has(k)) continue;
        seen.add(k); out.push(k);
        if (out.length >= 10) break;
    }
    return out;
}
function normTimeline(report) {
    const rows = isRecord(report) && Array.isArray(report.timeline) ? report.timeline : [];
    const out = [];
    for (const e of rows) {
        if (!isRecord(e)) continue;
        const status = safeText(e.status, 64);
        if (!status) continue;
        out.push({ status, at: safeDate(e.at) ? e.at : "" });
        if (out.length >= 50) break;
    }
    return out;
}
const safeTargetHours = (v) => (typeof v === "number" && Number.isFinite(v)
    && v >= 0 && v <= 8760 ? Math.round(v) : null);

export function useDateFmt() {
    const { lang } = useI18n();
    const locale = lang === "ar" ? "ar-SA" : lang === "fr" ? "fr-FR" : "en-US";
    return (value, withTime = false) => {
        const d = safeDate(value);
        if (!d) return "";
        return withTime === true ? d.toLocaleString(locale) : d.toLocaleDateString(locale);
    };
}

const chip = "inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs font-arabic font-bold";

/** Compact quality chip + tip list for owner surfaces. */
export function QualitySummary({ score: rawScore, grade, tips }) {
    const score = safeScore(rawScore);
    if (score === null) return null;
    const gradeKey = labelKey(QUALITY_GRADE_LABELS,
        safeText(grade, 64) || gradeForScore(score));
    const tipKeys = [...new Set(normTips(tips)
        .map((t) => labelKey(QUALITY_TIP_LABELS, t)).filter(Boolean))];
    const tone = score >= 70 ? "bg-[var(--success)]/15 text-[var(--success)]"
        : score >= 50 ? "bg-[var(--warning)]/15 text-[var(--warning)]"
            : "bg-[var(--danger)]/15 text-[var(--danger)]";
    return (
        <div data-testid="quality-summary">
            <span className={`${chip} ${tone}`}>
                <Gauge className="w-3.5 h-3.5" />
                {tr("جودة الإعلان")}: <span className="font-latin">{score}/100</span>
                {gradeKey ? ` — ${tr(gradeKey)}` : ""}
            </span>
            {tipKeys.length > 0 && (
                <ul className="mt-1.5 space-y-0.5 text-xs font-arabic-body text-[var(--text-muted)]">
                    {tipKeys.map((k) => <li key={k}>• {tr(k)}</li>)}
                </ul>
            )}
        </div>
    );
}

/** Buyer-facing freshness badge; renders only with a fresh stamp. */
export function ConfirmedAvailableBadge({ at, className = "" }) {
    const fmt = useDateFmt();
    if (!isFreshStamp(at)) return null;
    return (
        <span data-testid="confirmed-available-badge"
            className={`${chip} bg-[var(--success)]/15 text-[var(--success)] ${safeText(className, 200)}`}>
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            {tr("أكّد البائع التوفر")} · {fmt(at)}
        </span>
    );
}

/** Rejection reason + appeal state/form for one own listing. */
export function AppealBlock({ listing, onDone, autoOpen = false }) {
    const fmt = useDateFmt();
    const lid = isRecord(listing) ? safeId(listing.id) : "";
    const [open, setOpen] = useState(false);
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [sent, setSent] = useState(false);
    const busyRef = useRef(false);
    useEffect(() => {
        setOpen(autoOpen === true); setMessage(""); setError(""); setSent(false);
    }, [lid, autoOpen]);
    const removed = !isRejectedListing(listing)
        && listing && listing.status === "deleted";
    if (!lid || (!isRejectedListing(listing) && !removed)) return null;
    const reasonKey = labelKey(REJECTION_REASON_LABELS, safeText(listing.rejection_reason_code, 64));
    const appealKey = labelKey(APPEAL_STATUS_LABELS,
        sent ? "pending" : safeText(listing.appeal_status, 64));
    const denyKey = labelKey(APPEAL_DENY_LABELS, safeText(listing.appeal_decision_reason_code, 64));
    const reasonNote = safeText(listing.rejection_reason_note, 1000);
    const decisionNote = safeText(listing.appeal_decision_note, 1000);
    const rejectedAt = fmt(listing.rejected_at);
    const submit = async () => {
        if (busyRef.current) return;
        if (message.trim().length < 10) {
            setError(tr("اكتب شرحًا للاستئناف لا يقل عن 10 أحرف"));
            return;
        }
        busyRef.current = true;
        setBusy(true); setError("");
        try {
            await api.post(`/listings/${encodeURIComponent(lid)}/appeal`,
                { message: message.trim().slice(0, 1000) });
            setSent(true); setOpen(false);
            if (typeof onDone === "function") onDone();
        } catch (e) {
            setError(errText(e, tr("تعذر إرسال الاستئناف")));
        } finally { busyRef.current = false; setBusy(false); }
    };
    return (
        <div data-testid={`appeal-block-${lid}`}
            className="rounded-2xl border border-[var(--danger)]/40 bg-[var(--danger)]/5 p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
                <span className={`${chip} bg-[var(--danger)]/15 text-[var(--danger)]`}>
                    <TriangleAlert className="w-3.5 h-3.5" />{removed ? tr("أُزيل الإعلان") : tr("مرفوض")}
                </span>
                {reasonKey && <span className="text-xs font-arabic font-bold text-[var(--text)]">{tr("سبب الرفض")}: {tr(reasonKey)}</span>}
                {rejectedAt && <span className="text-xs text-[var(--text-muted)] font-arabic-body">{rejectedAt}</span>}
            </div>
            {reasonNote && (
                <p className="text-xs font-arabic-body text-[var(--text)]">{reasonNote}</p>
            )}
            {appealKey && (
                <p className="text-xs font-arabic font-bold text-[var(--primary-text)]" data-testid={`appeal-status-${lid}`}>
                    {tr(appealKey)}
                    {denyKey ? ` — ${tr(denyKey)}` : ""}
                </p>
            )}
            {decisionNote && (
                <p className="text-xs font-arabic-body text-[var(--text-muted)]">{decisionNote}</p>
            )}
            {isAppealable(listing) && !sent && !open && (
                <button type="button" data-testid={`appeal-open-${lid}`}
                    onClick={() => setOpen(true)}
                    className="rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-2 min-h-[48px] text-xs font-arabic font-bold">
                    {removed ? tr("استئناف قرار الإزالة") : tr("استئناف قرار الرفض")}
                </button>
            )}
            {open && (
                <div className="space-y-2">
                    <label className="block text-xs font-arabic font-bold text-[var(--text)]" htmlFor={`appeal-msg-${lid}`}>
                        {tr("اشرح لماذا يجب إعادة مراجعة إعلانك")}
                    </label>
                    <textarea id={`appeal-msg-${lid}`} data-testid={`appeal-message-${lid}`}
                        value={message} onChange={(e) => setMessage(String(e.target.value || "").slice(0, 1000))}
                        rows={3} maxLength={1000}
                        className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-arabic-body text-[var(--text)] outline-none focus:border-[var(--primary)]" />
                    <div className="flex flex-wrap items-center gap-2">
                        <button type="button" data-testid={`appeal-submit-${lid}`}
                            disabled={busy || message.trim().length < 10} onClick={submit}
                            className="rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-2 min-h-[48px] text-xs font-arabic font-bold disabled:opacity-50">
                            {busy ? tr("جاري التحميل...") : tr("إرسال الاستئناف")}
                        </button>
                        <button type="button" onClick={() => setOpen(false)}
                            className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 min-h-[48px] text-xs font-arabic font-bold text-[var(--text)]">
                            {tr("إلغاء")}
                        </button>
                        <span className="text-xs font-latin text-[var(--text-muted)]">{message.trim().length}/1000</span>
                    </div>
                    <p className="text-xs font-arabic-body text-[var(--text-muted)]">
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
    const itemId = isRecord(item) ? safeId(item.id) : "";
    const [busy, setBusy] = useState("");
    const [error, setError] = useState("");
    const [done, setDone] = useState("");
    const busyRef = useRef(false);
    useEffect(() => { setError(""); setDone(""); }, [itemId]);
    if (!itemId) return null;
    const reasonKey = labelKey(RECONFIRM_REASON_LABELS, safeText(item.reason, 64));
    const lastConfirmed = fmt(item.last_confirmed_at);
    const expiresAt = fmt(item.expires_at);
    const graceEnds = fmt(item.grace_ends_at);
    const act = async (action) => {
        if (busyRef.current) return;
        if (action !== "still_available" && action !== "sold") return;
        busyRef.current = true;
        try {
            if (action === "sold"
                && !await confirmDialog(tr("تعليم هذا الإعلان كمباع؟ سيختفي من نتائج البحث."))) return;
            setBusy(action); setError("");
            await api.post(`/listings/${encodeURIComponent(itemId)}/reconfirm`, { action });
            setDone(action);
            if (typeof onDone === "function") onDone(itemId, action);
        } catch (e) {
            setError(errText(e, tr("تعذر تنفيذ الإجراء")));
        } finally { busyRef.current = false; setBusy(""); }
    };
    if (done) {
        return (
            <p data-testid={`reconfirm-done-${itemId}`}
                className="text-xs font-arabic font-bold text-[var(--success)]">
                {done === "sold" ? tr("تم تعليمه كمباع") : tr("تم تأكيد التوفر — شكرًا لك")}
            </p>
        );
    }
    return (
        <div data-testid={`reconfirm-prompt-${itemId}`}
            className="rounded-2xl border border-[var(--warning)]/50 bg-[var(--warning)]/5 p-3 space-y-2">
            <p className="text-xs font-arabic font-bold text-[var(--text)] flex items-center gap-1.5">
                <Clock className="w-4 h-4 text-[var(--warning)] shrink-0" />
                {tr("هل ما زال هذا الإعلان متاحًا؟")}
                {reasonKey ? <span className="font-arabic-body font-normal text-[var(--text-muted)]">({tr(reasonKey)})</span> : null}
            </p>
            <p className="text-xs font-arabic-body text-[var(--text-muted)]">
                {lastConfirmed ? `${tr("آخر تأكيد")}: ${lastConfirmed}` : ""}
                {expiresAt ? ` · ${tr("ينتهي في")} ${expiresAt}` : ""}
                {graceEnds ? ` · ${tr("أجب قبل")} ${graceEnds} ${tr("وإلا انتهى الإعلان تلقائيًا")}` : ""}
            </p>
            <div className="flex flex-wrap gap-2">
                <button type="button" data-testid={`reconfirm-available-${itemId}`}
                    disabled={!!busy} onClick={() => act("still_available")}
                    className="rounded-xl bg-[var(--success)] text-[var(--on-success)] px-3 py-2 min-h-[48px] text-xs font-arabic font-bold disabled:opacity-50">
                    {tr("ما زال متاحًا")}
                </button>
                <button type="button" data-testid={`reconfirm-sold-${itemId}`}
                    disabled={!!busy} onClick={() => act("sold")}
                    className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 min-h-[48px] text-xs font-arabic font-bold text-[var(--text)] disabled:opacity-50">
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
    const reportId = isRecord(report) ? safeId(report.id) : "";
    let sla = null;
    try { sla = isRecord(report) ? reportSlaState(report) : null; } catch (_) { sla = null; }
    if (!isRecord(sla)) sla = null;
    const targetHours = sla ? safeTargetHours(sla.targetHours) : null;
    const dueAt = sla && safeDate(sla.dueAt) ? sla.dueAt : "";
    const entries = normTimeline(report);
    return (
        <div data-testid={`report-timeline-${reportId}`} className="space-y-2">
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
            {sla && (targetHours != null || dueAt) && (
                <p className="text-xs font-arabic-body text-[var(--text-muted)] flex flex-wrap items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 shrink-0" />
                    {targetHours != null ? `${tr("الهدف الزمني للمراجعة")}: ${targetHours} ${tr("ساعة")}` : ""}
                    {dueAt ? ` · ${tr("الموعد المستهدف")}: ${fmt(dueAt, true)}` : ""}
                    {sla.overdue === true && (
                        <span className={`${chip} bg-[var(--danger)]/15 text-[var(--danger)]`} data-testid={`report-overdue-${reportId}`}>
                            {tr("تجاوز الموعد المستهدف")}
                        </span>
                    )}
                </p>
            )}
        </div>
    );
}
