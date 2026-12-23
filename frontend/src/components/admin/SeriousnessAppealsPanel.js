import { useCallback, useEffect, useRef, useState } from "react";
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

// safe-helpers-start
const safeText=(v,max=300)=>typeof v==="string"?v.slice(0,max):typeof v==="number"&&Number.isFinite(v)?String(v).slice(0,max):"";
const safeNum=(v,min=0,max=1000000000)=>{const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,n)):0;};
const clampInt=(v,min,max,fb)=>{if(v===""||v==null||typeof v==="boolean")return fb;const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,Math.floor(n))):fb;};
const safeId=(v)=>{const s=safeText(v,128).trim();return /^[A-Za-z0-9._~-]+$/.test(s)?s:"";};
const isObj=(v)=>!!v&&typeof v==="object"&&!Array.isArray(v);
const errText=(e,fb)=>{try{return safeText(formatApiError(e?.response?.data?.detail),300)||fb;}catch{return fb;}};
const safeCountry=(v)=>{const s=typeof v==="string"?v.trim().toUpperCase():"";return /^[A-Z]{2}$/.test(s)?s:"";};
const safeDate=(v)=>{if(typeof v==="number"&&Number.isFinite(v)){const d=new Date(v);return Number.isFinite(d.getTime())?d.toISOString():"";}const s=safeText(v,64).trim();return s&&Number.isFinite(Date.parse(s))?s:"";};
// safe-helpers-end

const APPEAL_STATUSES=["pending","accepted","rejected"];
const normAppeal=(a)=>{if(!isObj(a)||!safeId(a.id))return null;return{id:safeId(a.id),status:APPEAL_STATUSES.includes(a.status)?a.status:"",country_code:safeCountry(a.country_code),created_at:safeDate(a.created_at),user_id:safeText(a.user_id,128),event_key:safeText(a.event_key,128),reason:safeText(a.reason,1000),decision_note:safeText(a.decision_note,1000)};};
const normAppeals=(d)=>({items:(Array.isArray(d?.items)?d.items:[]).map(normAppeal).filter(Boolean).slice(0,100),total:clampInt(d?.total,0,1000000000,0)});
const normStake=(row)=>{if(!isObj(row)||!safeId(row.viewing_id))return null;return{viewing_id:safeId(row.viewing_id),listing_title:safeText(row.listing_title,200),listing_id:safeText(row.listing_id,128),tier:safeNum(row.tier),country_code:safeCountry(row.country_code),dispute:{reason:safeText(isObj(row.dispute)?row.dispute.reason:"",1000)}};};
const normStakes=(d)=>(Array.isArray(d?.items)?d.items:[]).map(normStake).filter(Boolean).slice(0,100);
const safeQueueParams=(status,country,page)=>{const params={status:STATUSES.some(([v])=>v===status)?status:"pending",limit:PAGE_SIZE,offset:clampInt(page,0,1000000,0)*PAGE_SIZE};const cc=safeCountry(country);if(cc)params.country_code=cc;return params;};
const safeStakeParams=(country)=>{const params={limit:PAGE_SIZE,offset:0};const cc=safeCountry(country);if(cc)params.country_code=cc;return params;};

function DecisionForm({ appeal, onDone }) {
    const [note, setNote] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const busyRef = useRef(false);
    const decide = async (decision) => {
        if (!APPEAL_STATUSES.slice(1).includes(decision) || !safeId(appeal?.id) || busyRef.current) return;
        busyRef.current = true;
        setBusy(true); setError("");
        try {
            await api.put(`/admin/seriousness-appeals/${encodeURIComponent(appeal.id)}`, {
                decision, note: note.trim().slice(0, 500) || undefined,
            });
            try { onDone?.(); } catch { /* reload handles its own errors */ }
        } catch (e) {
            setError(errText(e, tr("تعذر تنفيذ الإجراء")));
        } finally { busyRef.current = false; setBusy(false); }
    };
    return (
        <div className="flex flex-wrap items-center gap-2">
            <input value={note} onChange={(e) => setNote(e.target.value.slice(0, 500))}
                maxLength={500} placeholder={tr("ملاحظة القرار")}
                aria-label={tr("ملاحظة القرار")}
                data-testid={`seriousness-note-${appeal.id}`}
                className="flex-1 min-w-0 min-h-[48px] rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-arabic-body text-[var(--text)] outline-none focus:border-[var(--primary)]" />
            <button type="button" disabled={busy}
                data-testid={`seriousness-accept-${appeal.id}`}
                onClick={() => decide("accepted")}
                className="rounded-full bg-[var(--success)] text-white px-3 py-1.5 min-h-[48px] text-xs font-arabic font-bold disabled:opacity-50">
                {tr("قبول الاعتراض")}
            </button>
            <button type="button" disabled={busy}
                data-testid={`seriousness-reject-${appeal.id}`}
                onClick={() => decide("rejected")}
                className="rounded-full bg-[var(--danger)] text-white px-3 py-1.5 min-h-[48px] text-xs font-arabic font-bold disabled:opacity-50">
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
    const loadSeq = useRef(0); const busyRef = useRef(new Set());
    const reload = useCallback(async () => {
        const seq = ++loadSeq.current;
        try {
            const { data } = await api.get("/admin/meetup-stake-disputes", { params: safeStakeParams(country) });
            if (seq === loadSeq.current) setItems(normStakes(data));
        } catch { if (seq === loadSeq.current) setItems([]); }
    }, [country]);
    useEffect(() => { reload(); }, [reload]);
    const decide = async (row, decision) => {
        if (!["refund", "burn"].includes(decision) || !safeId(row?.viewing_id) || busyRef.current.has(row.viewing_id)) return;
        busyRef.current.add(row.viewing_id);
        setBusy(row.viewing_id); setError("");
        try {
            await api.put(
                `/admin/meetup-stake-disputes/${encodeURIComponent(row.viewing_id)}`,
                { decision });
            reload();
        } catch (e) {
            // Inline error like DecisionForm above; browser-dialog alert was the
            // only browser-dialog error left on web (blocks the page,
            // unstyled, not announced consistently).
            setError(errText(e, tr("تعذر تنفيذ الإجراء")));
        } finally { busyRef.current.delete(row.viewing_id); setBusy(""); }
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
                            className="rounded-full bg-[var(--success)] text-white px-3 py-1.5 min-h-[48px] text-xs font-arabic font-bold disabled:opacity-50">
                            {tr("استرداد الرهان")}
                        </button>
                        <button type="button"
                            disabled={busy === row.viewing_id}
                            onClick={() => decide(row, "burn")}
                            className="rounded-full bg-[var(--danger)] text-white px-3 py-1.5 min-h-[48px] text-xs font-arabic font-bold disabled:opacity-50">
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

    const loadSeq = useRef(0);
    const reload = useCallback(async () => {
        const seq = ++loadSeq.current;
        setLoading(true); setError("");
        try {
            const { data } = await api.get("/admin/seriousness-appeals", { params: safeQueueParams(status, country, page) });
            if (seq !== loadSeq.current) return;
            const norm = normAppeals(data);
            setItems(norm.items); setTotal(norm.total);
        } catch (e) {
            if (seq !== loadSeq.current) return;
            setItems([]); setTotal(0);
            setError(errText(e, tr("تعذر تحميل البيانات")));
        } finally { if (seq === loadSeq.current) setLoading(false); }
    }, [country, status, page]);
    useEffect(() => { reload(); }, [reload]);
    // A transition can empty the last page (e.g. closing the final
    // open report): step back instead of stranding on a blank page.
    useEffect(() => {
        if (!loading && items.length === 0 && page > 0 && total > 0) {
            setPage(page - 1);
        }
    }, [loading, items.length, page, total]);

    const chip = "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-arabic font-bold";
    return (
        <div className="space-y-2" data-testid="admin-seriousness-panel">
            <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-latin text-[var(--text-muted)]">{total}</span>
                <select value={status} aria-label={tr("الحالة")}
                    data-testid="seriousness-status-filter"
                    onChange={(e) => setStatus(STATUSES.some(([v]) => v === e.target.value) ? e.target.value : "pending")}
                    className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 min-h-[48px] text-xs font-arabic font-bold text-[var(--text)] outline-none">
                    {STATUSES.map(([value, label]) => (
                        <option key={value} value={value}>{tr(label)}</option>
                    ))}
                </select>
                <button type="button" onClick={reload} aria-label={tr("تحديث")}
                    className="ms-auto p-2 min-h-[48px] min-w-[48px] rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]">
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
                        <span className="text-xs text-[var(--text-muted)] font-arabic-body">{fmt(a.created_at, true)}</span>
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
                onPage={(p) => setPage(clampInt(p, 0, 1000000, 0))} testId="seriousness-pagination" />
            <StakeDisputesSection country={country} />
        </div>
    );
}
