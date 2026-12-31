import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Icon } from "../../components/ui";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { useAuth } from "@/contexts/AuthContext";
import { loginUrlFor } from "@/lib/guestGate";
import { toast } from "sonner";
import ReportDialog from "@/components/ReportDialog";

// Public Replies — moderated public Q&A on a listing. Distinct from
// comments: a question is addressed to the seller, only the seller
// answers (one public answer), pending questions/answers are visible
// only to their author until moderation approves them, and the seller
// can hide a question. Approved Q&A is what bot HTML/FAQ schema reuse.

// Malformed-payload guards: listing/question rows are not trusted
// shapes; object text/author fields crash React render, and ids must
// be encoded before they reach request paths.
const isRecord=(v)=>Boolean(v)&&typeof v==="object"&&!Array.isArray(v);
const safeText=(v,cap)=>{const t=typeof v==="string"?v:(typeof v==="number"&&Number.isFinite(v)?String(v):"");return t.slice(0,cap);};
const safeId=(v)=>safeText(v,128).trim();
const clampInt=(v,lo,hi,fb)=>{const n=typeof v==="string"&&v.trim()?Number(v):v;return typeof n==="number"&&Number.isFinite(n)?Math.min(hi,Math.max(lo,Math.floor(n))):fb;};
const normQuestion=(q)=>{
    if(!isRecord(q))return null;
    const id=safeId(q.id); if(!id)return null;
    const author=isRecord(q.author)?q.author:{};
    const answer=isRecord(q.answer)?q.answer:null;
    return {...q,id,
        text:safeText(q.text,2000),
        status:safeText(q.status,32),
        asker_id:safeId(q.asker_id),
        author:{name:safeText(author.name,80),verified:author.verified===true},
        answer:answer?{...answer,text:safeText(answer.text,4000),
            status:safeText(answer.status,32)}:null};};
const normQuestions=(v,cap=200)=>{
    if(!Array.isArray(v))return[];
    const seen=new Set(),out=[];
    for(const q of v){const n=normQuestion(q);
        if(!n||seen.has(n.id))continue;
        seen.add(n.id);out.push(n);if(out.length>=cap)break;}
    return out;};
const mergeQuestions=(prev,page,cap=500)=>{
    const seen=new Set(),out=[];
    for(const q of [...normQuestions(prev,cap),...normQuestions(page,cap)]){
        if(seen.has(q.id))continue;
        seen.add(q.id);out.push(q);if(out.length>=cap)break;}
    return out;};
const normTotal=(v)=>clampInt(v,0,1000000000,0);

const errText = (e, fallback) =>
    safeText(e?.response?.data?.detail, 300).trim() || safeText(fallback, 300);

export default function PublicReplies({ listing }) {
    const { user } = useAuth();
    const nav = useNavigate();
    const [items, setItems] = useState([]);
    const [total, setTotal] = useState(0);
    const [hasMore, setHasMore] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [reportTarget, setReportTarget] = useState(null);
    const [questionText, setQuestionText] = useState("");
    const [clientId, setClientId] = useState("");
    const [busy, setBusy] = useState(false);
    const [answerDrafts, setAnswerDrafts] = useState({});
    const [answerBusy, setAnswerBusy] = useState("");
    const sectionRef = useRef(null);
    const busyRef = useRef(false);
    const answerBusyRef = useRef("");
    const actBusyRef = useRef(false);
    const loadingMoreRef = useRef(false);
    const loadSeqRef = useRef(0);
    const listingId = safeId(listing?.id);
    const countryCode = safeText(listing?.country_code, 8).trim();
    const isSeller = Boolean(safeId(user?.id))
        && safeId(user?.id) === safeId(listing?.user_id);
    const focusQuestion = typeof window !== "undefined"
        ? safeId(new URLSearchParams(window.location.search).get("question")) : "";

    const load = useCallback(async (offset = 0) => {
        if (!listingId) return [];
        const safeOffset = clampInt(offset, 0, 100000, 0);
        const seq = ++loadSeqRef.current;
        setError("");
        try {
            const { data } = await api.get(
                `/listings/${encodeURIComponent(listingId)}/questions`, {
                params: { ...(countryCode ? { country_code: countryCode } : {}),
                          offset: safeOffset },
            });
            const page = normQuestions(data?.items);
            if (seq !== loadSeqRef.current) return page;
            setItems((prev) => safeOffset ? mergeQuestions(prev, page) : page);
            setTotal(normTotal(data?.total));
            setHasMore(data?.has_more === true);
            return page;
        } catch (e) {
            if (seq === loadSeqRef.current) {
                setError(errText(e, tr("تعذر تحميل الأسئلة")));
            }
            return [];
        } finally {
            if (seq === loadSeqRef.current) {
                setLoading(false);
                setLoadingMore(false);
                loadingMoreRef.current = false;
            }
        }
    }, [listingId, countryCode]);

    const loadMore = () => {
        if (loadingMore || loadingMoreRef.current) return;
        loadingMoreRef.current = true;
        setLoadingMore(true);
        load(items.length);
    };

    useEffect(() => {
        setItems([]); setTotal(0); setHasMore(false);
        setLoading(true); setError("");
    }, [listingId]);

    useEffect(() => { load(); }, [load]);

    useEffect(() => {
        if (loading || typeof window === "undefined") return;
        const params = new URLSearchParams(window.location.search);
        if (params.get("focus") === "questions" || window.location.hash === "#questions") {
            sectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
        }
    }, [loading]);

    const submitQuestion = async (e) => {
        e.preventDefault();
        const text = safeText(questionText, 500).trim();
        if (!text || busy || busyRef.current || !listingId) return;
        busyRef.current = true;
        const requestId = clientId || `web-question-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        setClientId(requestId);
        setBusy(true);
        try {
            const { data } = await api.post(
                `/listings/${encodeURIComponent(listingId)}/questions`,
                { text, client_question_id: requestId },
                { params: countryCode ? { country_code: countryCode } : {} });
            setQuestionText("");
            setClientId("");
            if (data?.status === "pending") toast.success(tr("تم إرسال سؤالك وهو بانتظار المراجعة"));
            const page = await load();
            // Oldest-first paging: a new question can sit past page 1;
            // keep the asker's own row visible instead of vanishing.
            const created = normQuestion(data);
            if (created && !page.some((q) => q.id === created.id)) {
                setItems((prev) => mergeQuestions(prev, [created]));
            }
        } catch (err) {
            toast.error(errText(err, tr("تعذر إرسال السؤال")));
        } finally {
            busyRef.current = false;
            setBusy(false);
        }
    };

    const submitAnswer = async (question) => {
        const qid = safeId(question?.id);
        const text = safeText(answerDrafts[qid], 1000).trim();
        if (!qid || !text || answerBusy || answerBusyRef.current) return;
        answerBusyRef.current = qid;
        setAnswerBusy(qid);
        try {
            const { data } = await api.post(
                `/listing-questions/${encodeURIComponent(qid)}/answer`, { text });
            if (data?.answer?.status === "pending") toast.success(tr("تم إرسال إجابتك وهي بانتظار المراجعة"));
            setAnswerDrafts((d) => ({ ...d, [qid]: "" }));
            await load();
        } catch (err) {
            toast.error(errText(err, tr("تعذر إرسال الإجابة")));
        } finally {
            answerBusyRef.current = "";
            setAnswerBusy("");
        }
    };

    const act = async (q, fn) => {
        const qid = safeId(q?.id);
        if (!qid || actBusyRef.current) return;
        actBusyRef.current = true;
        try { await fn(encodeURIComponent(qid)); await load(); }
        catch (err) { toast.error(errText(err, tr("تعذر تحميل الأسئلة"))); }
        finally { actBusyRef.current = false; }
    };
    const isStaff = user?.role === "admin" || user?.role === "moderator";
    const moderate = (q, decision) => act(q, (id) =>
        api.post(`/listing-questions/${id}/moderate`, { decision }));
    const hide = (q) => act(q, (id) => api.post(`/listing-questions/${id}/hide`));
    const unhide = (q) => act(q, (id) => api.post(`/listing-questions/${id}/unhide`));
    const remove = (q) => act(q, (id) => api.delete(`/listing-questions/${id}`));
    const removeAnswer = (q) => act(q, (id) => api.delete(`/listing-questions/${id}/answer`));
    const report = (q, target) => {
        const qid = safeId(q?.id);
        const preview = target === "answer"
            ? (q?.answer?.text || "") : (q?.question?.text || q?.text || "");
        if (qid) setReportTarget({ id: qid, target, preview });
    };

    const actionBtn = "inline-flex items-center gap-1 min-h-[48px] px-2 text-xs font-arabic font-bold text-[var(--text-muted)] hover:text-[var(--primary-text)]";

    return (
        <div ref={sectionRef} id="questions" data-testid="public-replies"
            className="bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--border)]">
            <div className="flex items-center justify-between mb-4">
                <h2 className="font-arabic font-bold text-lg text-[var(--text)] flex items-center gap-2">
                    <Icon name="help" className="w-4 h-4 text-[var(--accent-text)]" /> {tr("أسئلة وأجوبة")}
                </h2>
                <span className="text-xs text-[var(--text-muted)] font-latin">{total}</span>
            </div>

            {!isSeller && (user ? (
                <form onSubmit={submitQuestion} className="flex gap-2 mb-4">
                    <input aria-label={tr("اسأل البائع سؤالًا عامًا...")} data-testid="listing-question-input" value={questionText}
                        onChange={(e) => setQuestionText(e.target.value.slice(0, 500))} maxLength={500}
                        placeholder={tr("اسأل البائع سؤالًا عامًا...")}
                        className="flex-1 min-w-0 min-h-[48px] bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body" />
                    <button type="submit" data-testid="listing-question-submit" disabled={busy || !questionText.trim()}
                        className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-4 py-2 min-h-[48px] font-arabic font-bold text-xs disabled:opacity-50 inline-flex items-center gap-1">
                        <Icon name="send" className="w-3.5 h-3.5" /> {busy ? tr("جارٍ النشر...") : tr("إرسال السؤال")}
                    </button>
                </form>
            ) : (
                <button type="button" onClick={() => nav(loginUrlFor(listingId ? `/listing/${listingId}?resume=comment#comments` : "/"))}
                    className="w-full mb-4 rounded-xl py-2.5 min-h-[48px] bg-[var(--surface-elevated)] text-[var(--primary-text)] font-arabic font-bold text-sm">
                    {tr("سجل الدخول لطرح سؤال")}
                </button>
            ))}

            {error ? (
                <div className="text-xs text-[var(--danger)] font-arabic-body flex justify-between gap-2">
                    <span>{error}</span>
                    <button type="button" onClick={() => load()} className="underline font-bold min-h-[48px] px-2">{tr("إعادة المحاولة")}</button>
                </div>
            ) : loading ? null : items.length === 0 ? (
                <p className="text-sm text-[var(--text-muted)] font-arabic-body">
                    {tr("لا توجد أسئلة بعد")}{!isSeller ? ` — ${tr("كن أول من يسأل البائع عن هذا الإعلان")}` : ""}
                </p>
            ) : (
                <div className="space-y-3">
                    {items.map((q) => (
                        <div key={q.id} id={`question-${q.id}`}
                            className={`rounded-2xl bg-[var(--surface-elevated)] p-3 ${focusQuestion === q.id ? "ring-2 ring-[var(--primary)]" : ""}`}>
                            <div className="flex items-center gap-2 text-xs text-[var(--text-muted)] font-arabic">
                                <span className="font-bold text-[var(--text)]">{q.author?.name || tr("مستخدم")}</span>
                                {q.author?.verified && <Icon name="checkCircle" className="w-3.5 h-3.5 text-[var(--primary-text)]" />}
                                {q.status === "pending" && <span className="rounded-full bg-[var(--warning)]/15 text-[var(--warning)] px-2 py-0.5 font-bold">{tr("بانتظار المراجعة")}</span>}
                                {q.status === "hidden" && <span className="rounded-full bg-[var(--surface)] px-2 py-0.5 font-bold">{tr("سؤال مخفي")}</span>}
                            </div>
                            <p className="mt-1 text-sm text-[var(--text)] font-arabic-body">{q.text}</p>

                            {q.answer?.text ? (
                                <div className="mt-2 ms-4 border-s-2 border-[var(--primary)]/30 ps-3">
                                    <div className="flex items-center gap-2 text-xs font-arabic font-bold text-[var(--primary-text)]">
                                        {tr("إجابة البائع")}
                                        {q.answer.status === "pending" && <span className="rounded-full bg-[var(--warning)]/15 text-[var(--warning)] px-2 py-0.5">{tr("بانتظار المراجعة")}</span>}
                                    </div>
                                    <p className="mt-0.5 text-sm text-[var(--text)] font-arabic-body">{q.answer.text}</p>
                                </div>
                            ) : q.status === "approved" && (
                                <p className="mt-1 text-xs text-[var(--text-muted)] font-arabic">{tr("بانتظار إجابة البائع")}</p>
                            )}

                            {isSeller && q.status === "approved" && (
                                <div className="mt-2 flex gap-2">
                                    <input aria-label={tr("اكتب إجابتك للجميع...")} value={safeText(answerDrafts[q.id], 1000)}
                                        onChange={(e) => setAnswerDrafts((d) => ({ ...d, [q.id]: e.target.value.slice(0, 1000) }))}
                                        maxLength={1000} placeholder={tr("اكتب إجابتك للجميع...")}
                                        data-testid={`listing-answer-input-${q.id}`}
                                        className="flex-1 min-w-0 min-h-[48px] bg-[var(--surface)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body" />
                                    <button type="button" onClick={() => submitAnswer(q)}
                                        disabled={answerBusy === q.id || !safeText(answerDrafts[q.id], 1000).trim()}
                                        data-testid={`listing-answer-submit-${q.id}`}
                                        className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-3 py-2 min-h-[48px] font-arabic font-bold text-xs disabled:opacity-50">
                                        {answerBusy === q.id ? tr("جارٍ النشر...") : tr("إرسال الإجابة")}
                                    </button>
                                </div>
                            )}

                            {user && (
                                <div className="mt-2 flex flex-wrap gap-3">
                                    {isSeller && q.status === "approved" && (
                                        <button type="button" onClick={() => hide(q)} className={actionBtn}><Icon name="eyeOff" className="w-3.5 h-3.5" /> {tr("إخفاء السؤال")}</button>
                                    )}
                                    {isSeller && q.status === "hidden" && (
                                        <button type="button" onClick={() => unhide(q)} className={actionBtn}><Icon name="eye" className="w-3.5 h-3.5" /> {tr("إظهار السؤال")}</button>
                                    )}
                                    {isSeller && q.answer?.text && (
                                        <button type="button" onClick={() => removeAnswer(q)} className={`${actionBtn} hover:text-[var(--danger)]`}><Icon name="trash" className="w-3.5 h-3.5" /> {tr("حذف")}</button>
                                    )}
                                    {safeId(user.id) === q.asker_id && (
                                        <button type="button" onClick={() => remove(q)} className={`${actionBtn} hover:text-[var(--danger)]`}><Icon name="trash" className="w-3.5 h-3.5" /> {tr("حذف السؤال")}</button>
                                    )}
                                    {safeId(user.id) !== q.asker_id && q.status === "approved" && (
                                        <button type="button" onClick={() => report(q, "question")} className={actionBtn}><Icon name="flag" className="w-3.5 h-3.5" /> {tr("الإبلاغ عن السؤال")}</button>
                                    )}
                                    {!isSeller && q.answer?.status === "approved" && (
                                        <button type="button" onClick={() => report(q, "answer")} className={actionBtn}><Icon name="flag" className="w-3.5 h-3.5" /> {tr("إبلاغ")}</button>
                                    )}
                                    {isStaff && q.status === "pending" && (
                                        <>
                                            <button type="button" onClick={() => moderate(q, "approve")} className={actionBtn}>{tr("اعتماد")}</button>
                                            <button type="button" onClick={() => moderate(q, "reject")} className={`${actionBtn} hover:text-[var(--danger)]`}>{tr("رفض")}</button>
                                        </>
                                    )}
                                    {isStaff && q.status === "approved" && (
                                        <button type="button" onClick={() => moderate(q, "hide")} className={actionBtn}><Icon name="eyeOff" className="w-3.5 h-3.5" /> {tr("إخفاء")}</button>
                                    )}
                                    {isStaff && q.status === "hidden" && (
                                        <button type="button" onClick={() => moderate(q, "unhide")} className={actionBtn}><Icon name="eye" className="w-3.5 h-3.5" /> {tr("إظهار")}</button>
                                    )}
                                </div>
                            )}
                        </div>
                    ))}
                    {hasMore && (
                        <button type="button" onClick={loadMore} disabled={loadingMore}
                            data-testid="listing-questions-more"
                            className="w-full rounded-xl py-2.5 min-h-[48px] bg-[var(--surface)] text-[var(--primary-text)] font-arabic font-bold text-sm disabled:opacity-50">
                            {loadingMore ? tr("جارٍ النشر...") : tr("عرض المزيد")}
                        </button>
                    )}
                </div>
            )}
            <ReportDialog open={!!reportTarget}
                contextPreview={reportTarget?.preview || ""}
                title={tr("الإبلاغ عن السؤال")} initialReason="offensive"
                onClose={() => setReportTarget(null)}
                onSubmit={async (reason, details) => {
                    const target = reportTarget;
                    if (!target?.id) throw new Error("question_id_missing");
                    try {
                        await api.post(
                            `/listing-questions/${encodeURIComponent(target.id)}/report`,
                            { reason, details, target: target.target });
                        toast.success(tr("تم استلام بلاغك"));
                    } catch (err) {
                        toast.error(errText(err, tr("تعذر إرسال البلاغ")));
                        throw err;
                    }
                }} />
        </div>
    );
}
