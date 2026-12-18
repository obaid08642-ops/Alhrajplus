// AIAssistantScreen — mirrors web /app/frontend/src/components/AIAssistantWidget.js (as full screen)
import { useEffect, useRef, useState } from "react";
import { View, Text, TextInput, TouchableOpacity, FlatList, ActivityIndicator, KeyboardAvoidingView, Platform, StyleSheet, Modal, ScrollView, Alert } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Send, Bot, Sparkles, RotateCcw, History, Trash2, X } from "lucide-react-native";
import api from "../api";
import { colors, radius } from "../theme";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";
const SESSION_KEY = "hp_ai_session_id";
const HIST_KEY = "hp_ai_history";
async function getSessionId() {
  // Server-issued ids only (round 9): stored id or null; send()
  // persists the id the server returns.
  return (await AsyncStorage.getItem(SESSION_KEY).catch(() => null)) || null;
}
const SUGGESTION_KEYS = ["كيف أنشر إعلاناً جديداً؟", "ما متوسط سعر سيارة كامري 2020؟", "هل البيع آمن؟ نصائح للحماية من الاحتيال"];
export default function AIAssistantScreen() {
  const { t } = useI18n();
  const { palette } = useThemeMode();
  
  const SUGGESTIONS = SUGGESTION_KEYS.map(k => t(k));
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const listRef = useRef(null);
  // Server history (GET /ai/assistant/history?session_id=) is authoritative
  // when it has rows; the on-device copy is the offline fallback.
  const loadServerHistory = async () => {
    setHistoryLoading(true);
    setHistoryError("");
    try {
      const sid = await AsyncStorage.getItem(SESSION_KEY);
      if (!sid) return [];
      const { data } = await api.get("/ai/assistant/history", { params: { session_id: sid, limit: 100 } });
      const rows = (Array.isArray(data) ? data : [])
        .filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.text === "string")
        .map(m => ({ role: m.role, text: m.text, created_at: m.created_at || null }));
      if (rows.length) setMessages(rows);
      return rows;
    } catch (_) {
      setHistoryError(t("تعذر تحميل سجل محادثات المساعد"));
      return [];
    } finally {
      setHistoryLoading(false);
    }
  };
  useEffect(() => {
    (async () => {
      const raw = await AsyncStorage.getItem(HIST_KEY).catch(() => null);
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          // Shape-check like loadServerHistory: a corrupt/legacy stored
          // value that parses to a non-array (or bad rows) would crash
          // messages.slice/map on render.
          if (Array.isArray(parsed)) {
            setMessages(parsed.filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.text === "string"));
          }
        } catch (_) {}
      }
      loadServerHistory();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    AsyncStorage.setItem(HIST_KEY, JSON.stringify(messages.slice(-30))).catch(() => {});
    setTimeout(() => listRef.current?.scrollToEnd({
      animated: true
    }), 100);
  }, [messages]);
  const send = async textOverride => {
    const text = (textOverride ?? input).trim();
    if (!text || busy) return;
    setInput("");
    const next = [...messages, {
      role: "user",
      text
    }];
    setMessages(next);
    setBusy(true);
    try {
      const sid = await getSessionId();
      const lang = (await AsyncStorage.getItem("hp_lang").catch(() => null)) || "ar";
      const {
        data
      } = await api.post("/ai/assistant", {
        message: text,
        session_id: sid || undefined,
        lang
      });
      if (data.session_id) await AsyncStorage.setItem(SESSION_KEY, data.session_id).catch(() => {});
      setMessages([...next, {
        role: "assistant",
        text: data.reply || ""
      }]);
    } catch (e) {
      const err = e.response?.data?.detail || t("تعذر الوصول للمساعد");
      setMessages([...next, {
        role: "assistant",
        text: typeof err === "string" ? err : t("خطأ")
      }]);
    } finally {
      setBusy(false);
    }
  };
  const reset = async () => {
    await AsyncStorage.removeItem(SESSION_KEY).catch(() => {});
    await AsyncStorage.removeItem(HIST_KEY).catch(() => {});
    setMessages([]);
  };
  // DELETE /ai/assistant/history?session_id= erases the server rows for
  // this session; then clear the on-device copy and rotate the session id.
  const deleteHistory = () => {
    Alert.alert(t("حذف سجل المحادثة"), t("سيُحذف سجل هذه المحادثة وتبدأ محادثة جديدة."), [
      { text: t("إلغاء"), style: "cancel" },
      {
        text: t("حذف"), style: "destructive",
        onPress: async () => {
          try {
            const sid = await AsyncStorage.getItem(SESSION_KEY);
            if (sid) await api.delete("/ai/assistant/history", { params: { session_id: sid } });
          } catch (_) {
            Alert.alert(t("خطأ"), t("تعذر حذف سجل محادثات المساعد"));
            return;
          }
          await reset();
          setHistoryOpen(false);
        },
      },
    ]);
  };
  return <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{
    flex: 1,
    backgroundColor: palette.bg
  }}>
            {/* Header */}
            <View style={styles.header}>
                <LinearGradient colors={[colors.primary, colors.accent]} style={StyleSheet.absoluteFillObject} start={{
        x: 0,
        y: 0
      }} end={{
        x: 1,
        y: 1
      }} />
                <View style={styles.headerInner}>
                    <View style={styles.botIcon}><Bot size={20} color={colors.primary} /></View>
                    <View style={{
          flex: 1
        }}>
                        <Text style={styles.headerTitle}>{t("المساعد الذكي")}</Text>
                        <Text style={styles.headerSub}>{t("اسألني عن أي شيء في الحراج بلس")}</Text>
                    </View>
                    <TouchableOpacity onPress={() => { setHistoryOpen(true); loadServerHistory(); }} style={styles.resetBtn} testID="ai-history-btn" accessibilityLabel={t("سجل محادثات المساعد")}>
                            <History size={14} color="#fff" />
                        </TouchableOpacity>
                    {messages.length > 0 && <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("محادثة جديدة")} onPress={reset} style={styles.resetBtn} testID="ai-reset-btn">
                            <RotateCcw size={14} color="#fff" />
                        </TouchableOpacity>}
                </View>
            </View>

            {/* Messages */}
            {messages.length === 0 ? <View style={styles.empty} testID="ai-empty">
                    <Sparkles size={40} color={colors.primary} style={{
        opacity: 0.5
      }} />
                    <Text style={styles.emptyTitle}>{t("اقتراحات سريعة:")}</Text>
                    {SUGGESTIONS.map((s, i) => <TouchableOpacity key={i} onPress={() => send(s)} style={styles.suggBtn} testID={`ai-suggestion-${i}`}>
                            <Text style={styles.suggText}>{s}</Text>
                        </TouchableOpacity>)}
                </View> : <FlatList ref={listRef} data={messages} keyExtractor={(_, i) => String(i)} contentContainerStyle={{
      padding: 12
    }} renderItem={({
      item
    }) => {
      const isUser = item.role === "user";
      return <View style={[styles.bubbleWrap, {
        alignItems: isUser ? "flex-end" : "flex-start"
      }]}>
                                <View style={[styles.bubble, isUser ? styles.userBubble : styles.botBubble]}>
                                    <Text style={[styles.bubbleText, isUser && {
            color: "#fff"
          }]}>{item.text}</Text>
                                </View>
                            </View>;
    }} ListFooterComponent={busy ? <View style={[styles.bubbleWrap, {
      alignItems: "flex-start"
    }]}>
                            <View style={[styles.bubble, styles.botBubble, {
        flexDirection: "row",
        gap: 5,
        alignItems: "center"
      }]}>
                                <ActivityIndicator size="small" color={colors.textMuted} />
                                <Text style={{
          color: colors.textMuted,
          fontSize: 12
        }}>{t("يكتب...")}</Text>
                            </View>
                        </View> : null} />}

            {/* History list / delete */}
            <Modal visible={historyOpen} transparent animationType="fade" onRequestClose={() => setHistoryOpen(false)}>
                <View style={styles.historyBg}>
                    <View style={[styles.historySheet, { backgroundColor: palette.surface }]}>
                        <View style={styles.historyHead}>
                            <Text style={[styles.historyTitle, { color: palette.text }]}>{t("سجل محادثات المساعد")}</Text>
                            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إغلاق")} onPress={() => setHistoryOpen(false)} hitSlop={8} testID="ai-history-close">
                                <X size={18} color={palette.textMuted} />
                            </TouchableOpacity>
                        </View>
                        {historyLoading ? <ActivityIndicator color={colors.primary} style={{ padding: 24 }} testID="ai-history-loading" />
                          : historyError ? <View style={{ padding: 16, gap: 10 }}>
                              <Text style={{ color: "#DC2626", fontSize: 13 }}>{historyError}</Text>
                              <TouchableOpacity onPress={loadServerHistory} testID="ai-history-retry"><Text style={{ color: colors.primary, fontWeight: "900" }}>{t("إعادة المحاولة")}</Text></TouchableOpacity>
                            </View>
                          : messages.length === 0 ? <Text style={{ color: palette.textMuted, fontSize: 13, padding: 16 }} testID="ai-history-empty">{t("لا توجد محادثات سابقة مع المساعد")}</Text>
                          : <ScrollView style={{ maxHeight: 380 }}>
                              {messages.map((m, i) => (
                                <View key={i} style={styles.historyRow} testID={`ai-history-row-${i}`}>
                                    <Text style={[styles.historyRole, { color: m.role === "user" ? colors.primary : palette.textMuted }]}>{m.role === "user" ? t("أنت") : t("المساعد الذكي")}</Text>
                                    <Text style={[styles.historyText, { color: palette.text }]} numberOfLines={3}>{m.text}</Text>
                                </View>
                              ))}
                            </ScrollView>}
                        {messages.length > 0 && <TouchableOpacity onPress={deleteHistory} style={styles.historyDelete} testID="ai-history-delete">
                            <Trash2 size={15} color="#DC2626" />
                            <Text style={styles.historyDeleteText}>{t("حذف سجل المحادثة")}</Text>
                        </TouchableOpacity>}
                    </View>
                </View>
            </Modal>

            {/* Input bar */}
            <View style={styles.inputBar}>
                <TextInput value={input} onChangeText={setInput} placeholder={t("اكتب رسالتك...")} placeholderTextColor={colors.textMuted} style={styles.input} testID="ai-input" editable={!busy} multiline maxLength={2000} />
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إرسال")} onPress={() => send()} testID="ai-send-btn" disabled={busy || !input.trim()} style={[styles.sendBtn, (busy || !input.trim()) && {
        opacity: 0.5
      }]}>
                    {busy ? <ActivityIndicator color="#fff" size="small" /> : <Send size={16} color="#fff" />}
                </TouchableOpacity>
            </View>
        </KeyboardAvoidingView>;
}
const styles = StyleSheet.create({
  header: {
    paddingTop: 4,
    paddingBottom: 14,
    paddingHorizontal: 14
  },
  headerInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10
  },
  botIcon: {
    width: 38,
    height: 38,
    borderRadius: 999,
    backgroundColor: "#fff",
    alignItems: "center",
    justifyContent: "center"
  },
  headerTitle: {
    color: "#fff",
    fontSize: 15,
    fontWeight: "900"
  },
  headerSub: {
    color: "rgba(255,255,255,0.85)",
    fontSize: 11,
    marginTop: 1
  },
  resetBtn: {
    width: 44,
    height: 44,
    borderRadius: 999,
    backgroundColor: "rgba(0,0,0,0.2)",
    alignItems: "center",
    justifyContent: "center"
  },
  empty: {
    padding: 24,
    alignItems: "stretch",
    gap: 8
  },
  emptyTitle: {
    color: colors.textMuted,
    fontSize: 12,
    textAlign: "center",
    marginTop: 6,
    marginBottom: 6
  },
  suggBtn: {
    backgroundColor: colors.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12
  },
  suggText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: "600"
  },
  bubbleWrap: {
    marginBottom: 8
  },
  bubble: {
    maxWidth: "82%",
    borderRadius: 18,
    paddingHorizontal: 12,
    paddingVertical: 9
  },
  userBubble: {
    backgroundColor: colors.primary
  },
  botBubble: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border
  },
  bubbleText: {
    fontSize: 13.5,
    color: colors.text,
    lineHeight: 20
  },
  inputBar: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 6,
    padding: 10,
    borderTopWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface
  },
  input: {
    flex: 1,
    backgroundColor: colors.surfaceElevated,
    borderRadius: 22,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 13,
    color: colors.text,
    maxHeight: 100
  },
  historyBg: {
    flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "center", padding: 20
  },
  historySheet: { borderRadius: 20, padding: 16, maxHeight: "85%" },
  historyHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 },
  historyTitle: { fontSize: 16, fontWeight: "900" },
  historyRow: { paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: colors.border },
  historyRole: { fontSize: 11, fontWeight: "900", marginBottom: 2 },
  historyText: { fontSize: 13, lineHeight: 19 },
  historyDelete: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7,
    borderWidth: 1, borderColor: "#DC2626", borderRadius: 14, paddingVertical: 12, marginTop: 14
  },
  historyDeleteText: { color: "#DC2626", fontWeight: "900", fontSize: 13 },
  sendBtn: {
    width: 44,
    height: 44,
    borderRadius: 999,
    backgroundColor: colors.primary,
    alignItems: "center",
    justifyContent: "center"
  }
});