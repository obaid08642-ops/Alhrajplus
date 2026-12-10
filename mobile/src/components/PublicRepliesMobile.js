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
export default function PublicRepliesMobile({ listing, navigation, onLayout, focusQuestionId }) {
    const { t } = useI18n();
    const { user } = useAuth();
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
    const listingId = listing?.id;
    const countryCode = listing?.country_code;
    const isSeller = !!user && user.id === listing?.user_id;

    const load = useCallback(async (offset = 0) => {
        if (!listingId) return;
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
            setError("");
            return page;
        } catch (e) {
            setError(e?.response?.data?.detail || t("تعذر تحميل الأسئلة"));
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
            const { data } = await api.post(`/listings/${listingId}/questions`,
                { text, client_question_id },
                { params: countryCode ? { country_code: countryCode } : {} });
            setQuestionText("");
            setClientId("");
            if (data?.status === "pending") Alert.alert(t("تم"), t("تم إرسال سؤالك وهو بانتظار المراجعة"));
            const page = await load();
            if (data?.id && !page.some((q) => q.id === data.id)) {
                setItems((prev) => prev.some((q) => q.id === data.id)
                    ? prev : [...prev, data]);
            }
        } catch (e) {
            setError(e?.response?.data?.detail || t("تعذر إرسال السؤال"));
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
            if (data?.answer?.status === "pending") Alert.alert(t("تم"), t("تم إرسال إجابتك وهي بانتظار المراجعة"));
            setAnswerDrafts((d) => ({ ...d, [question.id]: "" }));
            await load();
        } catch (e) {
            setError(e?.response?.data?.detail || t("تعذر إرسال الإجابة"));
        } finally {
            setAnswerBusy("");
        }
    };

    const act = async (fn) => {
        try { await fn(); await load(); }
        catch (e) { setError(e?.response?.data?.detail || t("تعذر تحميل الأسئلة")); }
    };
    const hide = (q) => act(() => api.post(`/listing-questions/${q.id}/hide`));
    const unhide = (q) => act(() => api.post(`/listing-questions/${q.id}/unhide`));
    const remove = (q) => Alert.alert(t("حذف السؤال"), t("هل تريد حذف سؤالك؟"), [
        { text: t("إلغاء"), style: "cancel" },
        { text: t("حذف"), style: "destructive", onPress: () => act(() => api.delete(`/listing-questions/${q.id}`)) },
    ]);
    const removeAnswer = (q) => act(() => api.delete(`/listing-questions/${q.id}/answer`));
    const report = (q, target) => Alert.alert(t("الإبلاغ عن السؤال"), t("تم استلام بلاغك"), [
        { text: t("إلغاء"), style: "cancel" },
        { text: t("إبلاغ"), style: "destructive", onPress: () => act(async () => {
            await api.post(`/listing-questions/${q.id}/report`, { reason: "inappropriate_content", target });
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
                <TouchableOpacity onPress={() => navigation.navigate("Login")} style={styles.login}>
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
                        <Text style={styles.author}>{q.author?.name || t("مستخدم")}</Text>
                        {q.author?.verified && <CheckCircle2 size={13} color={theme.colors.primary} />}
                        {q.status === "pending" && <Text style={styles.badge}>{t("بانتظار المراجعة")}</Text>}
                        {q.status === "hidden" && <Text style={styles.badge}>{t("سؤال مخفي")}</Text>}
                    </View>
                    <Text style={styles.body}>{q.text}</Text>
                    {q.answer?.text ? (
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
                            <TextInput value={answerDrafts[q.id] || ""}
                                onChangeText={(v) => setAnswerDrafts((d) => ({ ...d, [q.id]: v }))}
                                maxLength={1000} placeholder={t("اكتب إجابتك للجميع...")}
                                placeholderTextColor={theme.colors.textMuted}
                                style={[styles.input, styles.answerInput]} multiline
                                testID={`mobile-answer-input-${q.id}`} />
                            <TouchableOpacity onPress={() => submitAnswer(q)}
                                disabled={answerBusy === q.id || !(answerDrafts[q.id] || "").trim()}
                                style={[styles.submit, (answerBusy === q.id || !(answerDrafts[q.id] || "").trim()) && { opacity: 0.5 }]}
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
                            {isSeller && q.answer?.text ? (
                                <TouchableOpacity onPress={() => removeAnswer(q)} style={styles.action}>
                                    <Trash2 size={14} color="#DC2626" /><Text style={[styles.actionText, { color: "#DC2626" }]}>{t("حذف")}</Text>
                                </TouchableOpacity>
                            ) : null}
                            {user.id === q.asker_id && (
                                <TouchableOpacity onPress={() => remove(q)} style={styles.action}>
                                    <Trash2 size={14} color="#DC2626" /><Text style={[styles.actionText, { color: "#DC2626" }]}>{t("حذف السؤال")}</Text>
                                </TouchableOpacity>
                            )}
                            {user.id !== q.asker_id && q.status === "approved" && (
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
