import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { useDateFmt } from "@/components/seller/SellerOpsBits";
import Pagination from "@/components/admin/Pagination";

// Admin seriousness-appeal queue (was API-only): list by status and
// the panel's country filter, paginated with the server total, and
// accept/reject with an optional decision note. An accepted appeal
// excludes the event from the user's seriousness score; the event
// and the appeal both stay on record (backend contract).

const PAGE_SIZE = 50;
const STATUSES = [
    ["pending", "بانتظار المراجعة"], // i18n-data: tr() key
    ["accepted", "مقبول"], // i18n-data: tr() key
    ["rejected", "مرفوض"], // i18n-data: tr() key
    ["all", "الكل"], // i18n-data: tr() key
];
const STATUS_LABELS = Object.fromEntries(STATUSES);

function DecisionForm({ appeal, onDone }) {
    const [note, setNote] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const decide = async (decision) => {
        setBusy(true); setError("");
        try {
            await api.put(`/admin/seriousness-appeals/${appeal.id}`, {
                decision, note: note.trim() || undefined,
            });
            onDone?.();
        } catch (e) {
            setError(formatApiError(e.response?.data?.detail)
                || tr("تعذر تنفيذ الإجراء"));
        } finally { setBusy(false); }
    };
    return (
        <div className="flex flex-wrap items-center gap-2">
            <input value={note} onChange={(e) => setNote(e.target.value)}
                maxLength={500} placeholder={tr("ملاحظة القرار")}
                aria-label={tr("ملاحظة القرار")}
                data-testid={`seriousness-note-${appeal.id}`}
                className="flex-1 min-w-0 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-arabic-body text-[var(--text)] outline-none focus:border-[var(--primary)]" />
            <button type="button" disabled={busy}
                data-testid={`seriousness-accept-${appeal.id}`}
                onClick={() => decide("accepted")}
                className="rounded-full bg-[var(--success)] text-white px-3 py-1.5 text-xs font-arabic font-bold disabled:opacity-50">
                {tr("قبول الاعتراض")}
            </button>
            <button type="button" disabled={busy}
                data-testid={`seriousness-reject-${appeal.id}`}
                onClick={() => decide("rejected")}
                className="rounded-full bg-[var(--danger)] text-white px-3 py-1.5 text-xs font-arabic font-bold disabled:opacity-50">
                {tr("رفض الاعتراض")}
            </button>
            {error && <p className="w-full text-xs font-arabic-body text-[var(--danger)]" role="alert">{error}</p>}
        </div>
    );
}

function StakeDisputesSection({ country = "ALL" }) {
    const [items, setItems] = useState([]);
    const [busy, setBusy] = useState("");
    const [error, setError] = useState("");
    const reload = useCallback(() => {
        const params = { limit: PAGE_SIZE, offset: 0 };
        if (country && country !== "ALL") params.country_code = country;
        api.get("/admin/meetup-stake-disputes", { params })
            .then(({ data }) => setItems(
                Array.isArray(data?.items) ? data.items : []))
            .catch(() => setItems([]));
    }, [country]);
    useEffect(() => { reload(); }, [reload]);
    const decide = async (row, decision) => {
        setBusy(row.viewing_id); setError("");
        try {
            await api.put(
                `/admin/meetup-stake-disputes/${row.viewing_id}`,
                { decision });
            reload();
        } catch (e) {
            // Inline error like DecisionForm above; browser-dialog alert was the
            // only browser-dialog error left on web (blocks the page,
            // unstyled, not announced consistently).
            setError(formatApiError(e.response?.data?.detail)
                || tr("تعذر تنفيذ الإجراء"));
        } finally { setBusy(""); }
    };
    return (
        <div className="space-y-2 pt-4" data-testid="admin-stake-disputes">
            <h3 className="font-arabic font-black text-sm text-[var(--text)]">
                {tr("اعتراضات رهان الجدية")} ({items.length})
            </h3>
            {error && <p className="text-xs font-arabic-body text-[var(--danger)]" role="alert">{error}</p>}
            {items.length === 0 ? (
                <div className="bg-[var(--surface)] rounded-2xl p-6 text-center border border-[var(--border)] text-[var(--text-muted)] font-arabic-body">
                    {tr("لا توجد اعتراضات")}
                </div>
            ) : items.map((row) => (
                <div key={row.viewing_id}
                    data-testid={`stake-dispute-${row.viewing_id}`}
                    className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4 space-y-2">
                    <div className="text-sm font-arabic-body text-[var(--text)]">
                        <b>{row.listing_title || row.listing_id}</b>
                        {" · "}{row.tier} Coins
                        {row.country_code ? ` · ${row.country_code}` : ""}
                    </div>
                    <div className="text-sm font-arabic-body text-[var(--text)]">
                        <b>{tr("سبب الاعتراض")}:</b>{" "}
                        {row.dispute?.reason || "—"}
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <button type="button"
                            disabled={busy === row.viewing_id}
                            onClick={() => decide(row, "refund")}
                            className="rounded-full bg-[var(--success)] text-white px-3 py-1.5 text-xs font-arabic font-bold disabled:opacity-50">
                            {tr("استرداد الرهان")}
                        </button>
                        <button type="button"
                            disabled={busy === row.viewing_id}
                            onClick={() => decide(row, "burn")}
                            className="rounded-full bg-[var(--danger)] text-white px-3 py-1.5 text-xs font-arabic font-bold disabled:opacity-50">
                            {tr("حرق الرهان لصالح صندوق المجتمع")}
                        </button>
                    </div>
                </div>
            ))}
        </div>
    );
}

export default function SeriousnessAppealsPanel({ country = "ALL" }) {
    const fmt = useDateFmt();
    const [status, setStatus] = useState("pending");
    const [page, setPage] = useState(0);
    const [items, setItems] = useState([]);
    const [total, setTotal] = useState(0);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    useEffect(() => { setPage(0); }, [country, status]);

    const reload = useCallback(() => {
        setLoading(true); setError("");
        const params = { status, limit: PAGE_SIZE, offset: page * PAGE_SIZE };
        if (country && country !== "ALL") params.country_code = country;
        api.get("/admin/seriousness-appeals", { params })
            .then(({ data }) => {
                setItems(Array.isArray(data?.items) ? data.items : []);
                setTotal(Number(data?.total) || 0);
            })
            .catch((e) => {
                setItems([]); setTotal(0);
                setError(formatApiError(e.response?.data?.detail)
                    || tr("تعذر تحميل البيانات"));
            })
            .finally(() => setLoading(false));
    }, [country, status, page]);
    useEffect(() => { reload(); }, [reload]);
    // A transition can empty the last page (e.g. closing the final
    // open report): step back instead of stranding on a blank page.
    useEffect(() => {
        if (!loading && items.length === 0 && page > 0 && total > 0) {
            setPage(page - 1);
        }
    }, [loading, items.length, page, total]);

    const chip = "inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-arabic font-bold";
    return (
        <div className="space-y-2" data-testid="admin-seriousness-panel">
            <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-latin text-[var(--text-muted)]">{total}</span>
                <select value={status} aria-label={tr("الحالة")}
                    data-testid="seriousness-status-filter"
                    onChange={(e) => setStatus(e.target.value)}
                    className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-arabic font-bold text-[var(--text)] outline-none">
                    {STATUSES.map(([value, label]) => (
                        <option key={value} value={value}>{tr(label)}</option>
                    ))}
                </select>
                <button type="button" onClick={reload} aria-label={tr("تحديث")}
                    className="ms-auto p-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]">
                    <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
                </button>
            </div>
            {error && <p className="text-sm font-arabic-body text-[var(--danger)]" role="alert">{error}</p>}
            {loading && items.length === 0 ? (
                <div className="p-8 text-center font-arabic text-[var(--text-muted)]">{tr("جاري التحميل...")}</div>
            ) : items.length === 0 ? (
                <div className="bg-[var(--surface)] rounded-2xl p-8 text-center border border-[var(--border)] text-[var(--text-muted)] font-arabic-body">{tr("لا توجد اعتراضات")}</div>
            ) : items.map((a) => (
                <div key={a.id} data-testid={`seriousness-appeal-${a.id}`}
                    className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4 space-y-2">
                    <div className="flex items-center gap-2 flex-wrap">
                        <span className={`${chip} ${a.status === "pending" ? "bg-[var(--warning)]/15 text-[var(--warning)]" : a.status === "accepted" ? "bg-[var(--success)]/15 text-[var(--success)]" : "bg-[var(--danger)]/15 text-[var(--danger)]"}`}>
                            {tr(STATUS_LABELS[a.status] || a.status)}
                        </span>
                        {a.country_code && (
                            <span className={`${chip} bg-[var(--surface-elevated)] text-[var(--text-muted)]`}>{a.country_code}</span>
                        )}
                        <span className="text-[10px] text-[var(--text-muted)] font-arabic-body">{fmt(a.created_at, true)}</span>
                    </div>
                    <div className="text-xs font-arabic-body text-[var(--text)]">
                        <b>{tr("المستخدم")}:</b> {String(a.user_id || "").slice(0, 12)}…
                        {" · "}<b>{tr("الحدث")}:</b> <span dir="ltr" className="font-latin">{a.event_key}</span>
                    </div>
                    <div className="text-sm font-arabic-body text-[var(--text)]">
                        <b>{tr("سبب الاعتراض")}:</b> {a.reason || "—"}
                    </div>
                    {a.decision_note && (
                        <div className="text-xs font-arabic-body text-[var(--text-muted)]">
                            <b>{tr("ملاحظة القرار")}:</b> {a.decision_note}
                        </div>
                    )}
                    {a.status === "pending" && (
                        <DecisionForm appeal={a} onDone={reload} />
                    )}
                </div>
            ))}
            <Pagination page={page} total={total} pageSize={PAGE_SIZE}
                onPage={setPage} testId="seriousness-pagination" />
            <StakeDisputesSection country={country} />
        </div>
    );
}
