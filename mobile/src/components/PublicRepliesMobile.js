import { useCallback, useEffect, useRef, useState } from "react";
import { showFeedback } from "../feedbackStore";
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { CheckCircle2, Eye, EyeOff, Flag, Trash2 } from "lucide-react-native";
import api from "../api";
import { theme } from "../theme";
import { useAuth } from "../AuthContext";
import { useI18n } from "../I18nContext";
import ReportDialogMobile from "./ReportDialogMobile";
import { colors } from "../theme";
import { useThemeMode } from "../ThemeContext";

// Public Replies — moderated public Q&A (mobile parity with web
// PublicReplies): question to the seller, one seller answer, pending
// rows visible only to their author, seller can hide. Distinct from
// comments below it on the detail screen.

// __HELPERS_START__
// Question payloads arrive from the API: only plain rows with usable
// ids/text may render or be acted on (null/string rows crashed on
// q.id, object author/text crashed Text, string-false verified/
// has_more showed the check/more button, object error detail crashed
// Text, unencoded ids and object country_code hit API paths/params).
export function replyRecordOf(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}
export function replyIdOf(v) {
  if (typeof v === "number" && Number.isSafeInteger(v) && v > 0) return String(v);
  if (typeof v !== "string") return null;
  const id = v.trim();
  return id && id.length <= 128 && !/[\s\u0000-\u001f\u007f]/.test(id) ? id : null;
}
export function replyTextOf(v, max = 2000) {
  return typeof v === "string" ? v.slice(0, max) : "";
}
export function replyRowOf(q) {
  const rec = replyRecordOf(q);
  const id = replyIdOf(rec.id);
  if (!id) return null;
  const author = replyRecordOf(rec.author);
  const answer = replyRecordOf(rec.answer);
  return {
    ...rec, id,
    text: replyTextOf(rec.text),
    status: typeof rec.status === "string" ? rec.status : "",
    asker_id: replyIdOf(rec.asker_id),
    author: { name: replyTextOf(author.name, 80), verified: author.verified === true },
    answer: replyTextOf(answer.text) ? { text: replyTextOf(answer.text, 4000), status: typeof answer.status === "string" ? answer.status : "" } : null,
  };
}
export function replyRowsOf(v) {
  if (!Array.isArray(v)) return [];
  const out = []; const seen = new Set();
  for (const q of v.slice(0, 200)) {
    const row = replyRowOf(q);
    if (row && !seen.has(row.id)) { seen.add(row.id); out.push(row); }
    if (out.length >= 100) break;
  }
  return out;
}
export function replyTotalOf(v) {
  return typeof v === "number" && Number.isFinite(v) ? Math.min(1000000, Math.max(0, Math.floor(v))) : 0;
}
export function replyCountryOf(v) {
  return typeof v === "string" && /^[A-Za-z]{2,8}$/.test(v) ? v : null;
}
export function replyErrorOf(e, fallback) {
  const detail = replyRecordOf(replyRecordOf(e).response).data;
  const msg = replyTextOf(replyRecordOf(detail).detail, 300);
  return msg || fallback;
}
// __HELPERS_END__

export default function PublicRepliesMobile(props) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
    const listing = replyRecordOf(props?.listing);
    const navigation = props?.navigation;
    const onLayout = typeof props?.onLayout === "function" ? props.onLayout : undefined;
    const focusQuestionId = replyIdOf(props?.focusQuestionId);
    const { t: tFn } = useI18n();
    const t = (v) => { try { const r = typeof tFn === "function" ? tFn(v) : v; return typeof r === "string" ? r : v; } catch (_) { return v; } };
    const auth = replyRecordOf(useAuth());
    const user = auth.user && typeof auth.user === "object" && !Array.isArray(auth.user) ? auth.user : null;
    const [items, setItems] = useState([]);
    const [reportTarget, setReportTarget] = useState(null);
    const [total, setTotal] = useState(0);
    const [hasMore, setHasMore] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const [error, setError] = useState("");
    const [questionText, setQuestionText] = useState("");
    const [clientId, setClientId] = useState("");
    const [busy, setBusy] = useState(false);
    const [answerDrafts, setAnswerDrafts] = useState({});
    const [answerBusy, setAnswerBusy] = useState("");
    const [loading, setLoading] = useState(true);
    const seqRef = useRef(0); const moreRef = useRef(false);
    const submitRef = useRef(false); const answerRef = useRef(""); const actRef = useRef(false);
    const countRef = useRef(0);
    const listingId = replyIdOf(listing.id);
    const countryCode = replyCountryOf(listing.country_code);
    const isSeller = !!user && replyIdOf(user.id) !== null && replyIdOf(user.id) === replyIdOf(listing.user_id);

    const load = useCallback(async (offset = 0) => {
        if (!listingId) { setLoading(false); return []; }
        const seq = ++seqRef.current;
        try {
            const safeOffset = typeof offset === "number" && Number.isFinite(offset) ? Math.min(100000, Math.max(0, Math.floor(offset))) : 0;
            const { data } = await api.get(`/listings/${encodeURIComponent(listingId)}/questions`, {
                params: { ...(countryCode ? { country_code: countryCode } : {}),
                          offset: safeOffset },
            });
            if (seq !== seqRef.current) return [];
            const page = replyRowsOf(replyRecordOf(data).items);
            setItems((prev) => {
                const next = safeOffset ? [...prev, ...page.filter((q) => !prev.some((x) => x.id === q.id))] : page;
                countRef.current = next.length; return next;
            });
            setTotal(replyTotalOf(replyRecordOf(data).total));
            setHasMore(replyRecordOf(data).has_more === true);
            setError("");
            return page;
        } catch (e) {
            if (seq !== seqRef.current) return [];
            setError(replyErrorOf(e, t("تعذر تحميل الأسئلة")));
            return [];
        } finally {
            if (seq === seqRef.current) { setLoading(false); setLoadingMore(false); moreRef.current = false; }
        }
    }, [listingId, countryCode]);

    const loadMore = () => {
        if (moreRef.current || !hasMore) return;
        moreRef.current = true;
        setLoadingMore(true);
        load(countRef.current);
    };

    useEffect(() => { load(); }, [load]);

    const submitQuestion = async () => {
        const text = replyTextOf(questionText, 500).trim();
        if (!text || !listingId || submitRef.current) return;
        submitRef.current = true;
        const client_question_id = clientId || `mobile-question-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        setClientId(client_question_id);
        setBusy(true);
        try {
            const { data } = await api.post(`/listings/${encodeURIComponent(listingId)}/questions`,
                { text, client_question_id },
                { params: countryCode ? { country_code: countryCode } : {} });
            setQuestionText("");
            setClientId("");
            if (replyRecordOf(data).status === "pending") showFeedback(t("تم"), t("تم إرسال سؤالك وهو بانتظار المراجعة"));
            const page = await load();
            const created = replyRowOf(data);
            if (created && !page.some((q) => q.id === created.id)) {
                setItems((prev) => prev.some((q) => q.id === created.id)
                    ? prev : [...prev, created]);
            }
        } catch (e) {
            setError(replyErrorOf(e, t("تعذر إرسال السؤال")));
        } finally {
            submitRef.current = false; setBusy(false);
        }
    };

    const submitAnswer = async (question) => {
        const qid = replyIdOf(replyRecordOf(question).id);
        const text = replyTextOf(answerDrafts[qid], 1000).trim();
        if (!qid || !text || answerRef.current) return;
        answerRef.current = qid; setAnswerBusy(qid);
        try {
            const { data } = await api.post(`/listing-questions/${encodeURIComponent(qid)}/answer`, { text });
            if (replyRecordOf(replyRecordOf(data).answer).status === "pending") showFeedback(t("تم"), t("تم إرسال إجابتك وهي بانتظار المراجعة"));
            setAnswerDrafts((d) => ({ ...d, [qid]: "" }));
            await load();
        } catch (e) {
            setError(replyErrorOf(e, t("تعذر إرسال الإجابة")));
        } finally {
            answerRef.current = ""; setAnswerBusy("");
        }
    };

    const act = async (fn) => {
        if (actRef.current || typeof fn !== "function") return;
        actRef.current = true;
        try { await fn(); await load(); }
        catch (e) { setError(replyErrorOf(e, t("تعذر تحميل الأسئلة"))); }
        finally { actRef.current = false; }
    };
    const hide = (q) => { const id = replyIdOf(replyRecordOf(q).id); if (id) act(() => api.post(`/listing-questions/${encodeURIComponent(id)}/hide`)); };
    const unhide = (q) => { const id = replyIdOf(replyRecordOf(q).id); if (id) act(() => api.post(`/listing-questions/${encodeURIComponent(id)}/unhide`)); };
    const remove = (q) => showFeedback(t("حذف السؤال"), t("هل تريد حذف سؤالك؟"), [
        { text: t("إلغاء"), style: "cancel" },
        { text: t("حذف"), style: "destructive", onPress: () => { const id = replyIdOf(replyRecordOf(q).id); if (id) act(() => api.delete(`/listing-questions/${encodeURIComponent(id)}`)); } },
    ]);
    const removeAnswer = (q) => showFeedback(t("حذف"), t("هل تريد حذف سؤالك؟"), [
        { text: t("إلغاء"), style: "cancel" },
        { text: t("حذف"), style: "destructive", onPress: () => { const id = replyIdOf(replyRecordOf(q).id); if (id) act(() => api.delete(`/listing-questions/${encodeURIComponent(id)}/answer`)); } },
    ]);
    const report = (q, target) => {
        const id = replyIdOf(replyRecordOf(q).id);
        const rec = replyRecordOf(q);
        const preview = target === "answer"
            ? replyTextOf(replyRecordOf(rec.answer).text, 500)
            : replyTextOf(rec.text, 500);
        if (id) setReportTarget({ id, target, preview });
    };

    return (
        <View onLayout={onLayout} testID="mobile-public-replies">
            <ReportDialogMobile visible={!!reportTarget}
                contextPreview={reportTarget?.preview || ""}
                title={t("الإبلاغ عن السؤال")} initialReason="offensive"
                onClose={() => setReportTarget(null)}
                onSubmit={async (reason, details) => {
                    const target = reportTarget;
                    if (!target?.id) throw new Error("question_id_missing");
                    try {
                        await api.post(`/listing-questions/${encodeURIComponent(target.id)}/report`,
                            { reason, details, target: target.target });
                        showFeedback(t("تم"), t("تم استلام بلاغك"));
                    } catch (e) {
                        setError(replyErrorOf(e, t("تعذر إرسال البلاغ")));
                        showFeedback(t("خطأ"), t("تعذر إرسال البلاغ"));
                        throw e;
                    }
                }} />
            <Text style={styles.sectionTitle}>{t("أسئلة وأجوبة")}{total ? ` (${total})` : ""}</Text>
            {!isSeller && (user ? (
                <View style={styles.composer}>
                    <TextInput value={questionText} onChangeText={(v) => setQuestionText(replyTextOf(v, 500))} maxLength={500} accessibilityLabel={t("اسأل البائع سؤالًا عامًا...")}
                        placeholder={t("اسأل البائع سؤالًا عامًا...")}
                        placeholderTextColor={palette.textMuted}
                        style={styles.input} multiline testID="mobile-question-input" />
                    <TouchableOpacity onPress={submitQuestion} accessibilityRole="button" accessibilityLabel={t("إرسال السؤال")} accessibilityState={{ disabled: busy || !questionText.trim(), busy }} disabled={busy || !questionText.trim()}
                        style={[styles.submit, (busy || !questionText.trim()) && { opacity: 0.5 }]}
                        testID="mobile-question-submit">
                        <Text style={styles.submitText}>{busy ? t("جارٍ النشر...") : t("إرسال السؤال")}</Text>
                    </TouchableOpacity>
                </View>
            ) : (
                <TouchableOpacity onPress={() => { try { navigation?.navigate?.("Login"); } catch (_) {} }} accessibilityRole="button" accessibilityLabel={t("سجل الدخول لطرح سؤال")} style={styles.login}>
                    <Text style={styles.loginText}>{t("سجل الدخول لطرح سؤال")}</Text>
                </TouchableOpacity>
            ))}
            {error ? (
                <View style={styles.errorRow}>
                    <Text style={styles.errorText}>{error}</Text>
                    <TouchableOpacity onPress={() => load()} accessibilityRole="button" accessibilityLabel={t("إعادة المحاولة")}><Text style={styles.retry}>{t("إعادة المحاولة")}</Text></TouchableOpacity>
                </View>
            ) : null}
            {items.length === 0 && !error && !loading ? (
                <Text style={styles.empty}>{t("لا توجد أسئلة بعد")}{!isSeller ? ` — ${t("كن أول من يسأل البائع عن هذا الإعلان")}` : ""}</Text>
            ) : items.map((q) => (
                <View key={q.id} style={[styles.card, focusQuestionId === q.id && styles.focused]}>
                    <View style={styles.meta}>
                        <Text style={styles.author}>{q.author.name || t("مستخدم")}</Text>
                        {q.author.verified && <CheckCircle2 size={16} color={theme.colors.primary} />}
                        {q.status === "pending" && <Text style={styles.badge}>{t("بانتظار المراجعة")}</Text>}
                        {q.status === "hidden" && <Text style={styles.badge}>{t("سؤال مخفي")}</Text>}
                    </View>
                    <Text style={styles.body}>{q.text}</Text>
                    {q.answer ? (
                        <View style={styles.answer}>
                            <View style={styles.meta}>
                                <Text style={styles.answerLabel}>{t("إجابة البائع")}</Text>
                                {q.answer.status === "pending" && <Text style={styles.badge}>{t("بانتظار المراجعة")}</Text>}
                            </View>
                            <Text style={styles.body}>{q.answer.text}</Text>
                        </View>
                    ) : q.status === "approved" ? (
                        <Text style={styles.waiting}>{t("بانتظار إجابة البائع")}</Text>
                    ) : null}
                    {isSeller && q.status === "approved" && (
                        <View style={styles.composer}>
                            <TextInput value={replyTextOf(answerDrafts[q.id], 1000)}
                                onChangeText={(v) => setAnswerDrafts((d) => ({ ...d, [q.id]: replyTextOf(v, 1000) }))} accessibilityLabel={t("اكتب إجابتك للجميع...")}
                                maxLength={1000} placeholder={t("اكتب إجابتك للجميع...")}
                                placeholderTextColor={theme.colors.textMuted}
                                style={[styles.input, styles.answerInput]} multiline
                                testID={`mobile-answer-input-${q.id}`} />
                            <TouchableOpacity onPress={() => submitAnswer(q)} accessibilityRole="button" accessibilityLabel={t("إرسال الإجابة")} accessibilityState={{ disabled: answerBusy === q.id || !replyTextOf(answerDrafts[q.id], 1000).trim(), busy: answerBusy === q.id }}
                                disabled={answerBusy === q.id || !replyTextOf(answerDrafts[q.id], 1000).trim()}
                                style={[styles.submit, (answerBusy === q.id || !replyTextOf(answerDrafts[q.id], 1000).trim()) && { opacity: 0.5 }]}
                                testID={`mobile-answer-submit-${q.id}`}>
                                <Text style={styles.submitText}>{answerBusy === q.id ? t("جارٍ النشر...") : t("إرسال الإجابة")}</Text>
                            </TouchableOpacity>
                        </View>
                    )}
                    {user && (
                        <View style={styles.actions}>
                            {isSeller && q.status === "approved" && (
                                <TouchableOpacity onPress={() => hide(q)} accessibilityRole="button" accessibilityLabel={t("إخفاء السؤال")} style={styles.action}>
                                    <EyeOff size={16} color={theme.colors.textMuted} /><Text style={styles.actionText}>{t("إخفاء السؤال")}</Text>
                                </TouchableOpacity>
                            )}
                            {isSeller && q.status === "hidden" && (
                                <TouchableOpacity onPress={() => unhide(q)} accessibilityRole="button" accessibilityLabel={t("إظهار السؤال")} style={styles.action}>
                                    <Eye size={16} color={theme.colors.textMuted} /><Text style={styles.actionText}>{t("إظهار السؤال")}</Text>
                                </TouchableOpacity>
                            )}
                            {isSeller && q.answer ? (
                                <TouchableOpacity onPress={() => removeAnswer(q)} accessibilityRole="button" accessibilityLabel={t("حذف")} style={styles.action}>
                                    <Trash2 size={16} color={colors.danger} /><Text style={[styles.actionText, { color: colors.danger }]}>{t("حذف")}</Text>
                                </TouchableOpacity>
                            ) : null}
                            {replyIdOf(user.id) !== null && replyIdOf(user.id) === q.asker_id && (
                                <TouchableOpacity onPress={() => remove(q)} accessibilityRole="button" accessibilityLabel={t("حذف السؤال")} style={styles.action}>
                                    <Trash2 size={16} color={colors.danger} /><Text style={[styles.actionText, { color: colors.danger }]}>{t("حذف السؤال")}</Text>
                                </TouchableOpacity>
                            )}
                            {replyIdOf(user.id) !== q.asker_id && q.status === "approved" && (
                                <TouchableOpacity onPress={() => report(q, "question")} accessibilityRole="button" accessibilityLabel={t("الإبلاغ عن السؤال")} style={styles.action}>
                                    <Flag size={16} color={theme.colors.textMuted} /><Text style={styles.actionText}>{t("الإبلاغ عن السؤال")}</Text>
                                </TouchableOpacity>
                            )}
                            {!isSeller && q.answer?.status === "approved" && (
                                <TouchableOpacity onPress={() => report(q, "answer")} accessibilityRole="button" accessibilityLabel={t("إبلاغ")} style={styles.action}>
                                    <Flag size={16} color={theme.colors.textMuted} /><Text style={styles.actionText}>{t("إبلاغ")}</Text>
                                </TouchableOpacity>
                            )}
                        </View>
                    )}
                </View>
            ))}
            {hasMore ? (
                <TouchableOpacity onPress={loadMore} accessibilityRole="button" accessibilityLabel={t("عرض المزيد")} accessibilityState={{ disabled: loadingMore, busy: loadingMore }} disabled={loadingMore}
                    style={[styles.login, loadingMore && { opacity: 0.5 }]}
                    testID="mobile-questions-more">
                    <Text style={styles.loginText}>
                        {loadingMore ? t("جارٍ النشر...") : t("عرض المزيد")}
                    </Text>
                </TouchableOpacity>
            ) : null}
        </View>
    );
}

const makeStyles_styles = (palette) => StyleSheet.create({
    sectionTitle: { marginTop: 18, marginBottom: 8, color: palette.text, fontWeight: "900", fontSize: 16 },
    composer: { flexDirection: "row", alignItems: "flex-end", gap: 8, marginBottom: 12 },
    input: { flex: 1, minHeight: 48, maxHeight: 110, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10, backgroundColor: palette.surfaceElevated, color: palette.text, textAlign: "auto" },
    answerInput: { backgroundColor: palette.surface },
    submit: { backgroundColor: palette.primary, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12 },
    submitText: { color: palette.primaryFg, fontWeight: "700", fontSize: 12 },
    login: { borderRadius: 14, paddingVertical: 12, marginBottom: 12, backgroundColor: palette.surfaceElevated, alignItems: "center" },
    loginText: { color: palette.primaryText, fontWeight: "700", fontSize: 14 },
    errorRow: { flexDirection: "row", justifyContent: "space-between", gap: 8, marginBottom: 8 },
    errorText: { color: palette.danger, fontSize: 12, flex: 1 },
    retry: { color: palette.primaryText, fontWeight: "700", fontSize: 12 },
    empty: { color: palette.textMuted, fontSize: 14, marginBottom: 8 },
    card: { backgroundColor: palette.surfaceElevated, borderRadius: 14, padding: 12, marginBottom: 8 },
    focused: { borderWidth: 2, borderColor: palette.primary },
    meta: { flexDirection: "row", alignItems: "center", gap: 5, marginBottom: 5, flexWrap: "wrap" },
    author: { color: palette.text, fontWeight: "700", fontSize: 12 },
    badge: { color: palette.warning, fontWeight: "700", fontSize: 12 },
    body: { color: palette.text, fontSize: 14, lineHeight: 19 },
    answer: { marginTop: 8, marginStart: 12, borderStartWidth: 2, borderStartColor: palette.primary, paddingStart: 10 },
    answerLabel: { color: palette.primaryText, fontWeight: "700", fontSize: 12 },
    waiting: { color: palette.textMuted, fontSize: 12, marginTop: 4 },
    actions: { flexDirection: "row", flexWrap: "wrap", gap: 14, marginTop: 8 },
    action: { flexDirection: "row", alignItems: "center", gap: 4 },
    actionText: { color: palette.textMuted, fontWeight: "700", fontSize: 12 },
});
