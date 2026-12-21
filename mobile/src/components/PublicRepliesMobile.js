import { useCallback, useEffect, useState } from "react";
import { Alert, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { CheckCircle2, Eye, EyeOff, Flag, Trash2 } from "lucide-react-native";
import api from "../api";
import { theme } from "../theme";
import { useAuth } from "../AuthContext";
import { useI18n } from "../I18nContext";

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

export default function PublicRepliesMobile(props) {
    const listing = replyRecordOf(props?.listing);
    const navigation = props?.navigation;
    const onLayout = typeof props?.onLayout === "function" ? props.onLayout : undefined;
    const focusQuestionId = replyIdOf(props?.focusQuestionId);
    const { t: tFn } = useI18n();
    const t = (v) => { try { const r = typeof tFn === "function" ? tFn(v) : v; return typeof r === "string" ? r : v; } catch (_) { return v; } };
    const auth = replyRecordOf(useAuth());
    const user = auth.user && typeof auth.user === "object" && !Array.isArray(auth.user) ? auth.user : null;
    const [items, setItems] = useState([]);
    const [total, setTotal] = useState(0);
    const [hasMore, setHasMore] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const [error, setError] = useState("");
    const [questionText, setQuestionText] = useState("");
    const [clientId, setClientId] = useState("");
    const [busy, setBusy] = useState(false);
    const [answerDrafts, setAnswerDrafts] = useState({});
    const [answerBusy, setAnswerBusy] = useState("");
    const listingId = replyIdOf(listing.id);
    const countryCode = replyCountryOf(listing.country_code);
    const isSeller = !!user && replyIdOf(user.id) !== null && replyIdOf(user.id) === replyIdOf(listing.user_id);

    const load = useCallback(async (offset = 0) => {
        if (!listingId) return;
        try {
            const safeOffset = typeof offset === "number" && Number.isFinite(offset) ? Math.min(100000, Math.max(0, Math.floor(offset))) : 0;
            const { data } = await api.get(`/listings/${encodeURIComponent(listingId)}/questions`, {
                params: { ...(countryCode ? { country_code: countryCode } : {}),
                          offset: safeOffset },
            });
            const page = replyRowsOf(replyRecordOf(data).items);
            setItems((prev) => safeOffset
                ? [...prev, ...page.filter((q) => !prev.some((x) => x.id === q.id))]
                : page);
            setTotal(replyTotalOf(replyRecordOf(data).total));
            setHasMore(replyRecordOf(data).has_more === true);
            setError("");
            return page;
        } catch (e) {
            setError(replyErrorOf(e, t("تعذر تحميل الأسئلة")));
            return [];
        } finally {
            setLoadingMore(false);
        }
    }, [listingId, countryCode]);

    const loadMore = () => {
        if (loadingMore) return;
        setLoadingMore(true);
        load(items.length);
    };

    useEffect(() => { load(); }, [load]);

    const submitQuestion = async () => {
        const text = questionText.trim();
        if (!text || busy) return;
        const client_question_id = clientId || `mobile-question-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        setClientId(client_question_id);
        setBusy(true);
        try {
            if (!listingId) return;
            const { data } = await api.post(`/listings/${encodeURIComponent(listingId)}/questions`,
                { text, client_question_id },
                { params: countryCode ? { country_code: countryCode } : {} });
            setQuestionText("");
            setClientId("");
            if (replyRecordOf(data).status === "pending") Alert.alert(t("تم"), t("تم إرسال سؤالك وهو بانتظار المراجعة"));
            const page = await load();
            const created = replyRowOf(data);
            if (created && !page.some((q) => q.id === created.id)) {
                setItems((prev) => prev.some((q) => q.id === created.id)
                    ? prev : [...prev, created]);
            }
        } catch (e) {
            setError(replyErrorOf(e, t("تعذر إرسال السؤال")));
        } finally {
            setBusy(false);
        }
    };

    const submitAnswer = async (question) => {
        const qid = replyIdOf(replyRecordOf(question).id);
        const text = replyTextOf(answerDrafts[qid], 1000).trim();
        if (!qid || !text || answerBusy) return;
        setAnswerBusy(qid);
        try {
            const { data } = await api.post(`/listing-questions/${encodeURIComponent(qid)}/answer`, { text });
            if (replyRecordOf(replyRecordOf(data).answer).status === "pending") Alert.alert(t("تم"), t("تم إرسال إجابتك وهي بانتظار المراجعة"));
            setAnswerDrafts((d) => ({ ...d, [qid]: "" }));
            await load();
        } catch (e) {
            setError(replyErrorOf(e, t("تعذر إرسال الإجابة")));
        } finally {
            setAnswerBusy("");
        }
    };

    const act = async (fn) => {
        try { await fn(); await load(); }
        catch (e) { setError(replyErrorOf(e, t("تعذر تحميل الأسئلة"))); }
    };
    const hide = (q) => { const id = replyIdOf(replyRecordOf(q).id); if (id) act(() => api.post(`/listing-questions/${encodeURIComponent(id)}/hide`)); };
    const unhide = (q) => { const id = replyIdOf(replyRecordOf(q).id); if (id) act(() => api.post(`/listing-questions/${encodeURIComponent(id)}/unhide`)); };
    const remove = (q) => Alert.alert(t("حذف السؤال"), t("هل تريد حذف سؤالك؟"), [
        { text: t("إلغاء"), style: "cancel" },
        { text: t("حذف"), style: "destructive", onPress: () => { const id = replyIdOf(replyRecordOf(q).id); if (id) act(() => api.delete(`/listing-questions/${encodeURIComponent(id)}`)); } },
    ]);
    const removeAnswer = (q) => { const id = replyIdOf(replyRecordOf(q).id); if (id) act(() => api.delete(`/listing-questions/${encodeURIComponent(id)}/answer`)); };
    const report = (q, target) => Alert.alert(t("الإبلاغ عن السؤال"), t("تم استلام بلاغك"), [
        { text: t("إلغاء"), style: "cancel" },
        { text: t("إبلاغ"), style: "destructive", onPress: () => act(async () => {
            const id = replyIdOf(replyRecordOf(q).id); if (!id) return;
            await api.post(`/listing-questions/${encodeURIComponent(id)}/report`, { reason: "inappropriate_content", target });
            Alert.alert(t("تم"), t("تم استلام بلاغك"));
        }) },
    ]);

    return (
        <View onLayout={onLayout} testID="mobile-public-replies">
            <Text style={styles.sectionTitle}>{t("أسئلة وأجوبة")}{total ? ` (${total})` : ""}</Text>
            {!isSeller && (user ? (
                <View style={styles.composer}>
                    <TextInput value={questionText} onChangeText={setQuestionText} maxLength={500}
                        placeholder={t("اسأل البائع سؤالًا عامًا...")}
                        placeholderTextColor={theme.colors.textMuted}
                        style={styles.input} multiline testID="mobile-question-input" />
                    <TouchableOpacity onPress={submitQuestion} disabled={busy || !questionText.trim()}
                        style={[styles.submit, (busy || !questionText.trim()) && { opacity: 0.5 }]}
                        testID="mobile-question-submit">
                        <Text style={styles.submitText}>{busy ? t("جارٍ النشر...") : t("إرسال السؤال")}</Text>
                    </TouchableOpacity>
                </View>
            ) : (
                <TouchableOpacity onPress={() => { try { navigation?.navigate?.("Login"); } catch (_) {} }} style={styles.login}>
                    <Text style={styles.loginText}>{t("سجل الدخول لطرح سؤال")}</Text>
                </TouchableOpacity>
            ))}
            {error ? (
                <View style={styles.errorRow}>
                    <Text style={styles.errorText}>{error}</Text>
                    <TouchableOpacity onPress={load}><Text style={styles.retry}>{t("إعادة المحاولة")}</Text></TouchableOpacity>
                </View>
            ) : null}
            {items.length === 0 && !error ? (
                <Text style={styles.empty}>{t("لا توجد أسئلة بعد")}{!isSeller ? ` — ${t("كن أول من يسأل البائع عن هذا الإعلان")}` : ""}</Text>
            ) : items.map((q) => (
                <View key={q.id} style={[styles.card, focusQuestionId === q.id && styles.focused]}>
                    <View style={styles.meta}>
                        <Text style={styles.author}>{q.author.name || t("مستخدم")}</Text>
                        {q.author.verified && <CheckCircle2 size={13} color={theme.colors.primary} />}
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
                                onChangeText={(v) => setAnswerDrafts((d) => ({ ...d, [q.id]: v }))}
                                maxLength={1000} placeholder={t("اكتب إجابتك للجميع...")}
                                placeholderTextColor={theme.colors.textMuted}
                                style={[styles.input, styles.answerInput]} multiline
                                testID={`mobile-answer-input-${q.id}`} />
                            <TouchableOpacity onPress={() => submitAnswer(q)}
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
                                <TouchableOpacity onPress={() => hide(q)} style={styles.action}>
                                    <EyeOff size={14} color={theme.colors.textMuted} /><Text style={styles.actionText}>{t("إخفاء السؤال")}</Text>
                                </TouchableOpacity>
                            )}
                            {isSeller && q.status === "hidden" && (
                                <TouchableOpacity onPress={() => unhide(q)} style={styles.action}>
                                    <Eye size={14} color={theme.colors.textMuted} /><Text style={styles.actionText}>{t("إظهار السؤال")}</Text>
                                </TouchableOpacity>
                            )}
                            {isSeller && q.answer ? (
                                <TouchableOpacity onPress={() => removeAnswer(q)} style={styles.action}>
                                    <Trash2 size={14} color="#DC2626" /><Text style={[styles.actionText, { color: "#DC2626" }]}>{t("حذف")}</Text>
                                </TouchableOpacity>
                            ) : null}
                            {replyIdOf(user.id) !== null && replyIdOf(user.id) === q.asker_id && (
                                <TouchableOpacity onPress={() => remove(q)} style={styles.action}>
                                    <Trash2 size={14} color="#DC2626" /><Text style={[styles.actionText, { color: "#DC2626" }]}>{t("حذف السؤال")}</Text>
                                </TouchableOpacity>
                            )}
                            {replyIdOf(user.id) !== q.asker_id && q.status === "approved" && (
                                <TouchableOpacity onPress={() => report(q, "question")} style={styles.action}>
                                    <Flag size={14} color={theme.colors.textMuted} /><Text style={styles.actionText}>{t("الإبلاغ عن السؤال")}</Text>
                                </TouchableOpacity>
                            )}
                            {!isSeller && q.answer?.status === "approved" && (
                                <TouchableOpacity onPress={() => report(q, "answer")} style={styles.action}>
                                    <Flag size={14} color={theme.colors.textMuted} /><Text style={styles.actionText}>{t("إبلاغ")}</Text>
                                </TouchableOpacity>
                            )}
                        </View>
                    )}
                </View>
            ))}
            {hasMore ? (
                <TouchableOpacity onPress={loadMore} disabled={loadingMore}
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

const styles = StyleSheet.create({
    sectionTitle: { marginTop: 18, marginBottom: 8, color: theme.colors.text, fontWeight: "900", fontSize: 16 },
    composer: { flexDirection: "row", alignItems: "flex-end", gap: 8, marginBottom: 12 },
    input: { flex: 1, minHeight: 44, maxHeight: 110, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10, backgroundColor: theme.colors.surfaceElevated, color: theme.colors.text, textAlign: "right" },
    answerInput: { backgroundColor: theme.colors.surface },
    submit: { backgroundColor: theme.colors.primary, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12 },
    submitText: { color: theme.colors.primaryFg, fontWeight: "900", fontSize: 12 },
    login: { borderRadius: 14, paddingVertical: 12, marginBottom: 12, backgroundColor: theme.colors.surfaceElevated, alignItems: "center" },
    loginText: { color: theme.colors.primary, fontWeight: "900", fontSize: 13 },
    errorRow: { flexDirection: "row", justifyContent: "space-between", gap: 8, marginBottom: 8 },
    errorText: { color: "#DC2626", fontSize: 12, flex: 1 },
    retry: { color: theme.colors.primary, fontWeight: "900", fontSize: 12 },
    empty: { color: theme.colors.textMuted, fontSize: 13, marginBottom: 8 },
    card: { backgroundColor: theme.colors.surfaceElevated, borderRadius: 14, padding: 12, marginBottom: 8 },
    focused: { borderWidth: 2, borderColor: theme.colors.primary },
    meta: { flexDirection: "row", alignItems: "center", gap: 5, marginBottom: 5, flexWrap: "wrap" },
    author: { color: theme.colors.text, fontWeight: "900", fontSize: 12 },
    badge: { color: theme.colors.warning, fontWeight: "900", fontSize: 10 },
    body: { color: theme.colors.text, fontSize: 13, lineHeight: 19 },
    answer: { marginTop: 8, marginStart: 12, borderStartWidth: 2, borderStartColor: theme.colors.primary, paddingStart: 10 },
    answerLabel: { color: theme.colors.primary, fontWeight: "900", fontSize: 12 },
    waiting: { color: theme.colors.textMuted, fontSize: 12, marginTop: 4 },
    actions: { flexDirection: "row", flexWrap: "wrap", gap: 14, marginTop: 8 },
    action: { flexDirection: "row", alignItems: "center", gap: 4 },
    actionText: { color: theme.colors.textMuted, fontWeight: "700", fontSize: 12 },
});
