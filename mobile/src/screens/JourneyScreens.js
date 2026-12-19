/**
 * Phase 4 slice 4W-mobile — account/marketplace journeys that previously had
 * backend endpoints but no mobile surface:
 *   price alerts list/delete, auth sessions, support ticket detail/replies,
 *   referral leaderboard, voice-call history, seller storefront settings.
 * Every screen has honest loading / error (with retry) / empty states and
 * never fabricates rows. Shapes are taken from backend/server.py.
 */
import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator, Alert, FlatList, KeyboardAvoidingView, Platform,
  ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View,
} from "react-native";
import { useNavigation } from "@react-navigation/native";
import {
  Bell, Coins, Headset, LogOut, Phone, PhoneIncoming,
  PhoneMissed, PhoneOutgoing, ShieldCheck, Store, Trash2, Trophy,
} from "lucide-react-native";
import api, { formatApiError } from "../api";
import { useAuth } from "../AuthContext";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";
import { colors, shadow } from "../theme";

// FlatList perf defaults — defined once at module scope (same values as
// MoreScreens/OtherScreens FLAT_PERF).
const FLAT_PERF = {
  initialNumToRender: 8,
  maxToRenderPerBatch: 8,
  windowSize: 7,
  removeClippedSubviews: true
};

function fmtWhen(value, lang) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString(lang === "ar" ? "ar" : lang, { dateStyle: "medium", timeStyle: "short" });
}

/** Shared loading/error/empty block. `error` is a message string or "". */
function StateBlock({ loading, error, empty, emptyText, onRetry, testID }) {
  const { t } = useI18n();
  const { palette } = useThemeMode();
  if (loading) return <ActivityIndicator color={colors.primary} style={{ padding: 36 }} testID={`${testID}-loading`} />;
  if (error) {
    return (
      <View style={[s.stateCard, { backgroundColor: palette.surface, borderColor: palette.border }]} testID={`${testID}-error`}>
        <Text style={[s.stateText, { color: "#DC2626" }]}>{error}</Text>
        <TouchableOpacity onPress={onRetry} style={s.retryBtn} testID={`${testID}-retry`}>
          <Text style={s.retryText}>{t("إعادة المحاولة")}</Text>
        </TouchableOpacity>
      </View>
    );
  }
  if (empty) {
    return (
      <View style={[s.stateCard, { backgroundColor: palette.surface, borderColor: palette.border }]} testID={`${testID}-empty`}>
        <Text style={[s.stateText, { color: palette.textMuted }]}>{emptyText}</Text>
      </View>
    );
  }
  return null;
}

function GuestGate({ testID }) {
  const { t } = useI18n();
  const { palette } = useThemeMode();
  const nav = useNavigation();
  return (
    <View style={[s.center, { backgroundColor: palette.bg }]} testID={testID}>
      <Text style={[s.stateText, { color: palette.textMuted }]}>{t("يجب تسجيل الدخول أولاً")}</Text>
      <TouchableOpacity onPress={() => nav.navigate("Login")} style={s.primaryBtn} testID={`${testID}-login-btn`}>
        <Text style={s.primaryBtnText}>{t("تسجيل الدخول")}</Text>
      </TouchableOpacity>
    </View>
  );
}

function useListLoader(loader, deps) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await loader();
      setRows(Array.isArray(data) ? data : []);
    } catch (e) {
      setRows([]);
      setError(formatApiError(e));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { load(); }, [load]);
  return { rows, setRows, loading, error, load };
}

// ---------------------------------------------------------------------------
// 1. Price alerts — GET /price-alerts, DELETE /price-alerts/{listing_id}
//    Creation lives on ListingDetail (POST /price-alerts/{listing_id}).
// ---------------------------------------------------------------------------
export function PriceAlertsScreen({ navigation }) {
  const { t, lang } = useI18n();
  const { user } = useAuth();
  const { palette } = useThemeMode();
  const [busyId, setBusyId] = useState("");
  const { rows, setRows, loading, error, load } = useListLoader(async () => {
    if (!user) return [];
    const { data } = await api.get("/price-alerts");
    return data;
  }, [user?.id]);

  if (!user) return <GuestGate testID="price-alerts-guest" />;

  const remove = (item) => {
    Alert.alert(t("حذف تنبيه السعر؟"), item.title || "", [
      { text: t("إلغاء"), style: "cancel" },
      {
        text: t("حذف"), style: "destructive",
        onPress: async () => {
          setBusyId(item.listing_id);
          try {
            await api.delete(`/price-alerts/${item.listing_id}`);
            setRows((xs) => xs.filter((x) => x.listing_id !== item.listing_id));
          } catch (e) {
            Alert.alert(t("خطأ"), formatApiError(e) || t("تعذر حذف تنبيه السعر"));
          } finally { setBusyId(""); }
        },
      },
    ]);
  };

  return (
    <View style={[s.root, { backgroundColor: palette.bg }]}>
      <View style={s.headRow}><Bell size={21} color={colors.primary} /><Text style={[s.title, { color: palette.text }]}>{t("تنبيهات الأسعار")}</Text></View>
      <FlatList
        data={rows}
        keyExtractor={(x) => String(x.id || x.listing_id)}
        {...FLAT_PERF}
        contentContainerStyle={s.content}
        refreshing={loading}
        onRefresh={load}
        ListEmptyComponent={<StateBlock loading={loading} error={error} empty={!loading && !error} emptyText={`${t("لا توجد تنبيهات أسعار بعد")}\n${t("أنشئ تنبيهًا من صفحة الإعلان وسنعلمك عند انخفاض السعر")}`} onRetry={load} testID="price-alerts" />}
        renderItem={({ item }) => (
          <View style={[s.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID={`price-alert-${item.listing_id}`}>
            <TouchableOpacity style={{ flex: 1 }} onPress={() => navigation.navigate("ListingDetail", { id: item.listing_id })}>
              <Text style={[s.cardTitle, { color: palette.text }]} numberOfLines={2}>{item.title || t("إعلان")}</Text>
              <Text style={[s.cardSub, { color: palette.textMuted }]}>
                {t("السعر المستهدف")}: {Number(item.target_price || 0).toLocaleString(lang)}
                {item.current_price != null ? ` · ${t("السعر الحالي")}: ${Number(item.current_price).toLocaleString(lang)}` : ""}
              </Text>
              {!!item.created_at && <Text style={[s.cardSub, { color: palette.textMuted }]}>{fmtWhen(item.created_at, lang)}</Text>}
            </TouchableOpacity>
            <TouchableOpacity onPress={() => remove(item)} disabled={busyId === item.listing_id} style={s.iconBtn} testID={`price-alert-delete-${item.listing_id}`} accessibilityLabel={t("حذف")}>
              {busyId === item.listing_id ? <ActivityIndicator size="small" color="#DC2626" /> : <Trash2 size={18} color="#DC2626" />}
            </TouchableOpacity>
          </View>
        )}
      />
    </View>
  );
}

// ---------------------------------------------------------------------------
// 3a. Sessions — GET /auth/sessions, DELETE /auth/sessions/{id},
//     POST /auth/sessions/logout-all
// ---------------------------------------------------------------------------
export function SessionsScreen({ navigation }) {
  const { t, lang } = useI18n();
  const { user, logout } = useAuth();
  const { palette } = useThemeMode();
  const [busyId, setBusyId] = useState("");
  const { rows, setRows, loading, error, load } = useListLoader(async () => {
    if (!user) return [];
    const { data } = await api.get("/auth/sessions");
    return data?.sessions || [];
  }, [user?.id]);

  if (!user) return <GuestGate testID="sessions-guest" />;

  const finishLogout = async () => {
    await logout();
    navigation.navigate("Main", { screen: "HomeTab" });
  };
  const revoke = (session) => {
    Alert.alert(t("إلغاء هذه الجلسة؟"), session.current ? t("هذه جلستك الحالية؛ سيتم تسجيل خروجك.") : "", [
      { text: t("إلغاء"), style: "cancel" },
      {
        text: t("إلغاء الجلسة"), style: "destructive",
        onPress: async () => {
          setBusyId(session.id);
          try {
            await api.delete(`/auth/sessions/${session.id}`);
            if (session.current) { await finishLogout(); return; }
            setRows((xs) => xs.filter((x) => x.id !== session.id));
          } catch (e) {
            Alert.alert(t("خطأ"), formatApiError(e) || t("تعذر إلغاء الجلسة"));
          } finally { setBusyId(""); }
        },
      },
    ]);
  };
  const logoutAll = () => {
    Alert.alert(t("تسجيل الخروج من كل الأجهزة"), t("سيتم تسجيل خروجك من كل الأجهزة. متابعة؟"), [
      { text: t("إلغاء"), style: "cancel" },
      {
        text: t("تسجيل الخروج"), style: "destructive",
        onPress: async () => {
          setBusyId("all");
          try {
            await api.post("/auth/sessions/logout-all");
            await finishLogout();
          } catch (e) {
            Alert.alert(t("خطأ"), formatApiError(e) || t("تعذر إلغاء الجلسة"));
            setBusyId("");
          }
        },
      },
    ]);
  };

  return (
    <View style={[s.root, { backgroundColor: palette.bg }]}>
      <View style={s.headRow}><ShieldCheck size={21} color={colors.primary} /><Text style={[s.title, { color: palette.text }]}>{t("جلسات تسجيل الدخول")}</Text></View>
      <FlatList
        data={rows}
        keyExtractor={(x) => String(x.id)}
        {...FLAT_PERF}
        contentContainerStyle={s.content}
        refreshing={loading}
        onRefresh={load}
        ListEmptyComponent={<StateBlock loading={loading} error={error} empty={!loading && !error} emptyText={t("لا توجد جلسات نشطة")} onRetry={load} testID="sessions" />}
        ListFooterComponent={rows.length ? (
          <TouchableOpacity onPress={logoutAll} disabled={busyId === "all"} style={[s.dangerBtn, busyId === "all" && s.disabled]} testID="sessions-logout-all">
            <LogOut size={16} color="#fff" /><Text style={s.dangerBtnText}>{t("تسجيل الخروج من كل الأجهزة")}</Text>
          </TouchableOpacity>
        ) : null}
        renderItem={({ item }) => (
          <View style={[s.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID={`session-${item.id}`}>
            <View style={{ flex: 1 }}>
              <Text style={[s.cardTitle, { color: palette.text }]} numberOfLines={1}>
                {item.current ? t("الجلسة الحالية") : t("جلسة تسجيل دخول")}
                {item.mfa_verified ? ` · ${t("التحقق بخطوتين")}` : ""}
              </Text>
              {!!item.user_agent && <Text style={[s.cardSub, { color: palette.textMuted }]} numberOfLines={2}>{item.user_agent}</Text>}
              {!!item.ip && <Text style={[s.cardSub, { color: palette.textMuted }]}>IP: {item.ip}</Text>}
              {!!item.last_seen_at && <Text style={[s.cardSub, { color: palette.textMuted }]}>{t("آخر نشاط")}: {fmtWhen(item.last_seen_at, lang)}</Text>}
              {!!item.created_at && <Text style={[s.cardSub, { color: palette.textMuted }]}>{t("بدأت في")}: {fmtWhen(item.created_at, lang)}</Text>}
              {!!item.expires_at && <Text style={[s.cardSub, { color: palette.textMuted }]}>{t("تنتهي في")}: {fmtWhen(item.expires_at, lang)}</Text>}
            </View>
            <TouchableOpacity onPress={() => revoke(item)} disabled={busyId === item.id} style={s.revokeBtn} testID={`session-revoke-${item.id}`}>
              {busyId === item.id ? <ActivityIndicator size="small" color="#DC2626" /> : <Text style={s.revokeText}>{t("إلغاء الجلسة")}</Text>}
            </TouchableOpacity>
          </View>
        )}
      />
    </View>
  );
}

// ---------------------------------------------------------------------------
// 5. Support ticket detail + replies —
//    GET /support/tickets/{id}, POST /support/tickets/{id}/replies {message}
// ---------------------------------------------------------------------------
export function SupportTicketDetailScreen({ route }) {
  const { t, lang } = useI18n();
  const { user } = useAuth();
  const { palette } = useThemeMode();
  const ticketId = route?.params?.ticketId;
  const [ticket, setTicket] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);

  const load = useCallback(async () => {
    if (!user) { setLoading(false); return; }
    if (!ticketId) { setLoading(false); setError(t("تعذر تحميل البيانات")); return; }
    setLoading(true); setError("");
    try {
      const { data } = await api.get(`/support/tickets/${ticketId}`);
      setTicket(data);
    } catch (e) {
      setTicket(null);
      setError(formatApiError(e));
    } finally { setLoading(false); }
  }, [ticketId, t, user]);
  useEffect(() => { load(); }, [load]);

  if (!user) return <GuestGate testID="support-detail-guest" />;

  const statusLabel = (status) => ({
    open: t("مفتوحة"), pending_user: t("بانتظار ردك"), closed: t("مغلقة"), resolved: t("مغلقة"),
  }[status] || status || "");
  const messages = Array.isArray(ticket?.messages) ? ticket.messages : [];

  const sendReply = async () => {
    const message = reply.trim();
    if (!message || sending) return;
    setSending(true);
    try {
      const { data } = await api.post(`/support/tickets/${ticketId}/replies`, { message });
      setReply("");
      if (data?.message) {
        setTicket((prev) => prev ? { ...prev, status: "open", messages: [...(prev.messages || []), data.message] } : prev);
      } else {
        await load();
      }
    } catch (e) {
      Alert.alert(t("خطأ"), formatApiError(e) || t("تعذر إرسال الرد"));
    } finally { setSending(false); }
  };

  return (
    <KeyboardAvoidingView style={[s.root, { backgroundColor: palette.bg }]} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <View style={s.headRow}><Headset size={21} color={colors.primary} /><Text style={[s.title, { color: palette.text }]}>{t("تفاصيل تذكرة الدعم")}</Text></View>
      {loading || error || !ticket ? (
        <View style={s.content}>
          <StateBlock loading={loading} error={error} empty={!loading && !error && !ticket} emptyText={t("لا توجد بيانات بعد")} onRetry={load} testID="support-detail" />
        </View>
      ) : (
        <>
          <FlatList
            data={messages}
            keyExtractor={(x, i) => String(x.id || i)}
        {...FLAT_PERF}
            contentContainerStyle={s.content}
            refreshing={loading}
            onRefresh={load}
            ListHeaderComponent={(
              <View style={[s.card, s.columnCard, { backgroundColor: palette.surface, borderColor: palette.border }]}>
                <Text style={[s.cardTitle, { color: palette.text }]}>{ticket.subject}</Text>
                <Text style={[s.cardSub, { color: palette.textMuted }]}>
                  {statusLabel(ticket.status)}
                  {ticket.category ? ` · ${ticket.category}` : ""}
                  {ticket.priority ? ` · ${ticket.priority}` : ""}
                </Text>
                {!!ticket.created_at && <Text style={[s.cardSub, { color: palette.textMuted }]}>{fmtWhen(ticket.created_at, lang)}</Text>}
              </View>
            )}
            ListEmptyComponent={<StateBlock loading={false} error="" empty emptyText={t("لا توجد ردود بعد")} onRetry={load} testID="support-replies" />}
            renderItem={({ item }) => {
              const mine = item.author_id === user.id;
              return (
                <View style={[s.bubble, mine ? s.bubbleMine : s.bubbleOther, { backgroundColor: mine ? colors.primary : palette.surface, borderColor: palette.border }]} testID={`support-msg-${item.id}`}>
                  <Text style={[s.bubbleText, { color: mine ? "#fff" : palette.text }]}>{item.message}</Text>
                  {!!item.created_at && <Text style={[s.bubbleTime, { color: mine ? "rgba(255,255,255,0.85)" : palette.textMuted }]}>{fmtWhen(item.created_at, lang)}</Text>}
                </View>
              );
            }}
          />
          <View style={[s.composer, { backgroundColor: palette.surface, borderColor: palette.border }]}>
            <TextInput
              value={reply}
              onChangeText={setReply}
              placeholder={t("اكتب ردك على التذكرة")}
              placeholderTextColor={palette.textMuted}
              multiline
              maxLength={4000}
              style={[s.composerInput, { color: palette.text, backgroundColor: palette.surfaceCard, borderColor: palette.border }]}
              testID="support-reply-input"
            />
            <TouchableOpacity onPress={sendReply} disabled={sending || !reply.trim()} style={[s.primaryBtn, (sending || !reply.trim()) && s.disabled]} testID="support-reply-send">
              {sending ? <ActivityIndicator color="#fff" size="small" /> : <Text style={s.primaryBtnText}>{t("إرسال الرد")}</Text>}
            </TouchableOpacity>
          </View>
        </>
      )}
    </KeyboardAvoidingView>
  );
}

// ---------------------------------------------------------------------------
// 7a. Referral leaderboard — GET /referral/leaderboard
//     [{name, city, verified, invites}] (public, top 10)
// ---------------------------------------------------------------------------
export function ReferralLeaderboardScreen() {
  const { t, lang } = useI18n();
  const { palette } = useThemeMode();
  const { rows, loading, error, load } = useListLoader(async () => {
    const { data } = await api.get("/referral/leaderboard");
    return data;
  }, []);
  return (
    <View style={[s.root, { backgroundColor: palette.bg }]} testID="referral-leaderboard-screen">
      <View style={s.headRow}><Trophy size={21} color={colors.accent} /><Text style={[s.title, { color: palette.text }]}>{t("لوحة صدارة الإحالات")}</Text></View>
      <FlatList
        data={rows}
        keyExtractor={(x, i) => `${x.name || "user"}-${i}`}
        {...FLAT_PERF}
        contentContainerStyle={s.content}
        refreshing={loading}
        onRefresh={load}
        ListEmptyComponent={<StateBlock loading={loading} error={error} empty={!loading && !error} emptyText={t("لا توجد إحالات بعد")} onRetry={load} testID="referral-leaderboard" />}
        renderItem={({ item, index }) => (
          <View style={[s.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID={`leaderboard-${index}`}>
            <Text style={[s.rank, { color: index < 3 ? colors.accent : palette.textMuted }]}>{index + 1}</Text>
            <View style={{ flex: 1 }}>
              <Text style={[s.cardTitle, { color: palette.text }]} numberOfLines={1}>{item.name || t("مستخدم")}{item.verified ? ` · ${t("موثّق")}` : ""}</Text>
              {!!item.city && <Text style={[s.cardSub, { color: palette.textMuted }]}>{item.city}</Text>}
            </View>
            <Text style={[s.cardTitle, { color: colors.primary }]}>{Number(item.invites || 0).toLocaleString(lang)} {t("دعوات")}</Text>
          </View>
        )}
      />
    </View>
  );
}

// ---------------------------------------------------------------------------
// 7b. Voice-call history — GET /voice/calls?limit=50
//     [{id, caller_id, callee_id, status, created_at, accepted_at, ended_at}]
//     The endpoint returns ids only (no names), so rows show direction +
//     status + time and open the chat thread with the other participant.
// ---------------------------------------------------------------------------
export function CallHistoryScreen({ navigation }) {
  const { t, lang } = useI18n();
  const { user } = useAuth();
  const { palette } = useThemeMode();
  const { rows, loading, error, load } = useListLoader(async () => {
    if (!user) return [];
    const { data } = await api.get("/voice/calls", { params: { limit: 50 } });
    return data;
  }, [user?.id]);

  if (!user) return <GuestGate testID="call-history-guest" />;

  const statusLabel = (call, outgoing) => {
    switch (call.status) {
      case "missed": return outgoing ? t("لم يتم الرد") : t("مكالمة فائتة");
      case "rejected": return t("تم رفض المكالمة");
      case "connected": return t("مكالمة جارية");
      case "ended": return t("انتهت مكالمة صوتية");
      case "ringing":
      case "offered": return t("جاري الاتصال");
      default: return call.status || "";
    }
  };
  const durationLabel = (call) => {
    if (!call.accepted_at || !call.ended_at) return "";
    const secs = Math.max(0, Math.round((new Date(call.ended_at) - new Date(call.accepted_at)) / 1000));
    if (!Number.isFinite(secs) || secs <= 0) return "";
    return `${String(Math.floor(secs / 60)).padStart(2, "0")}:${String(secs % 60).padStart(2, "0")}`;
  };

  return (
    <View style={[s.root, { backgroundColor: palette.bg }]}>
      <View style={s.headRow}><Phone size={21} color={colors.primary} /><Text style={[s.title, { color: palette.text }]}>{t("سجل المكالمات الصوتية")}</Text></View>
      <FlatList
        data={rows}
        keyExtractor={(x) => String(x.id)}
        {...FLAT_PERF}
        contentContainerStyle={s.content}
        refreshing={loading}
        onRefresh={load}
        ListEmptyComponent={<StateBlock loading={loading} error={error} empty={!loading && !error} emptyText={t("لا توجد مكالمات بعد")} onRetry={load} testID="call-history" />}
        renderItem={({ item }) => {
          const outgoing = item.caller_id === user.id;
          const otherId = outgoing ? item.callee_id : item.caller_id;
          const missed = item.status === "missed" || item.status === "rejected";
          const Icon = missed ? PhoneMissed : outgoing ? PhoneOutgoing : PhoneIncoming;
          const dur = durationLabel(item);
          return (
            <TouchableOpacity
              style={[s.card, { backgroundColor: palette.surface, borderColor: palette.border }]}
              disabled={!otherId}
              onPress={() => navigation.navigate("Chat", { to: otherId })}
              testID={`call-history-${item.id}`}
            >
              <View style={[s.callIcon, { backgroundColor: missed ? "#FEE2E2" : "rgba(79,182,230,0.15)" }]}>
                <Icon size={18} color={missed ? "#DC2626" : colors.primary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[s.cardTitle, { color: palette.text }]}>{outgoing ? t("مكالمة صوتية صادرة") : t("مكالمة صوتية واردة")}</Text>
                <Text style={[s.cardSub, { color: missed ? "#DC2626" : palette.textMuted }]}>
                  {statusLabel(item, outgoing)}{dur ? ` · ${dur}` : ""}
                </Text>
                {!!item.created_at && <Text style={[s.cardSub, { color: palette.textMuted }]}>{fmtWhen(item.created_at, lang)}</Text>}
              </View>
            </TouchableOpacity>
          );
        }}
      />
    </View>
  );
}

// ---------------------------------------------------------------------------
// 7c. Seller storefront settings — PUT /users/me/storefront
//     Prefill from GET /sellers/{own id} (public store fields).
// ---------------------------------------------------------------------------
export function StorefrontSettingsScreen({ navigation }) {
  const { t } = useI18n();
  const { user, refresh } = useAuth();
  const { palette } = useThemeMode();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ store_name: "", store_description: "", store_logo: "", store_cover: "", hours_note: "" });
  const [existingHours, setExistingHours] = useState(null);
  const set = (key, value) => setForm((x) => ({ ...x, [key]: value }));

  const load = useCallback(async () => {
    if (!user) { setLoading(false); return; }
    setLoading(true); setError("");
    try {
      const { data } = await api.get(`/sellers/${user.id}`);
      const hours = data?.business_hours && typeof data.business_hours === "object" ? data.business_hours : null;
      setExistingHours(hours);
      setForm({
        store_name: data?.store_name || user.store_name || "",
        store_description: data?.store_description || user.store_description || "",
        store_logo: data?.store_logo || user.store_logo || "",
        store_cover: data?.store_cover || user.store_cover || "",
        hours_note: hours?.note || "",
      });
    } catch (e) {
      // Prefill is best-effort: keep whatever the account already carries and
      // say so, instead of blocking the form behind a failed read.
      setError(formatApiError(e));
      setForm({
        store_name: user.store_name || "", store_description: user.store_description || "",
        store_logo: user.store_logo || "", store_cover: user.store_cover || "", hours_note: "",
      });
    } finally { setLoading(false); }
  }, [user]);
  useEffect(() => { load(); }, [load]);

  if (!user) return <GuestGate testID="storefront-guest" />;

  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const business_hours = { ...(existingHours || {}), note: form.hours_note.trim() };
      if (!business_hours.note) delete business_hours.note;
      await api.put("/users/me/storefront", {
        store_name: form.store_name.trim(),
        store_description: form.store_description.trim(),
        store_logo: form.store_logo.trim() || null,
        store_cover: form.store_cover.trim() || null,
        business_hours,
      });
      await refresh?.();
      Alert.alert(t("تم"), t("تم حفظ إعدادات المتجر"));
    } catch (e) {
      Alert.alert(t("خطأ"), formatApiError(e) || t("تعذر حفظ إعدادات المتجر"));
    } finally { setSaving(false); }
  };

  const field = (key, placeholder, opts = {}) => (
    <TextInput
      value={form[key]}
      onChangeText={(v) => set(key, v)}
      placeholder={placeholder}
      placeholderTextColor={palette.textMuted}
      multiline={!!opts.multiline}
      autoCapitalize={opts.url ? "none" : "sentences"}
      keyboardType={opts.url ? "url" : "default"}
      maxLength={opts.maxLength || 500}
      style={[s.field, { color: palette.text, backgroundColor: palette.surface, borderColor: palette.border }, opts.multiline && s.multiline]}
      testID={`storefront-${key}`}
    />
  );

  return (
    <KeyboardAvoidingView style={[s.root, { backgroundColor: palette.bg }]} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
        <View style={s.headRow}><Store size={21} color={colors.primary} /><Text style={[s.title, { color: palette.text }]}>{t("إعدادات واجهة المتجر")}</Text></View>
        {loading ? <ActivityIndicator color={colors.primary} style={{ padding: 36 }} testID="storefront-loading" /> : (
          <>
            {!!error && <Text style={[s.cardSub, { color: "#DC2626", marginBottom: 10 }]}>{error}</Text>}
            <Text style={[s.label, { color: palette.text }]}>{t("اسم المتجر")}</Text>
            {field("store_name", t("اسم المتجر"), { maxLength: 100 })}
            <Text style={[s.label, { color: palette.text }]}>{t("وصف المتجر")}</Text>
            {field("store_description", t("وصف المتجر"), { multiline: true, maxLength: 1000 })}
            <Text style={[s.label, { color: palette.text }]}>{t("رابط شعار المتجر")}</Text>
            {field("store_logo", "https://…", { url: true })}
            <Text style={[s.label, { color: palette.text }]}>{t("رابط غلاف المتجر")}</Text>
            {field("store_cover", "https://…", { url: true })}
            <Text style={[s.label, { color: palette.text }]}>{t("ساعات العمل")}</Text>
            {field("hours_note", t("ساعات العمل"), { maxLength: 200 })}
            <TouchableOpacity onPress={save} disabled={saving} style={[s.primaryBtn, s.saveBtn, saving && s.disabled]} testID="storefront-save">
              {saving ? <ActivityIndicator color="#fff" size="small" /> : <Text style={s.primaryBtnText}>{t("حفظ إعدادات المتجر")}</Text>}
            </TouchableOpacity>
            <TouchableOpacity onPress={() => navigation.navigate("SellerProfile", { sellerId: user.id })} style={s.linkBtn} testID="storefront-preview">
              <Text style={[s.linkText, { color: colors.primary }]}>{t("معاينة متجري")}</Text>
            </TouchableOpacity>
            <View style={s.pointsNote}>
              <Coins size={15} color="#B7791F" />
              <Text style={[s.cardSub, { color: palette.textMuted, flex: 1 }]}>{t("نقاط فقط — لا يمكن تحويل Coins إلى نقد أو سحبها.")}</Text>
            </View>
          </>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 },
  content: { padding: 14, paddingBottom: 130 },
  headRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 4 },
  title: { fontSize: 20, fontWeight: "900" },
  card: {
    flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1,
    borderRadius: 16, padding: 14, marginBottom: 10, ...shadow.card,
  },
  columnCard: { flexDirection: "column", alignItems: "stretch" },
  cardTitle: { fontSize: 15, fontWeight: "800" },
  cardSub: { fontSize: 12, marginTop: 3, lineHeight: 17 },
  iconBtn: { padding: 8 },
  stateCard: { borderWidth: 1, borderRadius: 16, padding: 22, alignItems: "center", gap: 12 },
  stateText: { fontSize: 13, textAlign: "center", lineHeight: 20 },
  retryBtn: { backgroundColor: colors.primary, borderRadius: 999, paddingHorizontal: 18, paddingVertical: 8 },
  retryText: { color: "#fff", fontWeight: "800", fontSize: 12 },
  primaryBtn: {
    backgroundColor: colors.primary, borderRadius: 999, paddingHorizontal: 18,
    paddingVertical: 10, alignItems: "center", justifyContent: "center",
  },
  primaryBtnText: { color: "#fff", fontWeight: "900", fontSize: 13 },
  dangerBtn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
    backgroundColor: "#DC2626", borderRadius: 16, paddingVertical: 14, marginTop: 6,
  },
  dangerBtnText: { color: "#fff", fontWeight: "900", fontSize: 14 },
  disabled: { opacity: 0.55 },
  revokeBtn: { paddingHorizontal: 10, paddingVertical: 8 },
  revokeText: { color: "#DC2626", fontWeight: "800", fontSize: 12 },
  bubble: { maxWidth: "85%", borderWidth: 1, borderRadius: 18, paddingHorizontal: 13, paddingVertical: 10, marginBottom: 10 },
  bubbleMine: { alignSelf: "flex-end" },
  bubbleOther: { alignSelf: "flex-start" },
  bubbleText: { fontSize: 14, lineHeight: 20 },
  bubbleTime: { fontSize: 10, marginTop: 4 },
  composer: {
    flexDirection: "row", alignItems: "flex-end", gap: 8, borderTopWidth: 1,
    padding: 10, paddingBottom: 18,
  },
  composerInput: {
    flex: 1, borderWidth: 1, borderRadius: 20, paddingHorizontal: 14,
    paddingVertical: 10, fontSize: 14, maxHeight: 110,
  },
  rank: { fontSize: 18, fontWeight: "900", width: 30, textAlign: "center" },
  callIcon: { width: 38, height: 38, borderRadius: 999, alignItems: "center", justifyContent: "center" },
  label: { fontSize: 13, fontWeight: "800", marginTop: 12, marginBottom: 6 },
  field: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 13, paddingVertical: 12, fontSize: 14 },
  multiline: { minHeight: 92, textAlignVertical: "top" },
  saveBtn: { marginTop: 20, paddingVertical: 14, borderRadius: 16 },
  linkBtn: { alignItems: "center", paddingVertical: 14 },
  linkText: { fontWeight: "800", fontSize: 13 },
  pointsNote: { flexDirection: "row", alignItems: "center", gap: 7, marginTop: 4 },
});
