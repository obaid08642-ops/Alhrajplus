import { useState, useEffect, useCallback, useRef } from "react";
import { Link } from "react-router-dom";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { toast } from "sonner";
import { Icon } from "../../components/ui";
import { confirmDialog, promptDialog } from "@/lib/appDialog";

// Public Replies moderation queue: pending buyer questions and pending
// seller answers on listings, oldest first. The API
// (GET /admin/listing-questions/pending) returns
// {items, total, offset, limit, has_more} with offset pagination over a
// stable (created_at, id) ordering, so the pager can walk the whole
// queue — no 200-row ceiling. Each row carries
// pending_target ("question" | "answer") — the one thing that can be
// approved/rejected on it. A pending answer on a still-pending question
// is shown for context but only becomes actionable (as its own queue
// row) once the question is approved, matching the API's 409 rules.
const PAGE = 50;

// safe-helpers-start
const safeText=(v,max=300)=>typeof v==="string"?v.slice(0,max):typeof v==="number"&&Number.isFinite(v)?String(v).slice(0,max):"";
const safeNum=(v,min=0,max=1000000000)=>{const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,n)):0;};
const clampInt=(v,min,max,fb)=>{if(v===""||v==null||typeof v==="boolean")return fb;const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,Math.floor(n))):fb;};
const safeId=(v)=>{const s=safeText(v,128).trim();return /^[A-Za-z0-9._~-]+$/.test(s)?s:"";};
const isObj=(v)=>!!v&&typeof v==="object"&&!Array.isArray(v);
const safeBool=(v)=>v===true||v===1;
const errText=(e,fallback)=>{const d=e?.response?.data?.detail;return typeof d==="string"&&d?d.slice(0,300):fallback;};
const safeCountry=(v)=>{const s=typeof v==="string"?v.trim().toUpperCase():"";return /^[A-Z]{2}$/.test(s)?s:"";};
const safeDate=(v)=>{if(typeof v==="number"&&Number.isFinite(v)){const d=new Date(v);return Number.isFinite(d.getTime())?d.toISOString():"";}const s=safeText(v,64).trim();return s&&Number.isFinite(Date.parse(s))?s:"";};
// safe-helpers-end

const COUNTRY_CODES=["ALL","SA","AE","KW","QA","BH","OM","EG"];
const safeFilter=(v)=>COUNTRY_CODES.includes(v)?v:"ALL";
const safeAction=(v)=>v==="approve"||v==="reject"?v:"";
const normFlags=(v)=>[...new Set((Array.isArray(v)?v:[]).map((c)=>safeText(c,120)).filter(Boolean))].slice(0,20);
const normAnswer=(a)=>isObj(a)&&safeText(a.text,2000)?{text:safeText(a.text,2000),status:["pending","approved","rejected"].includes(a.status)?a.status:"",created_at:safeDate(a.created_at)}:null;
const normQuestions=(data,page)=>{
    const raw=Array.isArray(data?.items)?data.items:[];
    const rows=raw.map((r)=>isObj(r)&&safeId(r.id)?{
        id:safeId(r.id),
        pending_target:r.pending_target==="answer"?"answer":"question",
        country_code:safeCountry(r.country_code),
        created_at:safeDate(r.created_at),
        author:{name:isObj(r.author)?safeText(r.author.name,120):"",verified:isObj(r.author)&&safeBool(r.author.verified)},
        listing_id:safeId(r.listing_id),
        listing:{title:isObj(r.listing)?safeText(r.listing.title,200):""},
        text:safeText(r.text,2000),
        moderation_flags:normFlags(r.moderation_flags),
        answer:normAnswer(r.answer),
        answer_moderation_flags:normFlags(r.answer_moderation_flags),
    }:null).filter(Boolean).slice(0,PAGE);
    const t=data?.total;
    const total=typeof t==="number"&&Number.isFinite(t)?Math.min(1000000000,Math.max(0,Math.floor(t))):clampInt(page,0,1000000,0)*PAGE+rows.length;
    return{rows,total};
};


export default function AdminQuestionsPanel({ country = "ALL" }) {
    const [items, setItems] = useState([]);
    const [total, setTotal] = useState(0);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(false);
    const [filter, setFilter] = useState(() => safeFilter(country));
    const [page, setPage] = useState(0);
    const [busy, setBusy] = useState("");
    const seq = useRef(0);

    // The shell's global country selector drives the initial filter;
    // the in-panel select can then narrow/widen independently.
    useEffect(() => { setFilter(safeFilter(country)); setPage(0); }, [country]);

    const load = useCallback(async () => {
        const mine = ++seq.current;
        setLoading(true);
        setError(false);
        try {
            const safePage = clampInt(page, 0, 1000000, 0);
            const params = { limit: PAGE, offset: safePage * PAGE };
            const cc = safeFilter(filter);
            if (cc !== "ALL") params.country_code = cc;
            const { data } = await api.get("/admin/listing-questions/pending", { params });
            if (seq.current !== mine) return;
            const { rows, total: depth } = normQuestions(data, safePage);
            setTotal(depth);
            // Acting on the last rows of a page (or another admin
            // draining the queue) can leave this page past the end:
            // step back instead of showing a false "empty queue".
            if (rows.length === 0 && page > 0 && depth > 0) {
                setItems([]);
                setPage(Math.max(0, Math.ceil(depth / PAGE) - 1));
                return;
            }
            setItems(rows);
        } catch (_) {
            if (seq.current !== mine) return;
            setError(true);
        } finally {
            if (seq.current === mine) setLoading(false);
        }
    }, [filter, page]);
    useEffect(() => { load(); }, [load]);

    const busyRef = useRef(new Set());
    const act = async (row, action) => {
        const id = safeId(row?.id);
        const actName = safeAction(action);
        if (!id || !actName || busyRef.current.has(id)) return;
        busyRef.current.add(id);
        const target = row.pending_target === "answer" ? "answer" : "question";
        try {
            if (actName === "reject" && !await confirmDialog(tr("هل تريد الرفض؟ لن يظهر هذا المحتوى للمستخدمين."))) return;
            setBusy(`${id}:${actName}`);
            await api.post(`/admin/listing-questions/${encodeURIComponent(id)}/${actName}`, { target });
            toast.success(actName === "approve" ? tr("تم اعتماد المحتوى") : tr("تم رفض المحتوى"));
            await load();
        } catch (e) {
            toast.error(errText(e, tr("تعذر تنفيذ الإجراء")));
            // A 409 means the row changed under us (already moderated);
            // refresh so the queue shows the true state.
            if (e?.response?.status === 409) await load();
        } finally {
            busyRef.current.delete(id);
            setBusy("");
        }
    };

    // Same flag vocabulary as ModerationPanel (backend
    // detect_moderation_flags codes).
    const FLAG_LABELS = {
        phone_spam: tr("رقم هاتف ضمن النص"),
        offsite_contact: tr("طلب تواصل خارج التطبيق (WhatsApp/Telegram)"),
        external_link: tr("رابط خارجي"),
        bank_request: tr("طلب تحويل بنكي / IBAN"),
    };
    const flagLabel = (code) => {
        const c = safeText(code, 120);
        if (c.startsWith("banned_word:")) return `${tr("كلمة محظورة")}: ${c.slice("banned_word:".length)}`;
        return Object.prototype.hasOwnProperty.call(FLAG_LABELS, c) ? FLAG_LABELS[c] : c;
    };
    const flagChips = (flags, testid) => Array.isArray(flags) && flags.length > 0 && (
        <div className="flex flex-wrap gap-1 mt-2" data-testid={testid}>
            {flags.map((c) => (
                <span key={c} className="inline-flex items-center gap-1 bg-[var(--danger)]/10 text-[var(--danger)] border border-[var(--danger)]/30 text-xs font-arabic-body font-bold px-2 py-0.5 rounded-full">
                    <Icon name="flag" className="w-2.5 h-2.5" /> {flagLabel(c)}
                </span>
            ))}
        </div>
    );
    const statusChip = (status) => {
        if (status === "pending") return <span className="rounded-full bg-[var(--warning)]/15 text-[var(--warning)] px-2 py-0.5 text-xs font-arabic font-bold">{tr("بانتظار المراجعة")}</span>;
        if (status === "approved") return <span className="rounded-full bg-[var(--success)]/15 text-[var(--success)] px-2 py-0.5 text-xs font-arabic font-bold">{tr("معتمدة")}</span>;
        if (status === "rejected") return <span className="rounded-full bg-[var(--danger)]/15 text-[var(--danger)] px-2 py-0.5 text-xs font-arabic font-bold">{tr("مرفوضة")}</span>;
        return null;
    };
    const when = (iso) => safeDate(iso).slice(0, 16).replace("T", " ");

    const COUNTRIES = [
        ["ALL", tr("كل الدول")],
        ["SA", tr("السعودية")],
        ["AE", tr("الإمارات")],
        ["KW", tr("الكويت")],
        ["QA", tr("قطر")],
        ["BH", tr("البحرين")],
        ["OM", tr("عُمان")],
        ["EG", tr("مصر")],
    ];
    const pendingQuestions = items.filter((r) => r.pending_target !== "answer").length;
    const pendingAnswers = items.length - pendingQuestions;
    const partial = items.length < total;
    const pageCount = Math.max(1, Math.ceil(total / PAGE));
    // Clamp to total: the count is read after the page fetch, so a
    // queue drained mid-request could otherwise render e.g. 101–150/90.
    const rangeFrom = total === 0 ? 0 : Math.min(page * PAGE + 1, total);
    const rangeTo = Math.min(page * PAGE + items.length, total);

    return (
        <div className="space-y-3" data-testid="admin-questions-panel">
            <div className="flex items-center justify-between gap-3 flex-wrap">
                <div>
                    <h2 className="font-arabic font-black text-xl text-[var(--text)] flex items-center gap-2">
                        <Icon name="help" className="w-5 h-5 text-[var(--accent-text)]" />{tr("مراجعة الأسئلة والأجوبة")}
                    </h2>
                    <p className="text-xs text-[var(--text-muted)]">{tr("أسئلة المشترين وإجابات البائعين بانتظار الاعتماد، الأقدم أولاً")}</p>
                </div>
                <div className="flex items-center gap-2">
                    <select
                        value={filter}
                        onChange={(e) => { setFilter(safeFilter(e.target.value)); setPage(0); }}
                        data-testid="admin-questions-country"
                        aria-label={tr("الدولة")}
                        className="bg-[var(--surface)] text-[var(--text)] border border-[var(--border)] rounded-xl px-2.5 py-1.5 min-h-[48px] text-xs font-arabic font-bold outline-none"
                    >
                        {COUNTRIES.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
                    </select>
                    <button type="button" onClick={load} className="p-2 min-h-[48px] min-w-[48px] rounded-xl border border-[var(--border)] bg-[var(--surface)]" aria-label={tr("تحديث")} data-testid="admin-questions-refresh">
                        <Icon name="refresh" className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
                    </button>
                </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs font-arabic font-bold" data-testid="admin-questions-counts">
                <span className="rounded-full bg-[var(--primary)]/10 text-[var(--primary-text)] px-3 py-1">{tr("في قائمة المراجعة")}: {total}</span>
                <span className="rounded-full bg-[var(--warning)]/15 text-[var(--warning)] px-3 py-1">{tr("سؤال بانتظار المراجعة")}: {pendingQuestions}</span>
                <span className="rounded-full bg-[var(--warning)]/15 text-[var(--warning)] px-3 py-1">{tr("إجابة بانتظار المراجعة")}: {pendingAnswers}</span>
                {partial && <span className="text-[var(--text-muted)] font-arabic-body font-normal">{tr("الأعداد التفصيلية للمعروض حالياً فقط")}</span>}
            </div>

            {error && (
                <div className="p-4 rounded-2xl bg-[var(--surface)] border border-[var(--border)] text-sm text-[var(--text)]" data-testid="admin-questions-error">
                    {tr("تعذر التحميل")}{" "}
                    <button type="button" onClick={load} className="font-bold text-[var(--primary-text)] min-h-[48px] px-2">{tr("إعادة المحاولة")}</button>
                </div>
            )}
            {!error && loading && items.length === 0 && (
                <div className="p-8 text-center font-arabic text-[var(--text-muted)]" data-testid="admin-questions-loading">{tr("جاري التحميل...")}</div>
            )}
            {!error && !loading && items.length === 0 && (
                <div className="p-8 text-center text-[var(--text-muted)] bg-[var(--surface)] border border-[var(--border)] rounded-2xl font-arabic-body" data-testid="admin-questions-empty">
                    {tr("لا توجد أسئلة أو إجابات بانتظار المراجعة")}
                </div>
            )}

            {items.map((row) => {
                const isAnswer = row.pending_target === "answer";
                const rowBusy = busy.startsWith(`${row.id}:`);
                return (
                    <article key={row.id} className="p-4 rounded-2xl bg-[var(--surface)] border border-[var(--border)]" data-testid={`admin-question-${row.id}`}>
                        <div className="flex items-center justify-between gap-3 flex-wrap">
                            <span className={`rounded-full px-2.5 py-0.5 text-xs font-arabic font-bold ${isAnswer ? "bg-[var(--primary)]/10 text-[var(--primary-text)]" : "bg-[var(--warning)]/15 text-[var(--warning)]"}`}>
                                {isAnswer ? tr("إجابة بانتظار المراجعة") : tr("سؤال بانتظار المراجعة")}
                            </span>
                            <span className="text-xs text-[var(--text-muted)] font-latin">{row.country_code || ""} · {when(row.created_at)}</span>
                        </div>

                        <div className="mt-2 text-xs text-[var(--text-muted)] font-arabic-body">
                            <span className="font-bold text-[var(--text)]">{row.author?.name || tr("مستخدم")}</span>
                            {row.author?.verified && <span className="text-[var(--primary-text)]"> · {tr("موثّق")}</span>}
                            {" · "}
                            {row.listing_id
                                ? <Link to={`/listing/${encodeURIComponent(row.listing_id)}`} target="_blank" rel="noreferrer" className="font-bold text-[var(--text)] hover:text-[var(--primary-text)]">{row.listing?.title || tr("إعلان غير متاح")}</Link>
                                : <span>{tr("إعلان غير متاح")}</span>}
                        </div>

                        <p className="mt-2 text-sm text-[var(--text)] font-arabic-body whitespace-pre-wrap">{row.text}</p>
                        {flagChips(row.moderation_flags, `question-flags-${row.id}`)}

                        {row.answer?.text && (
                            <div className="mt-3 rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] p-3">
                                <div className="flex items-center gap-2 text-xs font-arabic font-bold text-[var(--text-muted)]">
                                    {tr("إجابة البائع")} {statusChip(row.answer.status)}
                                    <span className="font-latin font-normal">{when(row.answer.created_at)}</span>
                                </div>
                                <p className="mt-1 text-sm text-[var(--text)] font-arabic-body whitespace-pre-wrap">{row.answer.text}</p>
                                {flagChips(row.answer_moderation_flags, `answer-flags-${row.id}`)}
                            </div>
                        )}

                        <div className="flex gap-2 mt-3">
                            <button type="button"
                                data-testid={`question-approve-${row.id}`}
                                disabled={rowBusy}
                                onClick={() => act(row, "approve")}
                                className="bg-[var(--success)] text-[var(--on-success)] px-3 py-1.5 min-h-[48px] rounded-full text-xs font-arabic font-bold flex items-center gap-1 disabled:opacity-50"
                            >
                                <Icon name="check" className="w-3.5 h-3.5" />{isAnswer ? tr("اعتماد الإجابة") : tr("اعتماد السؤال")}
                            </button>
                            <button type="button"
                                data-testid={`question-reject-${row.id}`}
                                disabled={rowBusy}
                                onClick={() => act(row, "reject")}
                                className="bg-[var(--warning)] text-[var(--on-warning)] px-3 py-1.5 min-h-[48px] rounded-full text-xs font-arabic font-bold flex items-center gap-1 disabled:opacity-50"
                            >
                                <Icon name="close" className="w-3.5 h-3.5" />{isAnswer ? tr("رفض الإجابة") : tr("رفض السؤال")}
                            </button>
                        </div>
                    </article>
                );
            })}

            {total > PAGE && (
                <div className="flex items-center justify-between gap-3 flex-wrap" data-testid="admin-questions-pager">
                    <button type="button"
                        onClick={() => setPage((p) => Math.max(0, p - 1))}
                        disabled={loading || page === 0}
                        className="px-3 py-2 min-h-[48px] rounded-xl text-xs font-arabic font-bold bg-[var(--primary)]/10 text-[var(--primary-text)] disabled:opacity-50"
                        data-testid="admin-questions-prev"
                    >
                        {tr("السابق")}
                    </button>
                    <span className="text-xs text-[var(--text-muted)] font-latin" data-testid="admin-questions-page">
                        {rangeFrom}–{rangeTo} / {total} · {Math.min(page + 1, pageCount)} / {pageCount}
                    </span>
                    <button type="button"
                        onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
                        disabled={loading || page >= pageCount - 1}
                        className="px-3 py-2 min-h-[48px] rounded-xl text-xs font-arabic font-bold bg-[var(--primary)]/10 text-[var(--primary-text)] disabled:opacity-50"
                        data-testid="admin-questions-next"
                    >
                        {tr("التالي")}
                    </button>
                </div>
            )}
        </div>
    );
}
