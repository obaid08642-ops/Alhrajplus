import { useEffect, useState, useCallback, useRef } from "react";
import { showFeedback } from "../feedbackStore";
import { View, Text, FlatList, StyleSheet, SafeAreaView, TouchableOpacity, ActivityIndicator, RefreshControl } from "react-native";
import { Flame, Bell, Trash2 } from "lucide-react-native";
import api from "../api";
import { theme } from "../theme";
import { useCountry } from "../CountryContext";
import { useThemeMode } from "../ThemeContext";
import ListingCard from "../components/ListingCard";
import { useI18n } from "../I18nContext";
import { useAuth } from "../AuthContext";
import { AppealBlockMobile, QualitySummaryMobile, ReconfirmPromptMobile } from "../components/SellerOpsBitsMobile";
import { listingStatusLabelAr, listingStatusTone } from "../displayNameGate";
import { featuredState } from "../earnedCoins";
import EarnedCoinsUpgradeModal from "../components/EarnedCoinsUpgradeModal";
import FavoriteFoldersMobile from "../components/FavoriteFoldersMobile";
import { colors } from "../theme";

// FlatList perf defaults reused across screens — defined ONCE so we don't
// re-allocate inline objects on every render.
const FLAT_PERF = {
  initialNumToRender: 8,
  maxToRenderPerBatch: 8,
  windowSize: 7,
  removeClippedSubviews: true
};
const keyExtractor = (x, i) => {
  const id = x && typeof x === "object" ? (x.id ?? x.listing_id ?? x.listing?.id) : null;
  return typeof id === "string" || typeof id === "number" ? String(id) : `row-${i}`;
};
function rowsOf(data) {
  const rows = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : [];
  return rows.slice(0, 200).filter((r) => r && typeof r === "object" && !Array.isArray(r));
}
function safeIdOf(v) {
  if (typeof v === "number" && Number.isSafeInteger(v) && v > 0) return String(v);
  return typeof v === "string" && v.trim() && v.length <= 128 && !/[\s\u0000-\u001f\u007f]/.test(v.trim()) ? v.trim() : null;
}
function safeTextOf(v, max = 120) { return typeof v === "string" ? v.slice(0, max) : ""; }
function goLogin(navigation, returnTo) { try { navigation?.navigate?.("Login", returnTo ? { returnTo } : undefined); } catch (_) {} }
function LoadingBlock() { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  return <View style={styles.center}><ActivityIndicator color={palette.primary} size="large" /></View>;
}
function EmptyBlock({
  text
}) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  return <View style={styles.empty}><Text style={styles.emptyText}>{text}</Text></View>;
}

// ---------- FAVORITES ----------
export function FavoritesScreen({ navigation }) { 
  const { user } = useAuth();
  const {
    t
  } = useI18n();
  const { palette } = useThemeMode();
  const styles = makeStyles_styles(palette);
  const {
    dataVersion
  } = useCountry();
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const seqRef = useRef(0);
  const load = useCallback(async (showSpinner = true) => {
    const seq = ++seqRef.current;
    if (showSpinner) setLoading(true);
    try {
      const { data } = await api.get("/favorites", { params: { limit: 50, offset: 0 } });
      if (seq !== seqRef.current) return;
      setItems(rowsOf(data)); setTotal(data?.total ?? rowsOf(data).length); setLoadError(false);
    } catch (_) {
      if (seq !== seqRef.current) return;
      setLoadError(true);
    } finally {
      if (seq === seqRef.current) { setLoading(false); setRefreshing(false); }
    }
  }, []);
  useEffect(() => {
    if (user) load();
  }, [load, dataVersion, user]);
  const onRefresh = () => {
    setRefreshing(true);
    load(false);
  };
  const loadMore = async () => {
    if (loadingMore || items.length >= total) return;
    setLoadingMore(true);
    try {
      const { data } = await api.get("/favorites", { params: { limit: 50, offset: items.length } });
      const next = rowsOf(data);
      setItems((prev) => [...prev, ...next.filter((n) => !prev.some((x) => x.id === n.id))]);
      setTotal(data?.total ?? total);
    } catch (_) {} finally { setLoadingMore(false); }
  };
  const renderItem = useCallback(({
    item
  }) => <ListingCard listing={item} />, []);
  if (!user) return (<View testID="favorites-guest" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 }}>
    <Text style={{ fontSize: 16, fontWeight: "700", textAlign: "center" }}>{t("يجب تسجيل الدخول أولاً")}</Text>
    <TouchableOpacity testID="favorites-guest-login-btn" accessibilityRole="button" accessibilityLabel={t("تسجيل الدخول")} onPress={() => goLogin(navigation, "Favorites")} style={{ minHeight: 48, justifyContent: "center", paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12, backgroundColor: palette.primary }}>
      <Text style={{ color: palette.onPrimary, fontWeight: "800" }}>{t("تسجيل الدخول")}</Text>
    </TouchableOpacity>
  </View>);
  return <SafeAreaView testID="favorites-screen" style={[styles.wrap, { backgroundColor: palette.bg }]}>
            <Text style={[styles.title, { color: palette.text }]}>{t("المفضلة")}</Text>
            {loading ? <LoadingBlock /> : <FlatList data={items} numColumns={2} keyExtractor={keyExtractor} renderItem={renderItem} contentContainerStyle={{
      padding: 8,
      paddingBottom: 130
    }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />} onEndReached={loadMore} onEndReachedThreshold={0.4} ListHeaderComponent={<FavoriteFoldersMobile favorites={items} />} ListFooterComponent={loadingMore ? <ActivityIndicator color={palette.primary} /> : null} ListEmptyComponent={<EmptyBlock text={loadError ? t("تعذر تحميل البيانات، اسحب للتحديث") : t("لا توجد إعلانات في المفضلة")} />} {...FLAT_PERF} />}
        </SafeAreaView>;
}

// ---------- WATCHLIST ----------
export function WatchlistScreen({ navigation }) { 
  const { t } = useI18n();
  const { user } = useAuth();
  const { palette } = useThemeMode();
  const styles = makeStyles_styles(palette);
  const { dataVersion } = useCountry();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState("");
  const [loadError, setLoadError] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const seqRef = useRef(0); const busyRef = useRef("");
  const load = useCallback(async (showSpinner = true) => {
    const seq = ++seqRef.current;
    if (showSpinner) setLoading(true);
    try { const { data } = await api.get("/watches", { params: { limit: 50, offset: 0 } }); if (seq !== seqRef.current) return; const rows = rowsOf(data); setItems(rows); setHasMore(rows.length >= 50); setLoadError(false); }
    catch (_) { if (seq === seqRef.current) setLoadError(true); }
    finally { if (seq === seqRef.current) { setLoading(false); setRefreshing(false); } }
  }, []);
  useEffect(() => { if (user) load(); }, [load, dataVersion, user]);
  const loadMore = async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const { data } = await api.get("/watches", { params: { limit: 50, offset: items.length } });
      const rows = rowsOf(data);
      setItems((prev) => [...prev, ...rows.filter((n) => !prev.some((x) => safeIdOf(x?.listing_id ?? x?.listing?.id) === safeIdOf(n?.listing_id ?? n?.listing?.id)))]);
      setHasMore(rows.length >= 50);
    } catch (_) { setLoadError(true); } finally { setLoadingMore(false); }
  };
  const remove = async (listingId) => {
    const id = safeIdOf(listingId);
    if (!id || busyRef.current) return;
    busyRef.current = id; setBusy(id);
    try { await api.delete(`/watches/${encodeURIComponent(id)}`);
      setItems(rows => rows.filter(row => safeIdOf(row?.listing_id ?? row?.listing?.id) !== id)); }
    catch (_) { try { showFeedback(t("خطأ"), t("تعذر تنفيذ الطلب.")); } catch (_) {} }
    finally { busyRef.current = ""; setBusy(""); }
  };
  if (!user) return (<View testID="watchlist-guest" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 }}>
    <Text style={{ fontSize: 16, fontWeight: "700", textAlign: "center" }}>{t("يجب تسجيل الدخول أولاً")}</Text>
    <TouchableOpacity testID="watchlist-guest-login-btn" accessibilityRole="button" accessibilityLabel={t("تسجيل الدخول")} onPress={() => goLogin(navigation, "Watchlist")} style={{ minHeight: 48, justifyContent: "center", paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12, backgroundColor: palette.primary }}>
      <Text style={{ color: palette.onPrimary, fontWeight: "800" }}>{t("تسجيل الدخول")}</Text>
    </TouchableOpacity>
  </View>);
  return <SafeAreaView testID="watchlist-screen" style={[styles.wrap, { backgroundColor: palette.bg }]}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingTop: 8 }}><Bell size={23} color={palette.primary} /><Text style={[styles.title, { color: palette.text, paddingHorizontal: 0 }]}>{t("قائمة المتابعة")}</Text></View>
    {loading ? <LoadingBlock /> : <FlatList data={items} numColumns={2} keyExtractor={keyExtractor} renderItem={({ item }) => {  const listing = item.listing && typeof item.listing === "object" && !Array.isArray(item.listing) ? item.listing : item; const id = safeIdOf(item.listing_id ?? listing?.id) || ""; return <View style={{ flex: 1, margin: 4 }}><ListingCard listing={listing} /><TouchableOpacity testID={`watch-remove-${id}`} accessibilityRole="button" accessibilityLabel={t("إلغاء المتابعة")} accessibilityState={{ disabled: busy === id, busy: busy === id }} disabled={busy === id} onPress={() => remove(id)} style={{ marginTop: 4, padding: 8, borderRadius: 9, backgroundColor: palette.dangerBg, flexDirection: "row", justifyContent: "center", gap: 5, alignItems: "center" }}><Trash2 size={16} color={palette.danger} /><Text style={{ color: palette.danger, fontWeight: "700", fontSize: 12 }}>{t("إلغاء المتابعة")}</Text></TouchableOpacity></View>; }} contentContainerStyle={{ padding: 8, paddingBottom: 130 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(false); }} />} onEndReached={loadMore} onEndReachedThreshold={0.4} ListFooterComponent={loadingMore ? <ActivityIndicator color={palette.primary} /> : null} ListEmptyComponent={<EmptyBlock text={loadError ? t("تعذر تحميل البيانات، اسحب للتحديث") : t("لا توجد إعلانات في قائمة المتابعة")} />} {...FLAT_PERF} />}
  </SafeAreaView>;
}

// ---------- MY LISTINGS ----------
export function MyListingsScreen({
  navigation
}) { 
  const { t } = useI18n();
  const { user } = useAuth();
  const { palette } = useThemeMode();
  const styles = makeStyles_styles(palette);

  const [items, setItems] = useState([]);
  const [reconfirmDue, setReconfirmDue] = useState({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [loadError, setLoadError] = useState(false);
  const [upgradeItem, setUpgradeItem] = useState(null);
  // S17 lifecycle views: live / archived / deleted (restore window).
  const [mineView, setMineView] = useState("live");
  const [nextCursor, setNextCursor] = useState(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const seqRef = useRef(0); const busyRef = useRef("");
  const load = useCallback(async (showSpinner = true) => {
    const seq = ++seqRef.current;
    if (showSpinner) setLoading(true);
    try {
      const { data } = await api.get("/listings/me/mine", { params: { limit: 24, ...(mineView !== "live" ? { status: mineView } : {}) } });
      if (seq !== seqRef.current) return;
      setItems(rowsOf(data)); setLoadError(false);
      setNextCursor(typeof data?.next_cursor === "string" && data.next_cursor.length <= 512 ? data.next_cursor : null);
      // Batch 3: still-available prompts keyed by listing id (web
      // AccountCollectionPage parity; was fetched in Favorites where
      // setReconfirmDue does not exist and never rendered).
      try {
        const { data: due } = await api.get("/listings/reconfirm-due");
        if (seq === seqRef.current) setReconfirmDue(Object.fromEntries(rowsOf(due).filter(d => safeIdOf(d.id)).map(d => [safeIdOf(d.id), d])));
      } catch (_) { if (seq === seqRef.current) setReconfirmDue({}); }
    } catch (_) {
      if (seq === seqRef.current) setLoadError(true);
    } finally {
      if (seq === seqRef.current) { setLoading(false); setRefreshing(false); }
    }
  }, [mineView]);
  useEffect(() => {
    if (!user) return;
    load();
  }, [load, user]);
  const onRefresh = () => {
    setRefreshing(true);
    load(false);
  };
  // Cursor paging for My Listings (post-739 combine fix): this
  // loadMore was misplaced inside FavoritesScreen as a duplicate
  // `const loadMore` (unparseable file, undefined nextCursor/
  // mineView there); removing the stray left MyListings'
  // onEndReached={loadMore} undefined. It belongs here, where
  // nextCursor/mineView/loadingMore state live.
  const loadMore = async () => {
    if (loadingMore || !nextCursor) return;
    setLoadingMore(true);
    try {
      const { data } = await api.get("/listings/me/mine", { params: { limit: 24, cursor: nextCursor, ...(mineView !== "live" ? { status: mineView } : {}) } });
      const rows = rowsOf(data);
      setItems((prev) => [...prev, ...rows.filter((n) => !prev.some((x) => String(x.id) === String(n.id)))]);
      const cur = typeof data?.next_cursor === "string" && data.next_cursor.length <= 512 ? data.next_cursor : null;
      setNextCursor(cur && cur !== nextCursor ? cur : null);
    } catch (_) { setLoadError(true); } finally { setLoadingMore(false); }
  };
  const listingAction = useCallback(async (item, kind) => {
    const itemId = safeIdOf(item?.id);
    if (!itemId || busyRef.current || !["confirm-availability", "renew", "archive", "restore", "copy", "delete"].includes(kind)) return;
    busyRef.current = itemId; setBusyId(itemId);
    try {
      if (kind === "delete") await api.delete(`/listings/${encodeURIComponent(itemId)}`);
      else await api.post(`/listings/${encodeURIComponent(itemId)}/${kind}`, {});
      await load(false);
    }
    catch (e) { try { showFeedback(t("خطأ"), typeof e?.response?.data?.detail === "string" ? e.response.data.detail.slice(0, 300) : t("تعذر تنفيذ الطلب.")); } catch (_) {} }
    finally { busyRef.current = ""; setBusyId(""); }
  }, [load, t]);
  const renderItem = useCallback(({
    item
  }) => <View style={{
    flex: 1,
    padding: 4
  }}>
            <ListingCard listing={item} />
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6, paddingHorizontal: 5, marginTop: 3 }} testID={`my-listing-meta-${item.id}`}>
              <Text numberOfLines={1} style={{ flex: 1, color: palette.textMuted, fontSize: 12, fontWeight: "600" }}>{safeTextOf(item.subcategory_label) || safeTextOf(item.category_label) || t("إعلان")}</Text>
              <Text style={{ color: listingStatusTone(item.status) === "positive" ? colors.success : listingStatusTone(item.status) === "negative" ? colors.danger : listingStatusTone(item.status) === "info" ? colors.primaryText : colors.warning, backgroundColor: listingStatusTone(item.status) === "positive" ? colors.successBg : listingStatusTone(item.status) === "negative" ? colors.dangerBg : listingStatusTone(item.status) === "info" ? colors.primaryTintBg : colors.warningBg, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 99, fontSize: 12, fontWeight: "700" }}>{t(listingStatusLabelAr(item.status, safeTextOf(item.status_label)))}</Text>
            </View>
            {["active", "expired"].includes(item.status) && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 6, paddingHorizontal: 2, alignItems: "center" }}>
              {item.status === "active" && !reconfirmDue[item.id] && <TouchableOpacity testID={`avail-${item.id}`} accessibilityRole="button" accessibilityLabel={t("تأكيد التوفر")} accessibilityState={{ disabled: busyId === String(item.id), busy: busyId === String(item.id) }} disabled={busyId === String(item.id)} onPress={() => listingAction(item, "confirm-availability")} style={styles.actionBtn}><Text style={styles.actionText}>{t("تأكيد التوفر")}</Text></TouchableOpacity>}
              {item.status === "active" && <TouchableOpacity testID={`upgrade-${item.id}`} accessibilityRole="button" accessibilityLabel={t("ترقية الإعلان بالعملات المكتسبة")} onPress={() => setUpgradeItem(item)} style={[styles.actionBtn, { backgroundColor: colors.warningBg }]}><Text style={[styles.actionText, { color: colors.warning }]}>{featuredState(item).featured ? t("إعلان مميز بالعملات المكتسبة") : t("ترقية الإعلان بالعملات المكتسبة")}</Text></TouchableOpacity>}
              <TouchableOpacity testID={`renew-${item.id}`} accessibilityRole="button" accessibilityLabel={t("تجديد الإعلان")} accessibilityState={{ disabled: busyId === String(item.id), busy: busyId === String(item.id) }} disabled={busyId === String(item.id)} onPress={() => listingAction(item, "renew")} style={styles.actionBtn}><Text style={styles.actionText}>{t("تجديد الإعلان")}</Text></TouchableOpacity>
              {Number.isFinite(item.days_left) && item.status === "active" && <Text testID={`expiry-${item.id}`} style={{ fontSize: 12, color: item.days_left <= 3 ? colors.warning : palette.textMuted, fontWeight: item.days_left <= 3 ? "800" : "400" }}>{t("ينتهي خلال")} {item.days_left} {t("يوم")}</Text>}
              {item.status === "expired" && <Text style={{ fontSize: 12, color: colors.danger, fontWeight: "700" }}>{t("انتهى — جدّده ليظهر مجددًا")}</Text>}
            </View>}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 6, paddingHorizontal: 2, alignItems: "center" }}>
              {mineView === "archived" || item.status === "archived"
                ? <TouchableOpacity testID={`restore-${item.id}`} accessibilityRole="button" accessibilityLabel={t("استعادة من الأرشيف")} disabled={busyId === String(item.id)} onPress={() => listingAction(item, "restore")} style={styles.actionBtn}><Text style={styles.actionText}>{t("استعادة من الأرشيف")}</Text></TouchableOpacity>
                : mineView === "deleted"
                  ? <TouchableOpacity testID={`restore-${item.id}`} accessibilityRole="button" accessibilityLabel={t("استعادة الإعلان")} disabled={busyId === String(item.id)} onPress={() => listingAction(item, "restore")} style={styles.actionBtn}><Text style={styles.actionText}>{t("استعادة الإعلان")}</Text></TouchableOpacity>
                  : <TouchableOpacity testID={`archive-${item.id}`} accessibilityRole="button" accessibilityLabel={t("أرشفة")} disabled={busyId === String(item.id)} onPress={() => listingAction(item, "archive")} style={styles.actionBtn}><Text style={styles.actionText}>{t("أرشفة")}</Text></TouchableOpacity>}
              {mineView !== "deleted" && <TouchableOpacity testID={`edit-${item.id}`} accessibilityRole="button" accessibilityLabel={t("تعديل")} disabled={busyId === String(item.id)} onPress={() => { try { navigation?.navigate?.("Post", { editId: item.id }); } catch (_) {} }} style={styles.actionBtn}><Text style={styles.actionText}>{t("تعديل")}</Text></TouchableOpacity>}
              {mineView !== "deleted" && <TouchableOpacity testID={`del-${item.id}`} accessibilityRole="button" accessibilityLabel={t("حذف الإعلان")} disabled={busyId === String(item.id)} onPress={() => showFeedback(t("متأكد من حذف الإعلان؟"), t("الحذف قابل للاستعادة خلال 30 يوماً من إعلاناتي."), [{ text: t("إلغاء"), style: "cancel" }, { text: t("حذف الإعلان"), style: "destructive", onPress: () => listingAction(item, "delete") }])} style={styles.actionBtn}><Text style={[styles.actionText, { color: colors.danger }]}>{t("حذف الإعلان")}</Text></TouchableOpacity>}
              {mineView !== "deleted" && <TouchableOpacity testID={`copy-${item.id}`} accessibilityRole="button" accessibilityLabel={t("نسخ الإعلان")} disabled={busyId === String(item.id)} onPress={() => listingAction(item, "copy")} style={styles.actionBtn}><Text style={styles.actionText}>{t("نسخ الإعلان")}</Text></TouchableOpacity>}
              {mineView === "deleted" && typeof item.restore_until === "number" && <Text style={{ fontSize: 12, color: palette.textMuted }}>{t("قابل للاستعادة حتى")} {new Date(item.restore_until).toLocaleDateString()}</Text>}
            </View>
            {(item.quality_score != null || item.moderation === "rejected" || item.status === "rejected" || reconfirmDue[item.id]) && <View style={{ gap: 6, marginTop: 6, paddingHorizontal: 2 }}>
              <QualitySummaryMobile score={item.quality_score} grade={item.quality_grade} tips={item.quality_tips} />
              <AppealBlockMobile listing={item} onDone={() => load(false)} />
              {!!reconfirmDue[item.id] && <ReconfirmPromptMobile item={reconfirmDue[item.id]} onDone={() => load(false)} />}
            </View>}
        </View>, [reconfirmDue, load, listingAction, busyId, palette, t, mineView, navigation]);
  if (!user) return (<View testID="my-listings-guest" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 }}>
    <Text style={{ fontSize: 16, fontWeight: "700", textAlign: "center" }}>{t("يجب تسجيل الدخول أولاً")}</Text>
    <TouchableOpacity testID="my-listings-guest-login-btn" accessibilityRole="button" accessibilityLabel={t("تسجيل الدخول")} onPress={() => goLogin(navigation, "MyListings")} style={{ minHeight: 48, justifyContent: "center", paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12, backgroundColor: palette.primary }}>
      <Text style={{ color: palette.onPrimary, fontWeight: "800" }}>{t("تسجيل الدخول")}</Text>
    </TouchableOpacity>
  </View>);
  return <SafeAreaView testID="my-listings-screen" style={[styles.wrap, { backgroundColor: palette.bg }]}>
            <EarnedCoinsUpgradeModal listing={upgradeItem} visible={Boolean(upgradeItem)} onClose={() => setUpgradeItem(null)} onOpenCoins={() => { setUpgradeItem(null); try { navigation?.navigate?.("Coins"); } catch (_) {} }} onDone={(result) => setItems((rows) => rows.map((x) => String(x.id) === String(upgradeItem?.id) ? { ...x, is_featured: true, featured_until: result.featuredUntil || x.featured_until } : x))} />
            <View style={styles.titleRow}>
                <Text style={[styles.title, { color: palette.text }]}>{t("إعلاناتي")}</Text>
                <TouchableOpacity onPress={() => { try { navigation?.navigate?.("Post"); } catch (_) {} }} accessibilityRole="button" accessibilityLabel={t("+ إضافة")} style={styles.addBtn} testID="mylistings-add-btn">
                    <Text style={styles.addText}>{t("+ إضافة")}</Text>
                </TouchableOpacity>
            </View>
            <View style={{ flexDirection: "row", gap: 8, paddingHorizontal: 12, paddingBottom: 8 }} testID="mine-lifecycle-tabs">
                {[["live", "إعلاناتي"], ["archived", "الأرشيف"], ["deleted", "المحذوفة"]].map /* i18n-data: label keys, translated at render via t() */(([key, label]) => (
                    <TouchableOpacity key={key} testID={`mine-tab-${key}`} accessibilityRole="button" onPress={() => setMineView(key)}
                        style={{ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 99, backgroundColor: mineView === key ? palette.primary : palette.surface, borderWidth: 1, borderColor: palette.border }}>
                        <Text style={{ color: mineView === key ? palette.onPrimary : palette.text, fontWeight: "700", fontSize: 12 }}>{t(label)}</Text>
                    </TouchableOpacity>
                ))}
            </View>
            {mineView === "deleted" && <Text style={{ paddingHorizontal: 14, paddingBottom: 8, fontSize: 12, color: palette.textMuted }}>{t("الإعلانات المحذوفة قابلة للاستعادة خلال 30 يوماً من الحذف، ثم تُحذف نهائياً مع وسائطها.")}</Text>}
            {loading ? <LoadingBlock /> : <FlatList data={items} numColumns={2} keyExtractor={keyExtractor} renderItem={renderItem} contentContainerStyle={{
      padding: 8,
      paddingBottom: 130
    }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />} onEndReached={loadMore} onEndReachedThreshold={0.4} ListFooterComponent={loadingMore ? <ActivityIndicator color={palette.primary} /> : null} ListEmptyComponent={<EmptyBlock text={loadError ? t("تعذر تحميل البيانات، اسحب للتحديث") : t("لا توجد إعلانات بعد")} />} {...FLAT_PERF} />}
        </SafeAreaView>;
}

// ---------- DEALS ----------
export function DealsScreen() { 
  const { t } = useI18n();
  const { palette } = useThemeMode();
  const styles = makeStyles_styles(palette);

  const {
    dataVersion
  } = useCountry();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  // Post-738 parity: server-side sort + paging like web (#737);
  // mobile showed only the first 30 discount-ranked deals.
  const [sortBy, setSortBy] = useState("discount");
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    api.get("/deals/today", {
      params: { limit: 30, sort: sortBy, offset: 0 }
    }).then(({
      data
    }) => {
      if (alive) { const rows = rowsOf(data); setItems(rows); setHasMore(rows.length >= 30); setLoadError(false); }
    }).catch(() => {
      if (alive) setLoadError(true);
    }).finally(() => {
      if (alive) setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [dataVersion, sortBy]);
  const loadMore = async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const { data } = await api.get("/deals/today",
        { params: { limit: 30, sort: sortBy, offset: items.length } });
      const rows = rowsOf(data);
      setItems((prev) => [...prev, ...rows.filter((n) => !prev.some((x) => String(x.id) === String(n.id)))]);
      setHasMore(rows.length >= 30);
    } catch (_) { setLoadError(true); } finally { setLoadingMore(false); }
  };
  const renderItem = useCallback(({
    item
  }) => <View style={{
    flex: 1,
    padding: 4
  }}>
            <ListingCard listing={item} />
            {typeof item.discount_pct === "number" && Number.isFinite(item.discount_pct) && item.discount_pct >= 1 && item.discount_pct <= 99 && <View style={styles.dealBadge}>
                    <Text style={styles.dealBadgeText}>-{Math.round(item.discount_pct)}%</Text>
                </View>}
        </View>, []);
  return <SafeAreaView testID="deals-screen" style={[styles.wrap, { backgroundColor: palette.bg }]}>
            <View style={styles.hero}>
                <Flame size={32} color={palette.notify} />
                <View style={{
        flex: 1
      }}>
                    <Text style={[styles.heroTitle, { color: palette.text }]}>{t("صفقات اليوم الذهبية")}</Text>
                    <Text style={styles.heroSub}>{t("أفضل الأسعار تحت متوسط السوق")}</Text>
                </View>
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingHorizontal: 12, paddingVertical: 8 }} testID="deals-sort">
              {[["discount", "الأعلى خصمًا"], ["savings", "الأكبر توفيرًا"], ["price_asc", "الأرخص"]].map(([key, label]) => (
                <TouchableOpacity key={key} testID={`deals-sort-${key}`} accessibilityRole="button" accessibilityLabel={t(label)} accessibilityState={{ selected: sortBy === key }} onPress={() => setSortBy(key)} style={{ minHeight: 48, paddingHorizontal: 16, borderRadius: 999, justifyContent: "center", borderWidth: 1, borderColor: palette.border, backgroundColor: sortBy === key ? palette.primary : palette.surface }}>
                  <Text style={{ fontWeight: "800", color: sortBy === key ? palette.onPrimary : palette.text }}>{t(label)}</Text>
                </TouchableOpacity>
              ))}
            </View>
            {loading ? <LoadingBlock /> : <FlatList data={items} numColumns={2} keyExtractor={keyExtractor} renderItem={renderItem} contentContainerStyle={{
      padding: 4,
      paddingBottom: 130
    }} onEndReached={loadMore} onEndReachedThreshold={0.4} ListFooterComponent={loadingMore ? <ActivityIndicator color={palette.primary} /> : null} ListEmptyComponent={<EmptyBlock text={loadError ? t("تعذر تحميل البيانات") : t("لا توجد صفقات بارزة الآن")} />} {...FLAT_PERF} />}
        </SafeAreaView>;
}
const makeStyles_styles = (palette) => StyleSheet.create({
  wrap: {
    flex: 1,
    backgroundColor: palette.bg
  },
  title: {
    fontSize: 20,
    fontWeight: "900",
    color: palette.text,
    padding: 16,
    textAlign: "auto"
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16
  },
  addBtn: { minHeight: 44, justifyContent: "center",
    backgroundColor: palette.primary,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: theme.radius.full
  },
  addText: {
    color: palette.primaryFg,
    fontWeight: "800",
    fontSize: 12
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 60
  },
  empty: {
    padding: 40,
    alignItems: "center"
  },
  emptyText: {
    color: palette.textMuted,
    fontSize: 14,
    fontWeight: "700"
  },
  hero: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 16,
    backgroundColor: palette.successBg,
    borderBottomWidth: 1,
    borderBottomColor: palette.border
  },
  heroIcon: {
    fontSize: 38
  },
  heroTitle: {
    fontSize: 18,
    fontWeight: "900",
    color: palette.text,
    textAlign: "auto"
  },
  heroSub: {
    fontSize: 12,
    color: palette.textMuted,
    textAlign: "auto"
  },
  dealBadge: {
    position: "absolute",
    top: 12,
    start: 12,
    backgroundColor: palette.danger,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999
  },
  dealBadgeText: {
    color: palette.onDanger,
    fontSize: 12,
    fontWeight: "900"
  },
  actionBtn: { minHeight: 44,
    marginTop: 4,
    paddingVertical: 6,
    borderRadius: theme.radius.full,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    borderWidth: 1,
    borderColor: palette.primary,
    backgroundColor: palette.primaryTintBg
  },
  actionText: {
    color: palette.primaryText,
    fontWeight: "900",
    fontSize: 12
  }
});