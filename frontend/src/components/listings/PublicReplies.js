import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CheckCircle2, Eye, EyeOff, Flag, HelpCircle, Send, Trash2 } from "lucide-react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";

// Public Replies — moderated public Q&A on a listing. Distinct from
// comments: a question is addressed to the seller, only the seller
// answers (one public answer), pending questions/answers are visible
// only to their author until moderation approves them, and the seller
// can hide a question. Approved Q&A is what bot HTML/FAQ schema reuse.
const errText = (e, fallback) =>
    (typeof e?.response?.data?.detail === "string" ? e.response.data.detail : fallback);

export default function PublicReplies({ listing }) {
    const { user } = useAuth();
    const nav = useNavigate();
    const [items, setItems] = useState([]);
    const [total, setTotal] = useState(0);
    const [hasMore, setHasMore] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [questionText, setQuestionText] = useState("");
    const [clientId, setClientId] = useState("");
    const [busy, setBusy] = useState(false);
    const [answerDrafts, setAnswerDrafts] = useState({});
    const [answerBusy, setAnswerBusy] = useState("");
    const sectionRef = useRef(null);
    const listingId = listing?.id;
    const countryCode = listing?.country_code;
    const isSeller = !!user && user.id === listing?.user_id;
    const focusQuestion = typeof window !== "undefined"
        ? new URLSearchParams(window.location.search).get("question") : null;

    const load = useCallback(async (offset = 0) => {
        if (!listingId) return;
        setError("");
        try {
            const { data } = await api.get(`/listings/${listingId}/questions`, {
                params: { ...(countryCode ? { country_code: countryCode } : {}),
                          offset },
            });
            const page = Array.isArray(data?.items) ? data.items : [];
            setItems((prev) => offset
                ? [...prev, ...page.filter((q) => !prev.some((x) => x.id === q.id))]
                : page);
            setTotal(Number(data?.total || 0));
            setHasMore(!!data?.has_more);
            return page;
        } catch (e) {
            setError(errText(e, tr("تعذر تحميل الأسئلة")));
            return [];
        } finally {
            setLoading(false);
            setLoadingMore(false);
        }
    }, [listingId, countryCode]);

    const loadMore = () => {
        if (loadingMore) return;
        setLoadingMore(true);
        load(items.length);
    };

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
        const text = questionText.trim();
        if (!text || busy) return;
        const requestId = clientId || `web-question-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        setClientId(requestId);
        setBusy(true);
        try {
            const { data } = await api.post(`/listings/${listingId}/questions`,
                { text, client_question_id: requestId },
                { params: countryCode ? { country_code: countryCode } : {} });
            setQuestionText("");
            setClientId("");
            if (data?.status === "pending") toast.success(tr("تم إرسال سؤالك وهو بانتظار المراجعة"));
            const page = await load();
            // Oldest-first paging: a new question can sit past page 1;
            // keep the asker's own row visible instead of vanishing.
            if (data?.id && !page.some((q) => q.id === data.id)) {
                setItems((prev) => prev.some((q) => q.id === data.id)
                    ? prev : [...prev, data]);
            }
        } catch (err) {
            toast.error(errText(err, tr("تعذر إرسال السؤال")));
        } finally {
            setBusy(false);
        }
    };

    const submitAnswer = async (question) => {
        const text = (answerDrafts[question.id] || "").trim();
        if (!text || answerBusy) return;
        setAnswerBusy(question.id);
        try {
            const { data } = await api.post(`/listing-questions/${question.id}/answer`, { text });
            if (data?.answer?.status === "pending") toast.success(tr("تم إرسال إجابتك وهي بانتظار المراجعة"));
            setAnswerDrafts((d) => ({ ...d, [question.id]: "" }));
            await load();
        } catch (err) {
            toast.error(errText(err, tr("تعذر إرسال الإجابة")));
        } finally {
            setAnswerBusy("");
        }
    };

    const act = async (fn) => {
        try { await fn(); await load(); }
        catch (err) { toast.error(errText(err, tr("تعذر تحميل الأسئلة"))); }
    };
    const hide = (q) => act(() => api.post(`/listing-questions/${q.id}/hide`));
    const unhide = (q) => act(() => api.post(`/listing-questions/${q.id}/unhide`));
    const remove = (q) => act(() => api.delete(`/listing-questions/${q.id}`));
    const removeAnswer = (q) => act(() => api.delete(`/listing-questions/${q.id}/answer`));
    const report = (q, target) => act(async () => {
        await api.post(`/listing-questions/${q.id}/report`,
            { reason: "inappropriate_content", target });
        toast.success(tr("تم استلام بلاغك"));
    });

    const actionBtn = "inline-flex items-center gap-1 text-xs font-arabic font-bold text-[var(--text-muted)] hover:text-[var(--primary)]";

    return (
        <div ref={sectionRef} id="questions" data-testid="public-replies"
            className="bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--border)]">
            <div className="flex items-center justify-between mb-4">
                <h2 className="font-arabic font-bold text-lg text-[var(--text)] flex items-center gap-2">
                    <HelpCircle className="w-4 h-4 text-[var(--accent)]" /> {tr("أسئلة وأجوبة")}
                </h2>
                <span className="text-xs text-[var(--text-muted)] font-latin">{total}</span>
            </div>

            {!isSeller && (user ? (
                <form onSubmit={submitQuestion} className="flex gap-2 mb-4">
                    <input aria-label={tr("اسأل البائع سؤالًا عامًا...")} data-testid="listing-question-input" value={questionText}
                        onChange={(e) => setQuestionText(e.target.value)} maxLength={500}
                        placeholder={tr("اسأل البائع سؤالًا عامًا...")}
                        className="flex-1 min-w-0 bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body" />
                    <button data-testid="listing-question-submit" disabled={busy || !questionText.trim()}
                        className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-4 py-2 font-arabic font-bold text-xs disabled:opacity-50 inline-flex items-center gap-1">
                        <Send className="w-3.5 h-3.5" /> {busy ? tr("جارٍ النشر...") : tr("إرسال السؤال")}
                    </button>
                </form>
            ) : (
                <button onClick={() => nav("/login")}
                    className="w-full mb-4 rounded-xl py-2.5 bg-[var(--surface-elevated)] text-[var(--primary)] font-arabic font-bold text-sm">
                    {tr("سجل الدخول لطرح سؤال")}
                </button>
            ))}

            {error ? (
                <div className="text-xs text-red-600 font-arabic-body flex justify-between gap-2">
                    <span>{error}</span>
                    <button onClick={load} className="underline font-bold">{tr("إعادة المحاولة")}</button>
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
                                {q.author?.verified && <CheckCircle2 className="w-3.5 h-3.5 text-[var(--primary)]" />}
                                {q.status === "pending" && <span className="rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 px-2 py-0.5 font-bold">{tr("بانتظار المراجعة")}</span>}
                                {q.status === "hidden" && <span className="rounded-full bg-[var(--surface)] px-2 py-0.5 font-bold">{tr("سؤال مخفي")}</span>}
                            </div>
                            <p className="mt-1 text-sm text-[var(--text)] font-arabic-body">{q.text}</p>

                            {q.answer?.text ? (
                                <div className="mt-2 ms-4 border-s-2 border-[var(--primary)]/30 ps-3">
                                    <div className="flex items-center gap-2 text-xs font-arabic font-bold text-[var(--primary)]">
                                        {tr("إجابة البائع")}
                                        {q.answer.status === "pending" && <span className="rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 px-2 py-0.5">{tr("بانتظار المراجعة")}</span>}
                                    </div>
                                    <p className="mt-0.5 text-sm text-[var(--text)] font-arabic-body">{q.answer.text}</p>
                                </div>
                            ) : q.status === "approved" && (
                                <p className="mt-1 text-xs text-[var(--text-muted)] font-arabic">{tr("بانتظار إجابة البائع")}</p>
                            )}

                            {isSeller && q.status === "approved" && (
                                <div className="mt-2 flex gap-2">
                                    <input aria-label={tr("اكتب إجابتك للجميع...")} value={answerDrafts[q.id] || ""}
                                        onChange={(e) => setAnswerDrafts((d) => ({ ...d, [q.id]: e.target.value }))}
                                        maxLength={1000} placeholder={tr("اكتب إجابتك للجميع...")}
                                        data-testid={`listing-answer-input-${q.id}`}
                                        className="flex-1 min-w-0 bg-[var(--surface)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body" />
                                    <button onClick={() => submitAnswer(q)}
                                        disabled={answerBusy === q.id || !(answerDrafts[q.id] || "").trim()}
                                        data-testid={`listing-answer-submit-${q.id}`}
                                        className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-3 py-2 font-arabic font-bold text-xs disabled:opacity-50">
                                        {answerBusy === q.id ? tr("جارٍ النشر...") : tr("إرسال الإجابة")}
                                    </button>
                                </div>
                            )}

                            {user && (
                                <div className="mt-2 flex flex-wrap gap-3">
                                    {isSeller && q.status === "approved" && (
                                        <button onClick={() => hide(q)} className={actionBtn}><EyeOff className="w-3.5 h-3.5" /> {tr("إخفاء السؤال")}</button>
                                    )}
                                    {isSeller && q.status === "hidden" && (
                                        <button onClick={() => unhide(q)} className={actionBtn}><Eye className="w-3.5 h-3.5" /> {tr("إظهار السؤال")}</button>
                                    )}
                                    {isSeller && q.answer?.text && (
                                        <button onClick={() => removeAnswer(q)} className={`${actionBtn} hover:text-red-600`}><Trash2 className="w-3.5 h-3.5" /> {tr("حذف")}</button>
                                    )}
                                    {user.id === q.asker_id && (
                                        <button onClick={() => remove(q)} className={`${actionBtn} hover:text-red-600`}><Trash2 className="w-3.5 h-3.5" /> {tr("حذف السؤال")}</button>
                                    )}
                                    {user.id !== q.asker_id && q.status === "approved" && (
                                        <button onClick={() => report(q, "question")} className={actionBtn}><Flag className="w-3.5 h-3.5" /> {tr("الإبلاغ عن السؤال")}</button>
                                    )}
                                    {!isSeller && q.answer?.status === "approved" && (
                                        <button onClick={() => report(q, "answer")} className={actionBtn}><Flag className="w-3.5 h-3.5" /> {tr("إبلاغ")}</button>
                                    )}
                                </div>
                            )}
                        </div>
                    ))}
                    {hasMore && (
                        <button onClick={loadMore} disabled={loadingMore}
                            data-testid="listing-questions-more"
                            className="w-full rounded-xl py-2.5 bg-[var(--surface)] text-[var(--primary)] font-arabic font-bold text-sm disabled:opacity-50">
                            {loadingMore ? tr("جارٍ النشر...") : tr("عرض المزيد")}
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}
