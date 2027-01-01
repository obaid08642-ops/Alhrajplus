import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Icon } from "../components/ui";
import api, { formatApiError } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import SessionUnknownCard from "@/components/account/SessionUnknownCard";
import { useCountry } from "@/contexts/CountryContext";
import { tr } from "@/contexts/I18nContext";
import { ReportTimeline, useDateFmt } from "@/components/seller/SellerOpsBits";
import {
    REPORT_CATEGORY_LABELS, REPORT_SEVERITY_LABELS, labelKey,
} from "@/lib/sellerOps";
import {
    reportReasonLabelKey, reportStatusLabelKey, reportOutcomeLabelKey,
    isReportTerminalStatus, cleanReportContext, reportContextPreview,
} from "@/lib/reportReasons";

// Batch 3 slice B: closed report loop for the reporter
// (GET /reports/mine) — public status timeline, SLA target and
// overdue flag. The payload carries no reported-user or admin
// identity, and neither does this page.

const PAGE = 50;
const MAX_ROWS = 500;

const BAD_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/gu;
const field = (o, k) => { try { return o == null ? undefined : o[k]; } catch (_) { return undefined; } };
const cleanText = (v, max) => {
    const s = typeof v === "string" ? v
        : typeof v === "number" && Number.isFinite(v) ? String(v) : "";
    return s.replace(BAD_CHARS, "").slice(0, max);
};
const safeId = (v) => {
    if (typeof v === "number") return Number.isSafeInteger(v) && v > 0 ? v : null;
    if (typeof v !== "string") return null;
    const s = v.trim();
    return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(s)
        && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : null;
};
const safeCountry = (v) => (typeof v === "string" && /^[A-Za-z]{2}$/.test(v.trim())
    ? v.trim().toUpperCase() : "");
const errorText = (e, fallback) => {
    const detail = field(field(field(e, "response"), "data"), "detail");
    return cleanText(detail, 500).trim() || fallback;
};
const shallowClean = (row) => {
    let copy;
    try { copy = { ...row }; } catch (_) { return null; }
    for (const k of Object.keys(copy)) {
        const v = copy[k];
        if (typeof v === "string") copy[k] = cleanText(v, 5000);
        else if (Array.isArray(v)) { try { copy[k] = v.slice(0, 50); } catch (_) { copy[k] = []; } }
    }
    return copy;
};
const cleanRows = (items, cleanOne, max) => {
    if (!Array.isArray(items)) return [];
    const out = []; const seen = new Set();
    let list; try { list = items.slice(0, max * 2); } catch (_) { return []; }
    for (const item of list) {
        if (out.length >= max) break;
        let row = null;
        try { row = cleanOne(item); } catch (_) { row = null; }
        if (!row || seen.has(String(row.id))) continue;
        seen.add(String(row.id)); out.push(row);
    }
    return out;
};

const cleanReport = (r) => {
    if (!r || typeof r !== "object" || Array.isArray(r)) return null;
    const id = safeId(field(r, "id"));
    if (id == null) return null;
    const copy = shallowClean(r);
    if (!copy) return null;
    return { ...copy, id,
        status: cleanText(field(r, "status"), 64),
        category: cleanText(field(r, "category"), 64),
        severity: cleanText(field(r, "severity"), 64),
        outcome_code: cleanText(field(r, "outcome_code"), 64),
        outcome: cleanText(field(r, "outcome"), 64),
        reason: cleanText(field(r, "reason"), 2000),
        details: cleanText(field(r, "details"), 2000),
        context_snapshot: cleanReportContext(field(r, "context_snapshot")),
        target_type: cleanText(field(r, "target_type"), 32),
        target_id: safeId(field(r, "target_id")),
        created_at: cleanText(field(r, "created_at"), 64),
        listing_id: safeId(field(r, "listing_id")) || (cleanText(field(r, "target_type"), 32) === "listing" ? safeId(field(r, "target_id")) : null) };
};
const strictTotal = (v, fallback) => {
    const n = typeof v === "number" ? v
        : typeof v === "string" && /^\d{1,15}$/.test(v.trim()) ? Number(v.trim()) : NaN;
    return Number.isFinite(n) && n >= 0 ? Math.min(1000000000, Math.floor(n)) : fallback;
};
const chip = "inline-flex items-center rounded-full px-2 py-0.5 text-[12px] font-arabic font-bold";

export default function MyReportsPage() {
    const { user, loading, sessionState } = useAuth();
    const { country } = useCountry();
    const nav = useNavigate();
    const fmt = useDateFmt();
    const [rows, setRows] = useState([]);
    const [total, setTotal] = useState(0);
    const [busy, setBusy] = useState(true);
    const [error, setError] = useState("");

    useEffect(() => {
        if (!loading && !user && sessionState === "guest") nav(`/login?returnTo=${encodeURIComponent("/my-reports")}`, { replace: true });
    }, [loading, user, sessionState, nav]);

    const seqRef = useRef(0);
    const load = useCallback(async (offset = 0) => {
        if (!user) return;
        const off = typeof offset === "number" && Number.isSafeInteger(offset) && offset > 0
            ? Math.min(offset, MAX_ROWS) : 0;
        const seq = ++seqRef.current;
        setBusy(true); setError("");
        try {
            const cc = safeCountry(country);
            const { data } = await api.get("/reports/mine", {
                params: { ...(cc ? { country_code: cc } : {}), limit: PAGE, offset: off },
            });
            if (seqRef.current !== seq) return; // stale page/country
            const items = cleanRows(field(data, "items"), cleanReport, PAGE);
            setRows((prev) => {
                if (!off) return items;
                const seen = new Set(prev.map((p) => String(p.id)));
                return [...prev, ...items.filter((i) => !seen.has(String(i.id)))]
                    .slice(0, MAX_ROWS);
            });
            setTotal(strictTotal(field(data, "total"), items.length));
        } catch (e) {
            if (seqRef.current === seq) {
                let msg = "";
                try { msg = cleanText(formatApiError(field(field(field(e, "response"), "data"), "detail")), 500).trim(); } catch (_) { msg = ""; }
                setError(msg || tr("تعذر تحميل البيانات"));
            }
        } finally { if (seqRef.current === seq) setBusy(false); }
    }, [user, country]);
    useEffect(() => { load(0); }, [load]);

    if (!user && sessionState === "unknown") return <SessionUnknownCard />;

    return (
        <main className="max-w-3xl mx-auto px-3 sm:px-6 py-5 pb-6" data-testid="my-reports">
            <div className="flex items-center justify-between gap-3 mb-5">
                <div className="flex items-center gap-3 min-w-0">
                    <div className="w-11 h-11 rounded-2xl bg-[var(--primary)]/12 text-[var(--primary-text)] flex items-center justify-center shrink-0">
                        <Icon name="flag" className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                        <h1 className="font-arabic font-black text-xl sm:text-2xl text-[var(--text)] truncate">{tr("بلاغاتي")}</h1>
                        <p className="text-xs text-[var(--text-muted)] font-arabic-body">
                            {tr("تابع حالة كل بلاغ وموعد مراجعته المستهدف")} · {safeCountry(country)}
                        </p>
                    </div>
                </div>
                <button type="button" onClick={() => load(0)} disabled={busy} aria-label={tr("تحديث")}
                    className="p-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] disabled:opacity-50">
                    <Icon name="refresh" className={`w-4 h-4 ${busy ? "animate-spin" : ""}`} />
                </button>
            </div>

            {error && (
                <div className="mb-4 rounded-2xl border border-[var(--danger)]/40 bg-[var(--danger)]/5 text-[var(--danger)] p-4 text-sm font-arabic-body flex justify-between gap-3" role="alert">
                    <span>{error}</span>
                    <button type="button" onClick={() => load(0)} className="underline font-bold shrink-0">{tr("إعادة المحاولة")}</button>
                </div>
            )}

            {busy && rows.length === 0 ? (
                <div className="py-20 text-center text-[var(--text-muted)] font-arabic-body">{tr("جاري التحميل...")}</div>
            ) : rows.length === 0 && !error ? (
                <div className="py-20 text-center rounded-3xl border border-dashed border-[var(--border)] bg-[var(--surface)]">
                    <Icon name="flag" className="w-10 h-10 mx-auto mb-3 text-[var(--text-muted)]" />
                    <p className="font-arabic font-bold text-[var(--text)]">{tr("لا بلاغات بعد")}</p>
                    <p className="text-xs font-arabic-body text-[var(--text-muted)] mt-1">
                        {tr("عند الإبلاغ عن إعلان أو مستخدم ستظهر حالة البلاغ هنا خطوة بخطوة.")}
                    </p>
                </div>
            ) : (
                <div className="space-y-3">
                    {rows.map((r) => {
                        const statusKey = reportStatusLabelKey(r.status);
                        const categoryKey = labelKey(REPORT_CATEGORY_LABELS, r.category);
                        const severityKey = labelKey(REPORT_SEVERITY_LABELS, r.severity);
                        const outcomeKey = reportOutcomeLabelKey(r);
                        const reasonKey = reportReasonLabelKey(r.reason);
                        const terminal = isReportTerminalStatus(r.status);
                        return (
                            <article key={r.id} data-testid={`my-report-${r.id}`}
                                className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className={`${chip} ${terminal ? "bg-[var(--success)]/15 text-[var(--success)]" : "bg-[var(--warning)]/15 text-[var(--warning)]"}`}>
                                        {statusKey ? tr(statusKey) : tr("تم الاستلام")}
                                    </span>
                                    {categoryKey && <span className={`${chip} bg-[var(--primary)]/12 text-[var(--primary-text)]`}>{tr(categoryKey)}</span>}
                                    {severityKey && (
                                        <span className={`${chip} bg-[var(--surface-elevated)] text-[var(--text-muted)]`}>
                                            {tr("الخطورة")}: {tr(severityKey)}
                                        </span>
                                    )}
                                    <span className="text-[12px] text-[var(--text-muted)] font-arabic-body ms-auto">{fmt(r.created_at, true)}</span>
                                </div>
                                {reasonKey && (
                                    <p className="text-sm font-arabic-body text-[var(--text)]">
                                        <span className="font-arabic font-bold">{tr("السبب")}: </span>{tr(reasonKey)}
                                        {r.details ? ` — ${r.details}` : ""}
                                    </p>
                                )}
                                {reportContextPreview(r.context_snapshot) && (
                                    <div data-testid={`my-report-context-${r.id}`}
                                        className="rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-2">
                                        <p className="text-xs font-arabic font-bold text-[var(--text)]">
                                            {tr("لقطة سياق البلاغ")}
                                        </p>
                                        <p className="text-xs font-arabic-body text-[var(--text-muted)] mt-1 whitespace-pre-wrap break-words">
                                            {reportContextPreview(r.context_snapshot)}
                                        </p>
                                    </div>
                                )}
                                {outcomeKey && (
                                    <p className="text-xs font-arabic font-bold text-[var(--text)]">
                                        {tr("النتيجة")}: {tr(outcomeKey)}
                                    </p>
                                )}
                                <ReportTimeline report={r} />
                                {r.listing_id && (
                                    <Link to={`/listing/${encodeURIComponent(r.listing_id)}`}
                                        className="inline-block text-xs font-arabic font-bold text-[var(--primary-text)] hover:underline">
                                        {tr("فتح الإعلان")}
                                    </Link>
                                )}
                            </article>
                        );
                    })}
                    {rows.length < total && (
                        <button type="button" disabled={busy} onClick={() => load(rows.length)}
                            className="w-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] py-3 text-sm font-arabic font-bold text-[var(--text)] disabled:opacity-50">
                            {busy ? tr("جاري التحميل...") : tr("عرض المزيد")}
                        </button>
                    )}
                </div>
            )}
        </main>
    );
}
