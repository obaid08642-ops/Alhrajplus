/**
 * Search + Category browsing + Notifications + Static pages — bundle of
 * lightweight screens to bring the mobile app to feature parity with the web.
 */
import { useEffect, useState, useCallback, useRef } from "react";
import { showFeedback } from "../feedbackStore";
import { SUPPORT_EMAIL, CONTACT_EMAIL } from "../siteConfig";
import { View, Text, FlatList, TouchableOpacity, Pressable, StyleSheet, ScrollView, ActivityIndicator, TextInput, Linking, Share } from "react-native";
import api, { formatApiError } from "../api";
import { theme, shadow, state as stateTokens } from "../theme";
import { useI18n, stripStatusEmoji } from "../I18nContext";
import { useAuth } from "../AuthContext";
import { useCountry } from "../CountryContext";
import { useThemeMode } from "../ThemeContext";
import ListingCard from "../components/ListingCard";
import LocationPicker, { selectionIds } from "../components/LocationPicker";
import { OptionSheet } from "../components/ui/primitives";
import { SkeletonListingGrid, SkeletonCategoryGrid } from "../components/Skeleton";
import { MessageCircle, MessageSquare, HelpCircle, Bell, FileText, Megaphone, Sparkles, Settings, Globe, Flag, Search, Users, Moon, Sun, Trash2, FolderOpen, User, CheckCheck, ShieldCheck, Car, Eye, ClipboardList, Mail, LogOut, Phone } from "lucide-react-native";
import { routeFromUrl, onNotificationReceived, getPushPermissionState } from "../notifications";
import { resolveIntentKeys, intentHeading } from "../intentResolve";
import { toLatinDigits } from "../latinDigits";
import { listingPageState, nextListingPageParams, appendUniqueById, LISTINGS_PAGE_LIMIT } from "../cursorPaging";
// --- watch-0442 hardening helpers (correct-data behaviour preserved) ---
const recOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const arrOf = (v) => (Array.isArray(v) ? v : []);
const textOf = (v, cap = 200) => (typeof v === "string" || typeof v === "number"
  ? String(v).replace(/[\u0000-\u001F\u007F]/g, " ").slice(0, cap) : "");
const finiteOf = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };
const clampOf = (v, lo, hi) => Math.min(hi, Math.max(lo, finiteOf(v, lo)));
const countOf = (v) => Math.round(clampOf(v, 0, 1000000000));
const pctOf = (v) => Math.round(clampOf(v, 0, 100));
const moneyOf = (v) => { const n = Number(String(v ?? "").replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 1000000000000) : null; };
const idOf = (v) => { const s = textOf(v, 128).trim(); return s && !/[\s/\\?#]/.test(s) ? s : ""; };
const encId = (v) => encodeURIComponent(idOf(v));
const langOf = (v) => (["ar","en","fr","tr","hi","ur","bn","auto"].includes(v) ? v : "ar");
const dateTextOf = (v) => { // invalid date: no display
  if (!v) return ""; const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString();
};
const rowsOf = (v, key = "id") => { // non-array/null-row/duplicate/missing-id sanitization
  const seen = new Set(); const out = [];
  for (const row of arrOf(v)) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const k = idOf(row[key]);
    if (!k || seen.has(k)) continue; seen.add(k);
    out.push(row); if (out.length >= 500) break;
  }
  return out;
};
const stringsOf = (v, cap = 128) => { // deduped capped string list
  const seen = new Set(); const out = [];
  for (const x of arrOf(v)) { const s = textOf(x, cap).trim();
    if (s && !seen.has(s)) { seen.add(s); out.push(s); } if (out.length >= 100) break; }
  return out;
};
const tOf = (fn) => (typeof fn === "function"
  ? (s) => { try { const r = fn(s); return typeof r === "string" ? r : textOf(s, 500); } catch { return textOf(s, 500); } }
  : (s) => textOf(s, 500));
const fnOf = (fn) => (typeof fn === "function" ? fn : () => {});
const labelOf = (map, key, fallback = "") => // whitelist: unknown never rendered raw
  (Object.prototype.hasOwnProperty.call(recOf(map), key) ? textOf(map[key], 200) : fallback);
const paletteOf = (p) => ({ bg: colors.surface, surface: colors.surface, text: colors.brandBlack,
  textMuted: colors.textMuted, border: colors.border, ...recOf(p) });
// double-tap / in-flight action guard, keyed per action
const inflightKeys = new Set();
const onceAsync = async (key, fn) => {
  if (!key || inflightKeys.has(key)) return undefined;
  inflightKeys.add(key);
  try { return await fn(); } finally { inflightKeys.delete(key); }
};
let lastNavAt = 0; let lastNavKey = "";
const goNav = (navigation, route, params) => { // route whitelist + double-tap nav guard
  if (!NAV_ROUTES.includes(route)) return;
  const now = Date.now(); const k = route + JSON.stringify(recOf(params));
  if (k === lastNavKey && now - lastNavAt < 600) return;
  lastNavKey = k; lastNavAt = now;
  try { navigation?.navigate?.(route, params); } catch {}
};

const NAV_ROUTES = ["CategoryListings", "ListingDetail", "Login", "SavedSearches", "Following", "MfaSecurity", "Sessions", "AccountSettings", "PriceAlerts", "MyCars", "StorefrontSettings", "CallHistory", "Support", "NotifSettings", "Notifications", "StaticPage", "SavedSearchResults", "SellerProfile", "Register", "MyListings", "Favorites", "Main"];

const safeColors = { bg: colors.surface, background: colors.surface, surface: colors.surface,
  surfaceCard: colors.surface, surfaceElevated: colors.surfaceSunken, border: colors.border,
  text: colors.brandBlack, textMuted: colors.textMuted, primary: colors.success, primaryHover: colors.success,
  primaryFg: colors.surface, accent: colors.warning, secondary: colors.brandBlack, danger: colors.danger,
  success: colors.success, ...recOf(recOf(theme).colors) };


// FlatList perf defaults — defined once at module scope.
const FLAT_PERF = {
  initialNumToRender: 8,
  maxToRenderPerBatch: 8,
  windowSize: 7,
  removeClippedSubviews: true
};

// ---------- CATEGORIES SCREEN ----------
export function CategoriesScreen({
  navigation
}) { 
  const i18n = recOf(useI18n()); const t = tOf(i18n.t); const lang = langOf(i18n.lang);
  const palette = paletteOf(recOf(useThemeMode()).palette);
  const s = makeStyles_s(palette);
  const country = recOf(recOf(useCountry()).current);
  const [cats, setCats] = useState([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    api.get("/meta/categories", { params: { lang: langOf(lang), view: "summary" } }).then((res) => { const data = recOf(res).data;
      if (alive) setCats(rowsOf(data, "key")); // alive/sequence race guard
    }).catch(() => {
      if (alive) setCats([]);
    }).finally(() => {
      if (alive) setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [lang, country?.code]); // dialect labels follow country
  // Hooks must run before any conditional return: this useCallback used
  // to sit below the loading/empty returns, so the render that received
  // categories called one more hook than the loading render and React
  // threw "Rendered more hooks than during the previous render",
  // replacing the whole app with the root ErrorBoundary (flow 02).
  const renderCat = useCallback(({ item: rawItem }) => { const item = recOf(rawItem); const catName = textOf(item.name || item.name_ar, 120); const subCount = countOf(arrOf(item.subcategories).length); return <TouchableOpacity accessibilityRole="button" accessibilityLabel={catName || t("التصنيف")} onPress={() => { if (idOf(item.key)) goNav(navigation, "CategoryListings", { categoryKey: idOf(item.key), name: catName }); }} style={s.catCard} testID={`mobile-cat-${idOf(item.key)}`}>
            <Text style={s.catName}>{catName}</Text>
            {subCount > 0 && <Text style={s.catSubs}>{subCount} {t("تصنيف فرعي")}</Text>}
        </TouchableOpacity>; }, [navigation, t]);
  if (loading) return <View testID="categories-screen" style={{ flex: 1, backgroundColor: palette.bg }}><SkeletonCategoryGrid count={10} /></View>;
  if (!cats.length) return <View style={s.center} testID="categories-screen"><Text style={s.muted}>{t("لا توجد تصنيفات")}</Text></View>;
  return <View testID="categories-screen" style={{ flex: 1, backgroundColor: palette.bg }}><FlatList data={cats} keyExtractor={c => idOf(recOf(c).key)} numColumns={2} contentContainerStyle={{
    padding: 10
  }} renderItem={renderCat} {...FLAT_PERF} /></View>;
}
export function CategoryListingsScreen({
  route,
  navigation
}) { 
  const i18n = recOf(useI18n()); const t = tOf(i18n.t); const lang = langOf(i18n.lang);
  const palette = paletteOf(recOf(useThemeMode()).palette);
  const s = makeStyles_s(palette);
  const routeParams = recOf(recOf(route).params); const categoryKey = idOf(routeParams.categoryKey); const name = textOf(routeParams.name, 120); const slug = idOf(routeParams.slug);
  // IntentLanding deep-link params (model/jobs kinds, deepLink.js):
  // forwarded to /listings like web IntentLandingPage listingParams.
  const subcategory = idOf(routeParams.subcategory); const brand = idOf(routeParams.brand); const model = idOf(routeParams.model);
  const intentKind = idOf(routeParams.intentKind); const sector = idOf(routeParams.sector);
  // Answer deep links (cheapest/best) carry a sort intent; only the
  // server whitelist may reach /listings.
  const sort = ["price_asc", "price_desc", "popular", "newest", "oldest"]
    .includes(idOf(routeParams.sort)) ? idOf(routeParams.sort) : "";

  const dataVersion = countOf(recOf(useCountry()).dataVersion);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [heading, setHeading] = useState("");
  const [loadError, setLoadError] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const pageRef = useRef({ params: null, cursor: null, page: 1 });
  useEffect(() => {
    setHeading("");
    if (!categoryKey) {
      setItems([]);
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    // IntentLanding slug->key resolution (web parity): URL segments are
    // catalog slugs, listings store stable keys. /seo/landing labels win,
    // then /meta/catalog entries, then the raw slug. Every lookup is
    // best-effort: a failure falls back to the slug, never blocks/fakes.
    const resolveKeys = async () => {
      if ((!intentKind || intentKind.startsWith("answer-")) && !brand && !model && !sector) {
        return { brandKey: brand, modelKey: model, sectorKey: subcategory, heading: "" };
      }
      let landing = null; let brands = null; let models = null;
      try {
        const p = { type: intentKind || (brand ? "make-model" : "jobs-segment"), category: categoryKey };
        if (slug) p.city_id = slug.toLowerCase();
        if (brand) p.brand = brand;
        if (model) p.model = model;
        if (sector) p.sector = sector;
        const res = await api.get("/seo/landing", { params: p });
        landing = res && typeof res === "object" ? res.data : null;
      } catch (_) { landing = null; }
      if (brand) {
        try {
          const res = await api.get(`/meta/catalog/${encodeURIComponent(categoryKey)}`, { params: {} });
          brands = res && res.data ? res.data.entries : null;
        } catch (_) { brands = null; }
        const first = resolveIntentKeys({ landing, brands, brand, model, sector });
        if (model && first.brandKey) {
          try {
            const res = await api.get(`/meta/catalog/${encodeURIComponent(categoryKey)}`, { params: { brand: first.brandKey } });
            models = res && res.data ? res.data.entries : null;
          } catch (_) { models = null; }
        }
      }
      return { ...resolveIntentKeys({ landing, brands, models, brand, model, sector }),
        heading: intentHeading({ landing, brands, models, brand, model, sector, lang }) };
    };
    resolveKeys().then((keys) => {
      if (!alive) return undefined;
      setHeading(textOf(keys.heading, 200));
      const sub = sector ? keys.sectorKey : subcategory;
      const params = {
        category: categoryKey,
        // S5 CityCategory deep link: slug is the city node id;
        // without it this screen showed the whole country.
        ...(slug ? { city_id: slug } : {}),
        ...(sub ? { subcategory: sub } : {}),
        ...(keys.brandKey ? { "cf[brand]": keys.brandKey } : {}),
        ...(keys.modelKey ? { "cf[model]": keys.modelKey } : {}),
        ...(sort ? { sort } : {}),
        limit: LISTINGS_PAGE_LIMIT
      };
      pageRef.current = { params, cursor: null, page: 1 };
      return api.get("/listings", { params });
    }).then(({
      data
    } = {}) => {
      if (alive && data) {
        const state = listingPageState(data, { limit: LISTINGS_PAGE_LIMIT });
        setItems(rowsOf(state.items));
        setHasMore(state.hasMore);
        pageRef.current.cursor = state.nextCursor;
        setLoadError(false);
      }
    }).catch(() => {
      if (alive) { setItems([]); setHasMore(false); setLoadError(true); }
    }).finally(() => {
      if (alive) setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [categoryKey, slug, subcategory, brand, model, sector, intentKind, sort, dataVersion, lang]);
  const loadMore = useCallback(async () => {
    const base = pageRef.current;
    if (loadingMore || !hasMore || !base.params) return;
    setLoadingMore(true);
    try {
      const next = nextListingPageParams(
        { limit: LISTINGS_PAGE_LIMIT, cursor: base.cursor, page: base.page });
      const { data } = await api.get("/listings",
        { params: { ...base.params, ...next } });
      const state = listingPageState(data,
        { limit: LISTINGS_PAGE_LIMIT, loaded: items.length });
      setItems((prev) => appendUniqueById(prev, rowsOf(state.items)));
      setHasMore(state.hasMore);
      pageRef.current = { ...base, cursor: state.nextCursor, page: base.page + 1 };
    } catch (_) { setLoadError(true); }
    finally { setLoadingMore(false); }
  }, [hasMore, items.length, loadingMore]);
  const renderListing = useCallback(({
    item
  }) => <View style={{
    flex: 1,
    padding: 4
  }}>
            <ListingCard listing={item} onPress={() => goNav(navigation, "ListingDetail", {
      id: idOf(recOf(item).id)
    })} />
        </View>, [navigation]);
  return <View style={[s.wrap, { backgroundColor: palette.bg }]} testID="category-listings-screen">
            <Text style={s.pageTitle}>{heading || name || t("التصنيف")}</Text>
            {loading ? <View style={s.center}><ActivityIndicator color={palette.primary} size="large" /></View> : <FlatList data={items} keyExtractor={item => idOf(recOf(item).id)} numColumns={2} contentContainerStyle={{
      padding: 8,
      paddingBottom: 130
    }} renderItem={renderListing} onEndReached={loadMore} onEndReachedThreshold={0.4} ListFooterComponent={loadingMore ? <ActivityIndicator color={palette.primary} /> : null} ListEmptyComponent={<View style={{
      padding: 40,
      alignItems: "center"
    }}><Text style={s.muted}>{loadError ? t("تعذر تحميل البيانات، اسحب للتحديث") : t("لا توجد إعلانات في هذا التصنيف")}</Text></View>} {...FLAT_PERF} />}
        </View>;
}

// ---------- NOTIFICATIONS SCREEN ----------
export function NotificationsScreen({
  navigation
}) { 
  const t = tOf(recOf(useI18n()).t);
  const user = recOf(useAuth()).user || null;
  const palette = paletteOf(recOf(useThemeMode()).palette);
  const s = makeStyles_s(palette);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  // Journey-remaining: cursor pagination past the first 100.
  const [nextCursor, setNextCursor] = useState(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const load = useCallback(async () => {
    if (!user) { setLoading(false); return; }
    setLoading(true); setError("");
    try { const res = await api.get("/notifications", { params: { limit: 100 } }); const data = recOf(res).data; setItems(rowsOf(Array.isArray(data) ? data : recOf(data).items)); const cur = recOf(data).next_cursor; setNextCursor(typeof cur === "string" && cur.length <= 200 ? cur : null); }
    catch (e) { setError(t("تعذر تحميل الإشعارات")); }
    finally { setLoading(false); }
  }, [user, t]);
  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try { const res = await api.get("/notifications", { params: { limit: 100, cursor: nextCursor } }); const data = recOf(res).data; const more = rowsOf(Array.isArray(data) ? data : recOf(data).items); setItems((xs) => { const seen = new Set(rowsOf(xs).map((n) => idOf(recOf(n).id))); return [...rowsOf(xs), ...more.filter((n) => !seen.has(idOf(recOf(n).id)))]; }); const cur = recOf(data).next_cursor; setNextCursor(typeof cur === "string" && cur.length <= 200 && cur !== nextCursor ? cur : null); }
    catch (e) { setError(t("تعذر تحميل الإشعارات")); }
    finally { setLoadingMore(false); }
  };
  useEffect(() => { load(); return onNotificationReceived(load); }, [load]);
  const open = async rawN => { const n = recOf(rawN); if (!idOf(n.id)) return; // missing-id: no action
    return onceAsync(`notif-open-${idOf(n.id)}`, async () => { // double-tap act guard
    try {
      await api.post(`/notifications/${encId(n.id)}/read`);
    } catch (_) {}
    const rawData = n.data && typeof n.data === "object" ? n.data : {};
    const data = rawData.payload && typeof rawData.payload === "object" ? { ...rawData.payload, ...rawData } : rawData;
    let directUrl = textOf(n.url || data.route || data.url || data.deep_link || data.deepLink || data.link, 500);
    // S13: legacy support rows stored '/support' + ticket_id in data.
    if ((directUrl === "/support" || !directUrl) && (data.ticket_id || n.ticket_id)) {
      directUrl = `/support/${encId(data.ticket_id || n.ticket_id)}`;
    }
    if (directUrl) { routeFromUrl(directUrl); return; }
    const legacyType = n.type || data.type || "";
    if (["new_message", "message", "chat"].includes(legacyType) && (data.sender_id || data.user_id)) { routeFromUrl(`/chat?to=${encId(data.sender_id || data.user_id)}${data.convo_id ? `&convo=${encId(data.convo_id)}` : ""}`); return; }
    if ((legacyType === "comment" || legacyType === "comment_reply") && data.listing_id) { routeFromUrl(`/listing/${encId(data.listing_id)}?focus=comments${data.comment_id ? `&comment=${encId(data.comment_id)}` : ""}#comments`); return; }
    if (data.listing_id) { routeFromUrl(`/listing/${encId(data.listing_id)}`); return; }
    routeFromUrl("/notifications"); return;
    });
  };
  // Visual icon + tint per notification type — clean baby-blue family.
  const iconFor = type => {
    switch (type) {
      case "message":
      case "chat": return { Icon: MessageCircle, tint: safeColors.primary };
      case "price_alert":
      case "price_drop":
      case "price_drop_digest": return { Icon: Bell, tint: colors.warning };
      case "listing": return { Icon: FileText, tint: safeColors.success };
      case "promo":
      case "broadcast": return { Icon: Megaphone, tint: safeColors.accent };
      default: return { Icon: Sparkles, tint: safeColors.primary };
    }
  };
  if (!user) return (<View testID="notifications-guest" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 }}>
    <Text style={{ fontSize: 16, fontWeight: "700", textAlign: "center" }}>{t("يجب تسجيل الدخول أولاً")}</Text>
    <TouchableOpacity testID="notifications-guest-login-btn" onPress={() => goNav(navigation, "Login", { returnTo: "Notifications" })} style={{ paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12, backgroundColor: palette.primary }}>
      <Text style={{ color: palette.onMedia, fontWeight: "800" }}>{t("تسجيل الدخول")}</Text>
    </TouchableOpacity>
  </View>);
  const markAll = () => onceAsync("notif-mark-all", async () => { try { await api.post("/notifications/read-all"); setItems(xs => rowsOf(xs).map(n => ({ ...n, read: true }))); } catch (e) { setError(t("تعذر تحديث الإشعارات")); } });
  if (loading) return <View style={s.center} testID="notifications-screen"><ActivityIndicator color={palette.primary} /></View>;
  return <View testID="notifications-screen" style={{ flex: 1, backgroundColor: palette.bg }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16 }}><Text style={s.pageTitle}>{t("الإشعارات")}</Text>{items.some(n => !recOf(n).read) && <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("تعليم الكل كمقروء")} onPress={markAll} style={{ flexDirection: "row", gap: 5, alignItems: "center", padding: 8 }}><CheckCheck size={20} color={palette.primary} /><Text style={{ color: palette.primaryText, fontWeight: "700" }}>{t("تعليم الكل كمقروء")}</Text></TouchableOpacity>}</View>
            {error ? <View accessibilityLiveRegion="polite" style={{ marginHorizontal: 12, marginBottom: 10, padding: 10, borderRadius: 10, backgroundColor: palette.dangerBg, flexDirection: "row", justifyContent: "space-between", gap: 10 }}><Text style={{ color: palette.danger, flex: 1 }}>{error}</Text><TouchableOpacity onPress={load}><Text style={{ color: palette.danger, fontWeight: "700" }}>{t("إعادة المحاولة")}</Text></TouchableOpacity></View> : null}
            <FlatList
              data={items}
              keyExtractor={(n) => idOf(recOf(n).id)}
              {...FLAT_PERF}
              contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 130 }}
              renderItem={({ item }) => {
                const { Icon, tint } = iconFor(textOf(recOf(item).type, 40));
                return <TouchableOpacity accessibilityRole="button" accessibilityLabel={textOf(item.title, 200) || t("الإشعارات")} accessibilityState={{ selected: !item.read }} onPress={() => open(item)} style={[s.notifCard, !item.read && s.notifCardUnread]} testID={`notif-${idOf(item.id)}`}>
                  <View style={[s.notifIconWrap, { backgroundColor: `${tint}22` }]}>
                    <Icon size={22} color={tint} strokeWidth={2.2} />
                  </View>
                  <View style={{ flex: 1, gap: 3 }}>
                    <Text style={s.notifTitle} numberOfLines={1}>{textOf(item.title, 200)}</Text>
                    {textOf(item.body, 500) ? <Text style={s.notifBody} numberOfLines={2}>{textOf(item.body, 500)}</Text> : null}
                    {dateTextOf(item.created_at) ? <Text style={s.notifTime}>{dateTextOf(item.created_at)}</Text> : null}
                  </View>
                  {!item.read && <View style={s.notifDot} />}
                </TouchableOpacity>;
              }}
              ListFooterComponent={nextCursor ? <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("عرض إشعارات أقدم")} accessibilityState={{ disabled: loadingMore, busy: loadingMore }} disabled={loadingMore} onPress={loadMore} testID="notifications-load-more" style={{ alignSelf: "center", paddingHorizontal: 22, paddingVertical: 12, borderRadius: 999, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.surface, marginTop: 8 }}><Text style={{ color: palette.text, fontWeight: "800" }}>{loadingMore ? t("جاري التحميل...") : t("عرض إشعارات أقدم")}</Text></TouchableOpacity> : null}
              ListEmptyComponent={<View style={{ padding: 60, alignItems: "center" }}>
                <Bell size={48} color={palette.textMuted || palette.text} />
                <Text style={[s.muted, { marginTop: 12 }]}>{t("لا توجد إشعارات")}</Text>
              </View>} />
        </View>;
}

// ---------- SETTINGS + STATIC PAGES ----------
export function SettingsScreen({
  navigation
}) { 
  const i18n = recOf(useI18n()); const t = tOf(i18n.t); const lang = langOf(i18n.lang); const setLang = fnOf(i18n.setLang); const supported = stringsOf(i18n.supported, 8).filter((c) => langOf(c) === c);
  const countryCtx = recOf(useCountry()); const country = recOf(countryCtx.current); const countries = rowsOf(countryCtx.countries, "code"); const setCountry = fnOf(countryCtx.setCountry);
  const themeCtx = recOf(useThemeMode()); const palette = paletteOf(themeCtx.palette);
  const s = makeStyles_s(palette); const isDark = !!themeCtx.isDark; const themeMode = ["system","light","dark"].includes(themeCtx.themeMode) ? themeCtx.themeMode : "system"; const toggleDark = fnOf(themeCtx.toggle); const setThemeMode = fnOf(themeCtx.setThemeMode);
  const [langOpen, setLangOpen] = useState(false);
  const [countryOpen, setCountryOpen] = useState(false);
  const authCtx = recOf(useAuth());
  const user = authCtx.user || null;
  const logout = fnOf(authCtx.logout);
  // In-app account deletion (store requirement) lives in account
  // settings, where the server re-authentication proof (password /
  // OTP-or-email code / MFA, emailed confirmation for social-only
  // accounts) is collected before the 48h-cancel deletion request.
  // This entry only navigates there; it never files a confirm-only
  // deletion request.
  const requestAccountDeletion = () => {
    goNav(navigation, "AccountSettings");
  };

  const LANG_LABELS = {
    auto: t("تلقائي حسب الجهاز"),
    ar: t("العربية"),
    en: "English",
    hi: "हिन्दी",
    ur: "اردو",
    bn: "বাংলা",
    fr: "Français"
  };
  return <ScrollView style={[s.wrap, { backgroundColor: palette.bg }]} testID="settings-screen">
            <Text style={s.pageTitle}>{t("الإعدادات")}</Text>
            <View style={s.menu}>
                <View style={s.menuSection} testID="settings-section-appearance" accessibilityRole="header"><Text style={s.menuSectionLabel}>{t("المظهر واللغة والدولة")}</Text></View>
                <TouchableOpacity style={s.menuItem} onPress={toggleDark} testID="settings-dark-toggle">
                    {isDark ? <Moon size={20} color={palette.primary} /> : <Sun size={20} color={palette.primary} />}<Text style={s.menuLabel}>{t("الوضع الداكن")}: {isDark ? t("مفعل") : t("معطل")}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[s.menuItem, themeMode === "system" && s.menuItemActive]} onPress={() => setThemeMode("system")} testID="settings-system-theme">
                    <Settings size={20} color={palette.primary} /><Text style={s.menuLabel}>{t("تلقائي حسب إعدادات الجهاز")}{themeMode === "system" ? ` — ${t("مفعل")}` : ""}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={s.menuItem} onPress={() => setLangOpen(true)} testID="mobile-lang-switcher">
                    <Globe size={20} color={palette.primary} /><Text style={s.menuLabel}>{t("اللغة")}: {labelOf(LANG_LABELS, lang, t("اللغة"))}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={s.menuItem} onPress={() => setCountryOpen(true)} testID="mobile-country-switcher-settings">
                    <Flag size={20} color={palette.primary} /><Text style={s.menuLabel}>{t("دولة التصفح")}: {textOf(country.flag, 8)} {textOf(country.name_ar || country.name, 80) || t("غير محددة")}</Text>
                </TouchableOpacity>
                <View style={s.menuSection} testID="settings-section-activity" accessibilityRole="header"><Text style={s.menuSectionLabel}>{t("نشاطي")}</Text></View>
                {!user && <TouchableOpacity style={s.menuItem} accessibilityRole="button" accessibilityLabel={t("تسجيل الدخول")} onPress={() => goNav(navigation, "Login", { returnTo: "Settings" })} testID="settings-guest-login"><User size={20} color={palette.primary} /><Text style={s.menuLabel}>{t("تسجيل الدخول")}</Text></TouchableOpacity>}
                {!user && <TouchableOpacity style={s.menuItem} accessibilityRole="button" accessibilityLabel={t("حساب جديد")} onPress={() => goNav(navigation, "Register")} testID="settings-guest-register"><User size={20} color={palette.primary} /><Text style={s.menuLabel}>{t("حساب جديد")}</Text></TouchableOpacity>}
                {user && <TouchableOpacity style={s.menuItem} accessibilityRole="button" accessibilityLabel={t("إعلاناتي")} onPress={() => goNav(navigation, "MyListings")} testID="settings-my-listings"><FileText size={20} color={palette.primary} /><Text style={s.menuLabel}>{t("إعلاناتي")}</Text></TouchableOpacity>}
                {user && <TouchableOpacity style={s.menuItem} accessibilityRole="button" accessibilityLabel={t("المفضلة")} onPress={() => goNav(navigation, "Favorites")} testID="settings-favorites"><Sparkles size={20} color={palette.primary} /><Text style={s.menuLabel}>{t("المفضلة")}</Text></TouchableOpacity>}
                {user && <TouchableOpacity style={s.menuItem} onPress={() => goNav(navigation, "SavedSearches")}>
                    <Search size={20} color={palette.primary} /><Text style={s.menuLabel}>{t("الأبحاث المحفوظة")}</Text>
                </TouchableOpacity>}
                {user && <TouchableOpacity style={s.menuItem} onPress={() => goNav(navigation, "Following")}>
                    <Users size={20} color={palette.primary} /><Text style={s.menuLabel}>{t("متابعاتي")}</Text>
                </TouchableOpacity>}
                <View style={s.menuSection} testID="settings-section-account" accessibilityRole="header"><Text style={s.menuSectionLabel}>{t("الحساب والخصوصية والأمان")}</Text></View>
                {user && <TouchableOpacity style={s.menuItem} onPress={() => goNav(navigation, "AccountSettings")} testID="mobile-account-settings"><User size={20} color={palette.primary} /><Text style={s.menuLabel}>{t("إعدادات الحساب")}</Text></TouchableOpacity>}
                {user && <TouchableOpacity style={s.menuItem} onPress={() => goNav(navigation, "MfaSecurity")} testID="mobile-mfa-settings"><ShieldCheck size={20} color={palette.primary} /><Text style={s.menuLabel}>{t("التحقق بخطوتين")}</Text></TouchableOpacity>}
                {user && <TouchableOpacity style={s.menuItem} onPress={() => goNav(navigation, "Sessions")} testID="mobile-sessions-settings"><ShieldCheck size={20} color={palette.primary} /><Text style={s.menuLabel}>{t("جلسات تسجيل الدخول")}</Text></TouchableOpacity>}
                {user && <TouchableOpacity style={s.menuItem} onPress={() => goNav(navigation, "PriceAlerts")} testID="mobile-price-alerts-settings"><Bell size={20} color={palette.primary} /><Text style={s.menuLabel}>{t("تنبيهات الأسعار")}</Text></TouchableOpacity>}
                {user && <TouchableOpacity style={s.menuItem} onPress={() => goNav(navigation, "MyCars")} testID="mobile-my-cars"><Car size={20} color={palette.primary} /><Text style={s.menuLabel}>{t("ملف سيارتي")}</Text></TouchableOpacity>}
                {user && <TouchableOpacity style={s.menuItem} onPress={() => goNav(navigation, "StorefrontSettings")} testID="mobile-storefront-settings"><Settings size={20} color={palette.primary} /><Text style={s.menuLabel}>{t("إعدادات واجهة المتجر")}</Text></TouchableOpacity>}
                {user && <TouchableOpacity style={s.menuItem} onPress={() => goNav(navigation, "CallHistory")} testID="mobile-call-history-settings"><Phone size={20} color={palette.primary} /><Text style={s.menuLabel}>{t("سجل المكالمات الصوتية")}</Text></TouchableOpacity>}
                <View style={s.menuSection} testID="settings-section-notifications" accessibilityRole="header"><Text style={s.menuSectionLabel}>{t("الإشعارات")}</Text></View>
                {user && <TouchableOpacity style={s.menuItem} onPress={() => goNav(navigation, "NotifSettings")}>
                    <Bell size={20} color={palette.primary} /><Text style={s.menuLabel}>{t("إعدادات الإشعارات")}</Text>
                </TouchableOpacity>}
                {user && <TouchableOpacity style={s.menuItem} onPress={() => goNav(navigation, "Notifications")}>
                    <Bell size={20} color={palette.primary} /><Text style={s.menuLabel}>{t("الإشعارات")}</Text>
                </TouchableOpacity>}
                {user && !user.email_verified && <TouchableOpacity style={s.menuItem} testID="mobile-resend-verification" onPress={() => onceAsync("resend-verification", async () => {
                    try {
                      const res = await api.post("/auth/resend-verification", { email: textOf(user.email, 254).trim() });
                      const data = recOf(recOf(res).data);
                      showFeedback(t("إعادة إرسال بريد التحقق"),
                        data.already_verified === true ? t("بريدك موثّق بالفعل")
                        : data.sent === false ? t("تعذر إرسال بريد التحقق") : t("تم"));
                    }
                    catch (e) { showFeedback(t("إعادة إرسال بريد التحقق"), formatApiError(e)); }
                })}>
                    <Bell size={20} color={palette.primary} /><Text style={s.menuLabel}>{t("إعادة إرسال بريد التحقق")}</Text>
                </TouchableOpacity>}
                {user && <TouchableOpacity style={s.menuItem} onPress={requestAccountDeletion} testID="mobile-delete-account">
                    <Trash2 size={20} color={palette.danger} /><Text style={[s.menuLabel, { color: palette.danger }]}>{t("طلب حذف الحساب")}</Text>
                </TouchableOpacity>}
                {user && <TouchableOpacity style={s.menuItem} accessibilityRole="button" accessibilityLabel={t("تسجيل الخروج")} onPress={async () => { await logout(); goNav(navigation, "Main"); }} testID="settings-logout"><LogOut size={20} color={palette.danger} /><Text style={[s.menuLabel, { color: palette.danger }]}>{t("تسجيل الخروج")}</Text></TouchableOpacity>}
                <View style={s.menuSection} testID="settings-section-legal" accessibilityRole="header"><Text style={s.menuSectionLabel}>{t("المساعدة والسياسات")}</Text></View>
                <TouchableOpacity style={s.menuItem} onPress={() => goNav(navigation, user ? "Support" : "StaticPage", user ? undefined : { slug: "contact" })} testID="mobile-support-settings"><HelpCircle size={20} color={palette.primary} /><Text style={s.menuLabel}>{t("الدعم والمساعدة")}</Text></TouchableOpacity>
                <TouchableOpacity style={s.menuItem} onPress={() => goNav(navigation, "StaticPage", {
        key: "safety"
      })} testID="mobile-safety-settings">
                    <ShieldCheck size={20} color={palette.primary} /><Text style={s.menuLabel}>{t("مركز السلامة")}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={s.menuItem} onPress={() => goNav(navigation, "StaticPage", {
        key: "terms"
      })} testID="mobile-terms-settings">
                    <FileText size={20} color={palette.primary} /><Text style={s.menuLabel}>{t("الشروط والأحكام")}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={s.menuItem} onPress={() => goNav(navigation, "StaticPage", {
        key: "privacy"
      })} testID="mobile-privacy-settings">
                    <ShieldCheck size={20} color={palette.primary} /><Text style={s.menuLabel}>{t("سياسة الخصوصية")}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={s.menuItem} onPress={() => goNav(navigation, "StaticPage", {
        key: "refunds"
      })} testID="mobile-refunds-settings">
                    <Text style={s.menuLabel}>{t("سياسة المجانية وعدم الدفع")}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={s.menuItem} onPress={() => goNav(navigation, "StaticPage", {
        key: "about"
      })}>
                    <Text style={s.menuLabel}>{t("عن التطبيق")}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={s.menuItem} onPress={() => goNav(navigation, "StaticPage", {
        key: "contact"
      })}>
                    <Text style={s.menuLabel}>{t("تواصل معنا")}</Text>
                </TouchableOpacity>
            </View>
            {/* Language/country pickers: the one shared option sheet
                (search, check on current, backdrop never wraps list). */}
            <OptionSheet open={langOpen} onClose={() => setLangOpen(false)}
                title={t("اختر اللغة")}
                labels={{ close: t("إغلاق"), search: t("ابحث..."), empty: t("لا توجد نتائج") }}
                options={supported.map((code) => ({
                  key: code, label: labelOf(LANG_LABELS, code, t("اللغة")),
                  testID: `lang-opt-${code}`,
                }))}
                selectedKey={lang}
                onPick={(o) => setLang(o.key)} />
            <OptionSheet open={countryOpen} onClose={() => setCountryOpen(false)}
                title={t("اختر دولة التصفح")}
                labels={{ close: t("إغلاق"), search: t("ابحث..."), empty: t("لا توجد نتائج") }}
                options={countries.map((c) => ({
                  key: idOf(c.code),
                  label: textOf(c.name_ar || c.name, 80),
                  icon: textOf(c.flag, 8)
                    ? <Text style={{ fontSize: 20 }}>{textOf(c.flag, 8)}</Text> : null,
                  testID: `country-opt-${idOf(c.code)}`,
                })).filter((o) => o.key)}
                selectedKey={idOf(country.code)}
                onPick={async (o) => { await setCountry(o.key); }} />
        </ScrollView>;
}

export function MfaSecurityScreen({ navigation }) { 
  const t = tOf(recOf(useI18n()).t);
  const user = recOf(useAuth()).user || null;
  const palette = paletteOf(recOf(useThemeMode()).palette);
  const s = makeStyles_s(palette);
  const [status, setStatus] = useState(null);
  const [statusError, setStatusError] = useState("");
  const [setup, setSetup] = useState(null);
  const [code, setCode] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [newRecoveryCodes, setNewRecoveryCodes] = useState(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    if (!user) return;
    setStatusError("");
    try { const res = await api.get("/auth/mfa/status"); setStatus(recOf(recOf(res).data)); }
    catch (e) { setStatus(null); setStatusError(t("تعذر تحميل البيانات")); }
  }, [t, user]);
  useEffect(() => { load(); }, [load]);
  const enroll = async () => { if (busy) return; setBusy(true); /* double-tap act guard */ setNotice(""); try { const res = await api.post("/auth/mfa/enroll", currentPassword ? { current_password: textOf(currentPassword, 256) } : {}); setCurrentPassword(""); setSetup(recOf(recOf(res).data)); } catch (e) { setNotice(t("تعذر بدء التحقق الثنائي")); } finally { setBusy(false); } };
  const verify = async () => { if (busy || !textOf(code, 12).trim()) return; setBusy(true); setNotice(""); try { const res = await api.post("/auth/mfa/enroll/verify", { code: textOf(code, 12).trim() }); setSetup({ ...recOf(setup), recovery_codes: stringsOf(recOf(recOf(res).data).recovery_codes, 64) }); setCode(""); await load(); } catch (e) { setNotice(formatApiError(e)); } finally { setBusy(false); } };
  const disableConfirmed = async () => { if (busy || !textOf(code, 12).trim()) return; setBusy(true); setNotice(""); try { await api.post("/auth/mfa/disable", { code: textOf(code, 12).trim() }); setSetup(null); setNewRecoveryCodes(null); setCode(""); await load(); setNotice(t("تم تعطيل التحقق الثنائي. سجّل الدخول مجددًا.")); } catch (e) { setNotice(formatApiError(e)); } finally { setBusy(false); } };
  // POST /auth/mfa/recovery-codes {code} — rotates the whole set; the old
  // codes stop working immediately, so this needs the current TOTP code.
  const regenerateConfirmed = async () => {
    if (!recoveryCode.trim() || busy) return;
    setBusy(true); setNotice("");
    try {
      const res = await api.post("/auth/mfa/recovery-codes", { code: textOf(recoveryCode, 12).trim() });
      setNewRecoveryCodes(stringsOf(recOf(recOf(res).data).recovery_codes, 64));
      setRecoveryCode("");
      await load();
    } catch (e) {
      setNotice(formatApiError(e));
    } finally { setBusy(false); }
  };
  const disable = () => {
    if (busy || !textOf(code, 12).trim()) return;
    showFeedback(t("تعطيل التحقق بخطوتين"), t("ستفقد حماية إضافية لحسابك وستحتاج تسجيل الدخول مجددًا. هل أنت متأكد؟"), [
      { text: t("إلغاء"), style: "cancel" },
      { text: t("تعطيل"), style: "destructive", onPress: disableConfirmed },
    ]);
  };
  const regenerateRecoveryCodes = () => {
    if (!recoveryCode.trim() || busy) return;
    showFeedback(t("إنشاء رموز استرداد جديدة"), t("ستُلغى رموز الاسترداد القديمة فورًا. هل أنت متأكد؟"), [
      { text: t("إلغاء"), style: "cancel" },
      { text: t("إنشاء"), style: "destructive", onPress: regenerateConfirmed },
    ]);
  };
  const openOtpauth = async () => {
    const uri = textOf(recOf(setup).otpauth_url || recOf(setup).otpauth_uri, 2048);
    if (!uri.startsWith("otpauth://")) return;
    try { await Linking.openURL(uri); }
    catch (_) { setNotice(t("تعذر فتح تطبيق المصادقة. أدخل المفتاح يدويًا.")); }
  };
  const shownCodes = stringsOf(recOf(setup).recovery_codes, 64).length ? stringsOf(recOf(setup).recovery_codes, 64) : stringsOf(newRecoveryCodes, 64);
  const shareRecoveryCodes = async () => {
    try { await Share.share({ message: shownCodes.join("\n") }); } catch (_) {}
  };
  if (!user) return (<View testID="mfa-security-guest" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 }}>
    <Text style={{ fontSize: 16, fontWeight: "700", textAlign: "center" }}>{t("يجب تسجيل الدخول أولاً")}</Text>
    <TouchableOpacity testID="mfa-security-guest-login-btn" onPress={() => goNav(navigation, "Login", { returnTo: "MfaSecurity" })} style={{ paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12, backgroundColor: palette.primary }}>
      <Text style={{ color: palette.onMedia, fontWeight: "800" }}>{t("تسجيل الدخول")}</Text>
    </TouchableOpacity>
  </View>);
  return (
    <ScrollView testID="mfa-security-screen" style={[s.wrap, { backgroundColor: palette.bg }]} contentContainerStyle={{ padding: 18 }}>
      <Text style={s.pageTitle}>{t("التحقق بخطوتين")}</Text>
      <Text style={s.staticBody}>{status?.enabled ? t("الحماية مفعّلة لحسابك.") : t("أضف تطبيق مصادقة لحماية تسجيل الدخول.")}</Text>
      {status?.enabled ? <Text style={s.staticBody} testID="mobile-mfa-recovery-remaining">{t("رموز الاسترداد المتبقية")}: {countOf(status.recovery_codes_remaining)}</Text> : null}
      {statusError ? <View><Text style={s.errorText}>{statusError}</Text><TouchableOpacity onPress={load} testID="mobile-mfa-retry"><Text style={[s.staticBody, { color: palette.primaryText, fontWeight: "900" }]}>{t("إعادة المحاولة")}</Text></TouchableOpacity></View> : null}
      {notice ? <Text accessibilityLiveRegion="polite" style={s.errorText}>{textOf(notice, 300)}</Text> : null}
      {shownCodes ? (
        <View style={s.enableBioBox} testID="mobile-mfa-recovery-codes">
          <Text style={s.enableBioText}>{t("احفظ رموز الاسترداد الآن؛ لن تظهر مرة أخرى.")}</Text>
          <Text selectable style={s.staticBody}>{shownCodes.join("\n")}</Text>
          <TouchableOpacity onPress={shareRecoveryCodes} testID="mobile-mfa-recovery-share" accessibilityRole="button"><Text style={[s.staticBody, { color: palette.primaryText, fontWeight: "900" }]}>{t("نسخ أو تنزيل رموز الاسترداد")}</Text></TouchableOpacity>
        </View>
      ) : null}
      {setup && !setup.recovery_codes ? (
        <View style={s.enableBioBox}>
          <Text style={s.enableBioText}>{t("أضف المفتاح التالي في تطبيق المصادقة ثم أدخل الرمز:")}</Text>
          <Text selectable style={s.staticBody}>{textOf(setup.secret, 128)}</Text>
          {textOf(setup.otpauth_url || setup.otpauth_uri, 2048).startsWith("otpauth://") ? <TouchableOpacity onPress={openOtpauth} testID="mobile-mfa-otpauth-open" accessibilityRole="button"><Text style={[s.staticBody, { color: palette.primaryText, fontWeight: "900" }]}>{t("فتح في تطبيق المصادقة")}</Text></TouchableOpacity> : null}
          <TextInput placeholderTextColor={palette.textMuted} placeholder={t("رمز من 6 أرقام")} value={code} onChangeText={(v) => setCode(textOf(v, 12))} maxLength={12} accessibilityLabel={t("رمز التحقق")} style={s.input} testID="mobile-mfa-enroll-code" />
          <TouchableOpacity onPress={verify} disabled={busy} style={[s.btn, busy && s.btnDisabled]} testID="mobile-mfa-enroll-verify"><Text style={s.btnText}>{t("تأكيد وتفعيل")}</Text></TouchableOpacity>
        </View>
      ) : status?.enabled ? (
        <>
          <View style={s.enableBioBox}>
            <Text style={s.enableBioText}>{t("رموز الاسترداد")}</Text>
            <Text style={s.staticBody}>{t("أدخل رمز تطبيق المصادقة لإنشاء رموز جديدة؛ ستُلغى الرموز القديمة فورًا.")}</Text>
            <TextInput placeholderTextColor={palette.textMuted} placeholder={t("رمز من 6 أرقام")} value={recoveryCode} onChangeText={(v) => setRecoveryCode(toLatinDigits(textOf(v, 12)).replace(/\D/g, ""))} maxLength={12} accessibilityLabel={t("رمز التحقق")} keyboardType="numeric" style={s.input} testID="mobile-mfa-recovery-code" />
            <TouchableOpacity onPress={regenerateRecoveryCodes} disabled={busy || !recoveryCode.trim()} style={[s.btn, (busy || !recoveryCode.trim()) && s.btnDisabled]} testID="mobile-mfa-recovery-regenerate">
              <Text style={s.btnText}>{t("إنشاء رموز استرداد جديدة")}</Text>
            </TouchableOpacity>
          </View>
          <View style={s.enableBioBox}>
            <TextInput placeholderTextColor={palette.textMuted} placeholder={t("رمز لتعطيل الحماية")} value={code} onChangeText={(v) => setCode(textOf(v, 12))} maxLength={12} accessibilityLabel={t("رمز التحقق")} style={s.input} testID="mobile-mfa-disable-code" />
            <TouchableOpacity onPress={disable} disabled={busy} style={s.enableBioNo}><Text style={s.enableBioNoText}>{t("تعطيل التحقق بخطوتين")}</Text></TouchableOpacity>
          </View>
        </>
      ) : !setup ? (
        <View style={s.enableBioBox}>
          <Text style={s.enableBioText}>{t("أدخل كلمة المرور الحالية لتأكيد هويتك قبل تفعيل التحقق بخطوتين")}</Text>
          <TextInput placeholderTextColor={palette.textMuted} placeholder={t("كلمة المرور الحالية")} value={currentPassword} onChangeText={(v) => setCurrentPassword(textOf(v, 256))} maxLength={256} secureTextEntry autoComplete="current-password" accessibilityLabel={t("كلمة المرور الحالية")} style={s.input} testID="mobile-mfa-current-password" />
          <TouchableOpacity onPress={enroll} disabled={busy} style={[s.btn, busy && s.btnDisabled]} testID="mobile-mfa-enroll"><Text style={s.btnText}>{t("تفعيل التحقق بخطوتين")}</Text></TouchableOpacity>
        </View>
      ) : null}
      <TouchableOpacity onPress={() => goNav(navigation, "Sessions")} style={[s.btn, { marginTop: 14 }]} testID="mobile-mfa-sessions">
        <Text style={s.btnText}>{t("جلسات تسجيل الدخول")}</Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

// Local fallback used only when the network call fails — keeps UX intact offline.
// i18n-data: keys below are translated via t() inside StaticPageScreen.
// Stored as plain keys; translated inside the component to avoid evaluating `t`
// at module-load time (which would throw before any screen mounts).
const STATIC_FALLBACK_KEYS = {
  terms: {
    title: "الشروط والأحكام",
    body: "باستخدامك تطبيق شاري فإنك توافق على شروط الاستخدام." // i18n-data
  },
  privacy: {
    title: "سياسة الخصوصية",
    body: "نحرص على حماية بياناتك، ولا نبيعها لأي طرف ثالث. نشارك البيانات فقط مع مزوّدي الخدمة اللازمين لتشغيل المنصة كما هو موضح في سياسة الخصوصية الكاملة على الموقع." // i18n-data
  },
  about: {
    title: "عن التطبيق",
    body: "شاري — منصة بيع وشراء عربية مدعومة بالذكاء الاصطناعي." // i18n-data
  },
  contact: {
    title: "تواصل معنا",
    body: `${SUPPORT_EMAIL}\n${CONTACT_EMAIL}`
  },
  safety: {
    title: "مركز السلامة", // i18n-data
    body: "لا ترسل مالاً أو رمز تحقق، ولا تفتح روابط دفع أو توصيل خارج المنصة." // i18n-data
  },
  // /refunds is the free/no-payment policy (web RefundsPage twin):
  // every feature is free, the platform never holds deal money, so
  // there is nothing to refund through the platform. Earned coins
  // come only from referral/inviting others.
  refunds: {
    title: "سياسة المجانية وعدم الدفع", // i18n-data
    body: "كل ميزات شاري مجانية، والمنصة لا تستلم أموال الصفقات ولا تحتفظ بها، فلا يوجد مبلغ يُسترد عبر المنصة. العملات تُكتسب فقط بالإحالة ودعوة الآخرين، ولا تُشترى ولا تُشحن. أي اتفاق على رد ثمن سلعة يكون مباشرة بين البائع والمشتري." // i18n-data
  }
};
export function StaticPageScreen({
  route
}) { 
  const i18n = recOf(useI18n()); const t = tOf(i18n.t); const lang = langOf(i18n.lang);
  const palette = paletteOf(recOf(useThemeMode()).palette);
  const s = makeStyles_s(palette);

  const rawSlug = textOf(recOf(recOf(route).params).key || recOf(recOf(route).params).slug, 32); const slug = Object.prototype.hasOwnProperty.call(STATIC_FALLBACK_KEYS, rawSlug) ? rawSlug : "about"; // slug whitelist
  const STATIC_FALLBACK = Object.fromEntries(Object.entries(STATIC_FALLBACK_KEYS).map(([k, v]) => [k, {
    title: t(v.title),
    body: v.body.includes("@") ? stripStatusEmoji(v.body) : t(v.body)
  }]));
  const [page, setPage] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => {
    let mounted = true;
    setLoading(true);
    // Every slug — refunds included — fetches the complete text from
    // /static-pages (the Worker now serves the full web policy for
    // all six slugs, ar+en). The old refunds pin rendered a short
    // local summary because the server body was stale; that server
    // copy is fixed, so pinning only truncated the policy.
    api.get(`/static-pages/${encId(slug)}`, { params: { lang: lang === "en" ? "en" : "ar" } }).then((res) => { const data = recOf(recOf(res).data);
      if (!mounted) return;
      const body = textOf(data.body, 20000);
      if (!body) throw new Error("empty_static_page");
      setLoadFailed(false);
      setPage({
        // Server-managed pages may be localized already.  Translating known
        // Arabic fallback copy keeps the offline and seeded pages aligned.
        title: t(textOf(data.title, 200)),
        body: body.includes("@") && !/[\u0600-\u06FF]/.test(body) ? stripStatusEmoji(body) : t(body)
      });
    }).catch(() => {
      if (!mounted) return;
      // Offline summary only, and it must say so with a retry —
      // never silently present the summary as the complete policy.
      setLoadFailed(true);
      setPage(STATIC_FALLBACK[slug] || STATIC_FALLBACK.about);
    }).finally(() => {
      if (mounted) setLoading(false);
    });
    return () => {
      mounted = false;
    };
  }, [slug, lang, reloadKey]);
  if (loading) return <View style={{
    flex: 1,
    justifyContent: "center"
  }} testID="static-page-screen"><ActivityIndicator color={palette.primary} /></View>;
  return <ScrollView style={[s.wrap, { backgroundColor: palette.bg }]} testID="static-page-screen" contentContainerStyle={{
    padding: 18
  }}>
            <Text style={s.pageTitle} testID="static-page-title">{textOf(recOf(page).title, 200)}</Text>
            {loadFailed ? <View testID="static-page-load-failed">
              <Text style={s.errorText}>{t("تعذر تحميل البيانات")}</Text>
              <TouchableOpacity onPress={() => setReloadKey((k) => k + 1)} testID="static-page-retry" accessibilityRole="button" accessibilityLabel={t("إعادة المحاولة")} style={{ minHeight: 48, justifyContent: "center" }}>
                <Text style={[s.staticBody, { color: palette.primaryText, fontWeight: "900" }]}>{t("إعادة المحاولة")}</Text>
              </TouchableOpacity>
            </View> : null}
            <Text selectable style={s.staticBody} testID="static-page-body">{textOf(recOf(page).body, 20000)}</Text>
        </ScrollView>;
}
const makeStyles_s = (palette) => StyleSheet.create({
  wrap: {
    flex: 1,
    backgroundColor: palette.bg
  },
  modalBg: {
    flex: 1,
    backgroundColor: palette.mediaOverlay,
    justifyContent: "center",
    alignItems: "center",
    padding: 24
  },
  sheet: {
    width: "100%",
    maxWidth: 440,
    backgroundColor: palette.surface,
    borderRadius: 20,
    padding: 16,
    shadowColor: palette.primaryTint,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.18,
    shadowRadius: 24,
    elevation: 12
  },
  sheetTitle: {
    fontSize: 16,
    fontWeight: "900",
    color: palette.text,
    textAlign: "auto",
    marginBottom: 12
  },
  sheetRow: {
    paddingVertical: 14,
    paddingHorizontal: 12,
    borderRadius: 16,
    marginVertical: 2
  },
  sheetRowActive: {
    backgroundColor: palette.primaryTintBg
  },
  sheetRowText: {
    fontSize: 16,
    color: palette.text,
    textAlign: "auto",
    fontWeight: "700"
  },
  center: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 20
  },
  muted: {
    color: palette.textMuted,
    textAlign: "center",
    padding: 20
  },
  pageTitle: {
    fontSize: 20,
    fontWeight: "900",
    color: palette.text,
    padding: 16,
    textAlign: "auto"
  },
  catCard: {
    flex: 1,
    margin: 6,
    padding: 16,
    backgroundColor: palette.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: palette.border,
    alignItems: "center"
  },
  catName: {
    fontSize: 16,
    fontWeight: "800",
    color: palette.text,
    textAlign: "center"
  },
  catSubs: {
    fontSize: 12,
    color: palette.textMuted,
    marginTop: 4
  },
  notifItem: {
    padding: 14,
    borderBottomWidth: 1,
    borderBottomColor: palette.border,
    backgroundColor: palette.surface
  },
  notifUnread: {
    backgroundColor: palette.surfaceElevated
  },
  // New card-based notification design — soft shadow + 20 radius + icon avatar.
  notifCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 14,
    backgroundColor: palette.surfaceCard,
    borderRadius: 20,
    marginBottom: 10,
    ...shadow.card
  },
  notifCardUnread: {
    backgroundColor: palette.surface,
    shadowOpacity: 0.10
  },
  notifIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center"
  },
  notifEmoji: {
    fontSize: 20
  },
  notifTitle: {
    fontWeight: "900",
    color: palette.text,
    textAlign: "auto",
    fontSize: 14
  },
  notifBody: {
    color: palette.textMuted,
    fontSize: 12,
    marginTop: 2,
    textAlign: "auto",
    lineHeight: 17
  },
  notifTime: {
    color: palette.textSubtle,
    fontSize: 12,
    fontWeight: "700",
    textAlign: "auto",
    marginTop: 4
  },
  notifDot: {
    width: 9,
    height: 9,
    borderRadius: 999,
    backgroundColor: palette.accent
  },
  menu: {
    marginHorizontal: 16,
    backgroundColor: palette.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: palette.border,
    overflow: "hidden"
  },
  menuItem: {
    minHeight: 52,
    padding: 14,
    borderBottomWidth: 1,
    borderBottomColor: palette.border,
    flexDirection: "row",
    alignItems: "center",
    gap: 10
  },
  menuItemActive: {
    backgroundColor: `${palette.primary}14`
  },
  menuLabel: {
    color: palette.text,
    fontWeight: "700",
    textAlign: "auto"
  },
  menuSection: {
    paddingHorizontal: 14,
    paddingTop: 16,
    paddingBottom: 6,
    backgroundColor: palette.surfaceElevated
  },
  menuSectionLabel: {
    fontSize: 12,
    fontWeight: "900",
    color: palette.textMuted,
    textAlign: "auto"
  },
  staticBody: {
    color: palette.text,
    fontSize: 14,
    lineHeight: 22,
    textAlign: "auto"
  },
  switchRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    padding: 14,
    borderBottomWidth: 1,
    borderBottomColor: palette.border
  },
  switchLabel: {
    color: palette.text,
    fontWeight: "700",
    fontSize: 14,
    textAlign: "auto"
  },
  // MFA security screen (previously referenced but never defined)
  enableBioBox: {
    backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border,
    borderRadius: 16, padding: 14, marginTop: 14, gap: 10
  },
  enableBioText: { color: palette.text, fontSize: 14, fontWeight: "700", lineHeight: 21 },
  enableBioNo: {
    borderWidth: 1, borderColor: palette.danger, borderRadius: 14,
    paddingVertical: 12, alignItems: "center"
  },
  enableBioNoText: { color: palette.danger, fontWeight: "700", fontSize: 14 },
  input: {
    borderWidth: 1, borderColor: palette.border, borderRadius: 14,
    paddingHorizontal: 13, paddingVertical: 12, fontSize: 16, color: palette.text,
    backgroundColor: palette.surface
  },
  btn: {
    backgroundColor: palette.primary, borderRadius: 14,
    paddingVertical: 13, alignItems: "center"
  },
  btnDisabled: { opacity: 0.55 },
  btnText: { color: palette.onPrimary, fontWeight: "700", fontSize: 14 },
  errorText: { color: palette.danger, fontSize: 14, fontWeight: "700", marginTop: 10, lineHeight: 19 }
});

// ---------- SAVED SEARCHES + FOLLOWING ----------
export function SavedSearchesScreen({
  navigation
}) { 
  const t = tOf(recOf(useI18n()).t);
  const palette = paletteOf(recOf(useThemeMode()).palette);
  const s = makeStyles_s(palette);
  const user = recOf(useAuth()).user || null;

  const [items, setItems] = useState([]);
  const [mutedSearches, setMutedSearches] = useState(new Set());
  const [loading, setLoading] = useState(true);
  const load = () => {
    if (!user) { setLoading(false); return; }
    setLoading(true);
    api.get("/search/saved").then(({
      data
    }) => setItems(rowsOf(Array.isArray(data) ? data : recOf(data).items))).catch(() => setItems([])).finally(() => setLoading(false));
    // Slice A: one mutes fetch drives every row's mute toggle.
    api.get("/notification-mutes").then(({ data }) => {
      const rows = rowsOf(recOf(data).items, "target_id");
      setMutedSearches(new Set(rows.filter(m => m.scope === "search").map(m => idOf(m.target_id))));
    }).catch(() => setMutedSearches(new Set()));
  };
  useEffect(() => {
    load();
  }, []);
  const toggleMute = async item => {
    const id = idOf(recOf(item).id); if (!id) return;
    const muted = recOf(item).alerts_enabled === false || mutedSearches.has(id);
    try { await api.patch(`/search/saved/${encId(id)}`, { alerts_enabled: muted }); load(); } catch (_) { showFeedback(t("خطأ"), t("تعذر تنفيذ الإجراء")); }
  };
  const del = async id => {
    try {
      if (!idOf(id)) return; await api.delete(`/search/saved/${encId(id)}`);
      load();
    } catch (_) { showFeedback(t("خطأ"), t("تعذر تنفيذ الإجراء")); }
  };
  if (!user) return (<View testID="saved-searches-guest" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 }}>
    <Text style={{ fontSize: 16, fontWeight: "700", textAlign: "center" }}>{t("يجب تسجيل الدخول أولاً")}</Text>
    <TouchableOpacity testID="saved-searches-guest-login-btn" onPress={() => goNav(navigation, "Login", { returnTo: "SavedSearches" })} style={{ paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12, backgroundColor: palette.primary }}>
      <Text style={{ color: palette.onMedia, fontWeight: "800" }}>{t("تسجيل الدخول")}</Text>
    </TouchableOpacity>
  </View>);
  if (loading) return <View style={{
    flex: 1,
    justifyContent: "center"
  }} testID="saved-searches-screen"><ActivityIndicator color={palette.primary} /></View>;
  return <View style={{
    flex: 1,
    backgroundColor: palette.bg
  }} testID="saved-searches-screen">
            <Text style={{
      padding: 16,
      fontSize: 18,
      fontWeight: "900",
      color: palette.text,
      textAlign: "auto"
    }}>{t("الأبحاث المحفوظة")}</Text>
            <FlatList data={items} keyExtractor={it => idOf(recOf(it).id)} renderItem={({
      item
    }) => <View style={s.menuItem}>
                        <Pressable onPress={async () => { try { if (!idOf(item.id)) return; const res = await api.get(`/search/saved/${encId(item.id)}/run`); const data = recOf(recOf(res).data); goNav(navigation, "SavedSearchResults", { title: textOf(item.q, 200), items: rowsOf(data.items), total: countOf(data.total) }); } catch (_) { showFeedback(t("خطأ"), t("تعذر تنفيذ الطلب.")); } }} style={({ pressed }) => [{ flex: 1 }, pressed && { opacity: stateTokens.pressedOpacity }]}>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><Search size={20} color={safeColors.primary} /><Text style={s.menuLabel}>{textOf(item.q, 200) || t("بحث بالفلاتر")}</Text></View>
                            <Text style={{ fontSize: 12, color: safeColors.textMuted, textAlign: "auto" }}>{(item.alerts_enabled === false || mutedSearches.has(idOf(item.id))) ? t("التنبيهات متوقفة") : t("تنبيهات مفعلة")}</Text>
                            {[item.category, item.subcategory, item.city,
                              item.min_price != null || item.max_price != null
                                ? `${item.min_price != null ? countOf(item.min_price) : 0}–${item.max_price != null ? countOf(item.max_price) : "∞"}` : "",
                              ...Object.entries(recOf(item.filters)).filter(([, v]) => v !== false && v != null && v !== "").map(([k, v]) => `${textOf(k, 40)}: ${textOf(String(v), 60)}`)
                            ].filter(Boolean).join(" · ") ? <Text style={{
          color: safeColors.textMuted,
          fontSize: 12,
          textAlign: "auto"
        }}>{[item.category, item.subcategory, item.city,
                              item.min_price != null || item.max_price != null
                                ? `${item.min_price != null ? countOf(item.min_price) : 0}–${item.max_price != null ? countOf(item.max_price) : "∞"}` : "",
                              ...Object.entries(recOf(item.filters)).filter(([, v]) => v !== false && v != null && v !== "").map(([k, v]) => `${textOf(k, 40)}: ${textOf(String(v), 60)}`)
                            ].filter(Boolean).join(" · ")}</Text> : null}
                        </Pressable>
                        <TouchableOpacity accessibilityRole="button" accessibilityState={{ selected: item.alerts_enabled === false || mutedSearches.has(idOf(item.id)) }} accessibilityLabel={(item.alerts_enabled === false || mutedSearches.has(idOf(item.id))) ? t("إلغاء كتم إشعارات هذا البحث") : t("كتم إشعارات هذا البحث")} onPress={() => toggleMute(item)} testID={`saved-mute-${item.id}`} style={{ paddingHorizontal: 10, paddingVertical: 8, borderRadius: 999, backgroundColor: palette.surfaceElevated }}>
                          <Text style={{ fontSize: 12, fontWeight: "700", color: palette.text }}>{(item.alerts_enabled === false || mutedSearches.has(idOf(item.id))) ? t("إلغاء كتم إشعارات هذا البحث") : t("كتم إشعارات هذا البحث")}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("حذف البحث المحفوظ")} onPress={() => del(item.id)} testID={`saved-del-${item.id}`}>
                            <Trash2 size={20} color={safeColors.danger} style={{ margin: 6 }} />
                        </TouchableOpacity>
                    </View>} ListEmptyComponent={<View style={{
      padding: 40,
      alignItems: "center"
    }}><Text style={{
        color: palette.textMuted
      }}>{t("لا توجد أبحاث محفوظة")}</Text></View>} {...FLAT_PERF} />
        </View>;
}
export function SavedSearchResultsScreen({ route }) {
  const t = tOf(recOf(useI18n()).t);
  const palette = paletteOf(recOf(useThemeMode()).palette);
  const routeParams = recOf(recOf(route).params); const items = rowsOf(routeParams.items);
  return <View style={{ flex: 1, backgroundColor: palette.bg }}><Text style={{ padding: 16, fontSize: 18, fontWeight: "900", color: palette.text, textAlign: "auto" }}>{textOf(routeParams.title, 200) || t("نتائج البحث")}</Text><Text style={{ paddingHorizontal: 16, paddingBottom: 8, color: palette.textMuted, textAlign: "auto", fontSize: 12 }}>{countOf(routeParams.total) || items.length} {t("نتيجة")}</Text><FlatList data={items} keyExtractor={item => idOf(recOf(item).id)} renderItem={({ item }) => <ListingCard listing={item} />} numColumns={2} contentContainerStyle={{ padding: 8, paddingBottom: 100 }} ListEmptyComponent={<View style={{ padding: 48, alignItems: "center" }}><Text style={{ color: palette.textMuted }}>{t("لا توجد نتائج مطابقة")}</Text></View>} {...FLAT_PERF} /></View>;
}

export function FollowingScreen({
  navigation
}) { 
  const t = tOf(recOf(useI18n()).t);
  const user = recOf(useAuth()).user || null;
  const palette = paletteOf(recOf(useThemeMode()).palette);
  const s = makeStyles_s(palette);

  const [data, setData] = useState({
    categories: [],
    sellers: [],
    locations: [],
    totals: {}
  });
  const [followOffset, setFollowOffset] = useState(0);
  const [locSel, setLocSel] = useState({});
  const followCountry = textOf(recOf(recOf(useCountry()).current).code, 8).toUpperCase() || "SA";
  const [followTotal, setFollowTotal] = useState(0);
  const [sellerMap, setSellerMap] = useState({}); // id -> { name, avatar }
  const [allCats, setAllCats] = useState([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!user) { setLoading(false); return; }
    api.get("/meta/categories", { params: { view: "summary" } }).then(({ data: rows }) => {
      const list = Array.isArray(rows?.items) ? rows.items : rows;
      setAllCats(rowsOf(list, "key").filter(c => idOf(c.key) && c.key !== "all"));
    }).catch(() => {});
    api.get("/following", { params: { limit: 50, offset: 0 } }).then(async ({
      data
    }) => {
      const d = { categories: rowsOf(recOf(data).categories, "category"), sellers: rowsOf(recOf(data).sellers, "seller_id"), locations: rowsOf(recOf(data).locations, "location_id"), totals: recOf(recOf(data).totals) }; setData(d);
      setFollowOffset(50);
      // total sums three independently-paged lists: keying the
      // load-more button off the sum showed it when every list was
      // already complete (40 sellers + 40 categories). The longest
      // list decides whether another page exists.
      const totals0 = recOf(recOf(data).totals);
      setFollowTotal(Math.max(countOf(totals0.categories),
        countOf(totals0.sellers), countOf(totals0.locations),
        countOf(recOf(data).total) && !Object.keys(totals0).length
          ? countOf(recOf(data).total) : 0));
      // Fetch seller details in parallel so we can show real names.
      const ids = stringsOf(d.sellers.map(x => x.seller_id), 128).filter((x) => idOf(x));
      if (ids.length) {
        const results = await Promise.all(ids.map(id => api.get(`/sellers/${encId(id)}`).then(r => [id, r.data]).catch(() => [id, null])));
        const map = {};
        for (const [id, info] of results) {
          if (info) map[id] = {
            name: textOf(recOf(info).name || recOf(info).username, 120) || id,
            avatar: textOf(recOf(info).avatar, 500)
          };
        }
        setSellerMap(map);
      }
    }).catch(() => {}).finally(() => setLoading(false));
  }, [user]);
  if (!user) return (<View testID="following-guest" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 }}>
    <Text style={{ fontSize: 16, fontWeight: "700", textAlign: "center" }}>{t("يجب تسجيل الدخول أولاً")}</Text>
    <TouchableOpacity testID="following-guest-login-btn" onPress={() => goNav(navigation, "Login", { returnTo: "Following" })} style={{ paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12, backgroundColor: palette.primary }}>
      <Text style={{ color: palette.onMedia, fontWeight: "800" }}>{t("تسجيل الدخول")}</Text>
    </TouchableOpacity>
  </View>);
  if (loading) return <View style={{
    flex: 1,
    justifyContent: "center"
  }} testID="following-screen"><ActivityIndicator color={palette.primary} /></View>;
  return <ScrollView style={{
    flex: 1,
    backgroundColor: palette.bg
  }} testID="following-screen">
            <Text style={{
      padding: 16,
      fontSize: 18,
      fontWeight: "900",
      color: palette.text,
      textAlign: "auto"
    }}>{t("متابعاتي")}</Text>
            <Text style={{
      paddingHorizontal: 16,
      fontSize: 14,
      fontWeight: "800",
      color: palette.textMuted,
      textAlign: "auto"
    }}>{t("التصنيفات")}</Text>
            <View testID="category-follow-picker" style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingHorizontal: 16, paddingVertical: 8 }}>
              {allCats.map(c => {
                const isFollowed = data.categories.some(x => x.category === c.key);
                return <Pressable key={c.key} disabled={isFollowed} accessibilityRole="button" accessibilityState={{ disabled: isFollowed }} accessibilityLabel={`${t("متابعة تصنيف")} ${c.name_ar || c.key}`} testID={`follow-category-${c.key}`} onPress={async () => { try { await api.post(`/follow/category/${encId(c.key)}`); setData(d => ({ ...recOf(d), categories: rowsOf([...arrOf(recOf(d).categories), { category: idOf(c.key) }], "category") })); } catch (_) { showFeedback(t("خطأ"), t("تعذر تنفيذ الطلب.")); } }} style={({ pressed }) => [{ minHeight: 48, justifyContent: "center", paddingHorizontal: 12, borderRadius: 999, borderWidth: 1, borderColor: palette.border, backgroundColor: isFollowed ? palette.primary : palette.surface }, pressed && { opacity: stateTokens.pressedOpacity }]}>
                  <Text style={{ fontSize: 14, fontWeight: "700", color: isFollowed ? palette.surface : palette.text }}>{c.name_ar || c.key}{isFollowed ? "" : ` · ${t("متابعة")}`}</Text>
                </Pressable>;
              })}
            </View>
            {data.categories.length === 0 ? <Text style={{
      padding: 16,
      color: palette.textMuted,
      textAlign: "auto"
    }}>{t("لا يوجد")}</Text> : data.categories.map(c => <View key={c.category} style={s.menuItem}>
                        <TouchableOpacity onPress={() => goNav(navigation, "CategoryListings", {
        categoryKey: c.category,
        name: c.category
      })} style={{
        flex: 1
      }}>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><FolderOpen size={20} color={safeColors.primary} /><Text style={s.menuLabel}>{c.category}</Text></View>
                        </TouchableOpacity>
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إلغاء المتابعة")} onPress={async () => {
        try {
          await api.delete(`/follow/category/${encId(c.category)}`);
          setData(d => ({
            ...d,
            categories: d.categories.filter(x => x.category !== c.category)
          }));
        } catch (_) { showFeedback(t("خطأ"), t("تعذر تنفيذ الطلب.")); }
      }}>
                            <Trash2 size={20} color={safeColors.danger} style={{ margin: 6 }} />
                        </TouchableOpacity>
                    </View>)}
            <Text style={{
      paddingHorizontal: 16,
      paddingTop: 12,
      fontSize: 14,
      fontWeight: "800",
      color: palette.textMuted,
      textAlign: "auto"
    }}>{t("البائعون")}</Text>
            {data.sellers.length === 0 ? <Text style={{
      padding: 16,
      color: palette.textMuted,
      textAlign: "auto"
    }}>{t("لا يوجد")}</Text> : data.sellers.map(s2 => {
      const info = sellerMap[s2.seller_id];
      const displayName = textOf(recOf(info).name, 120) || t("بائع");
      return <View key={s2.seller_id} style={s.menuItem}><TouchableOpacity style={{ flex: 1 }} onPress={() => goNav(navigation, "SellerProfile", {
        sellerId: s2.seller_id
      })} testID={`following-seller-${s2.seller_id}`}>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><User size={20} color={palette.primary} /><Text style={s.menuLabel}>{displayName}</Text></View>
                        </TouchableOpacity><Pressable accessibilityRole="button" accessibilityLabel={t("إلغاء المتابعة")} onPress={async () => { try { await api.post(`/sellers/${encId(s2.seller_id)}/follow`); setData(d => ({ ...d, sellers: d.sellers.filter(x => x.seller_id !== s2.seller_id) })); } catch (_) { showFeedback(t("خطأ"), t("تعذر تنفيذ الطلب.")); } }} testID={`following-seller-unfollow-${s2.seller_id}`} style={({ pressed }) => pressed ? { opacity: stateTokens.pressedOpacity } : null}><Trash2 size={20} color={palette.danger} style={{ margin: 6 }} /></Pressable></View>;
    })}
            <Text style={{
      paddingHorizontal: 16,
      paddingTop: 12,
      fontSize: 14,
      fontWeight: "800",
      color: palette.textMuted,
      textAlign: "auto"
    }}>{t("المدن والمناطق")}</Text>
            <View style={{ paddingHorizontal: 16, paddingVertical: 8 }}>
                <LocationPicker country={followCountry} value={locSel} onChange={setLocSel} />
                <TouchableOpacity accessibilityRole="button" testID="follow-location-add"
                    onPress={async () => {
                        const ids = recOf(selectionIds(locSel));
                        const locId = idOf(ids.location_id || ids.city_id || ids.region_id);
                        if (!locId) return;
                        try {
                            const { data: res } = await api.post(`/follow/location/${encId(locId)}`);
                            setData(d => ({ ...d, locations: rowsOf([...arrOf(d.locations), { location_id: locId, name: textOf(recOf(res).name, 120) }], "location_id") }));
                        } catch (_) { showFeedback(t("خطأ"), t("تعذر تنفيذ الطلب.")); }
                    }}
                    style={{ marginTop: 8, padding: 11, borderRadius: 12, backgroundColor: palette.primary, alignItems: "center" }}>
                    <Text style={{ color: palette.onMedia, fontWeight: "800" }}>{t("متابعة هذه المدينة")}</Text>
                </TouchableOpacity>
            </View>
            {(data.locations || []).length === 0 ? <Text style={{
      padding: 16,
      color: palette.textMuted,
      textAlign: "auto"
    }}>{t("لا يوجد")}</Text> : data.locations.map(loc => <View key={loc.location_id} style={s.menuItem}>
                        <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8 }}>
                            <Text style={s.menuLabel}>{textOf(loc.name_ar || loc.name || loc.location_name, 120) || loc.location_id}</Text>
                        </View>
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إلغاء المتابعة")} testID={`following-location-unfollow-${loc.location_id}`} onPress={async () => {
        try {
          await api.delete(`/follow/location/${encId(loc.location_id)}`);
          setData(d => ({ ...d, locations: (d.locations || []).filter(x => x.location_id !== loc.location_id) }));
        } catch (_) { showFeedback(t("خطأ"), t("تعذر تنفيذ الطلب.")); }
      }}>
                            <Trash2 size={20} color={safeColors.danger} style={{ margin: 6 }} />
                        </TouchableOpacity>
                    </View>)}
            {followOffset < followTotal && <TouchableOpacity accessibilityRole="button" testID="following-load-more" onPress={async () => {
        try {
          const { data: more } = await api.get("/following", { params: { limit: 50, offset: followOffset } });
          setData(d => ({
            categories: rowsOf([...arrOf(d.categories), ...arrOf(recOf(more).categories)], "category"),
            sellers: rowsOf([...arrOf(d.sellers), ...arrOf(recOf(more).sellers)], "seller_id"),
            locations: rowsOf([...arrOf(d.locations), ...arrOf(recOf(more).locations)], "location_id"),
            totals: recOf(recOf(more).totals),
          }));
          setFollowOffset(followOffset + 50);
          const totals1 = recOf(recOf(more).totals);
          setFollowTotal(Math.max(countOf(totals1.categories),
            countOf(totals1.sellers), countOf(totals1.locations)));
        } catch (_) { showFeedback(t("خطأ"), t("تعذر تنفيذ الطلب.")); }
      }} style={{ margin: 16, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: palette.border, alignItems: "center" }}>
                <Text style={{ fontWeight: "800", color: palette.text }}>{t("عرض المزيد")}</Text>
            </TouchableOpacity>}
        </ScrollView>;
}

// ---------- NOTIFICATION SETTINGS ----------
import { ToggleSwitch } from "../components/ui/primitives";
import { colors } from "../theme";
export function NotifSettingsScreen({ navigation }) { 
  const t = tOf(recOf(useI18n()).t);
  const user = recOf(useAuth()).user || null;
  const palette = paletteOf(recOf(useThemeMode()).palette);
  const s = makeStyles_s(palette);

  const [prefs, setPrefs] = useState({});
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [pushHardDenied, setPushHardDenied] = useState(false);
  useEffect(() => {
    let alive = true;
    getPushPermissionState().then((perm) => {
      if (alive) setPushHardDenied(perm.status === "denied" && perm.canAskAgain === false);
    }).catch(() => {});
    return () => { alive = false; };
  }, []);
  const load = useCallback(() => {
    if (!user) { setLoaded(true); return; }
    setLoaded(false);
    setLoadError(false);
    api.get("/push/preferences").then(({
      data
    }) => {
      setPrefs(recOf(data));
      setLoaded(true);
    }).catch(() => {
      // Never render switches from an empty prefs object: every row
      // would read "off" while the server default is on, and toggling
      // would PUT the wrong value.
      setLoadError(true);
      setLoaded(true);
    });
  }, [user]);
  useEffect(() => {
    load();
  }, [load]);
  const toggle = async k => { if (!ROWS.some(([rk]) => rk === k)) return; // key whitelist
    return onceAsync(`notif-pref-${k}`, async () => { // double-tap act guard
    const prev = prefs[k];
    const next = !prev;
    setPrefs(p => ({
      ...p,
      [k]: next
    }));
    try {
      // /push/preferences (web NotificationsPanel parity): the email
      // toggle is channels.email there; every other row is a flat
      // canonical pref key.
      await api.put("/push/preferences",
        k === "email_notifications" ? { channels: { email: next } } : { [k]: next });
    } catch (_) {
      // Revert the optimistic flip: a failed PUT must not leave the
      // switch showing a state the server never stored.
      setPrefs(p => ({ ...recOf(p), [k]: prev }));
    }
    });
  };
  const saveQuiet = async (key, next) => {
    if (!["quiet_start", "quiet_end"].includes(key)) return;
    return onceAsync(`notif-${key}`, async () => {
      const prev = prefs[key];
      setPrefs(p => ({ ...recOf(p), [key]: next }));
      try {
        await api.put("/push/preferences", { [key]: next });
      } catch (_) {
        setPrefs(p => ({ ...recOf(p), [key]: prev }));
      }
    });
  };
  const quietRow = (key, label) => {
    const raw = prefs[key];
    const value = Number.isInteger(raw) && raw >= 0 && raw <= 23 ? raw : null;
    const step = (delta) => {
      if (value === null) return saveQuiet(key, delta > 0 ? 23 : 7);
      const next = value + delta;
      return saveQuiet(key, next < 0 || next > 23 ? null : next);
    };
    return <View key={key} style={s.switchRow}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={`${label} -`} onPress={() => step(-1)} testID={`notif-${key}-minus`} style={{ padding: 10, minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}><Text style={{ fontSize: 18, fontWeight: "900", color: palette.text }}>{"−"}</Text></TouchableOpacity>
        <Text testID={`notif-${key}-value`} style={{ minWidth: 52, textAlign: "center", fontWeight: "800", color: palette.text }}>{value === null ? t("بدون") : `${String(value).padStart(2, "0")}:00`}</Text>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={`${label} +`} onPress={() => step(1)} testID={`notif-${key}-plus`} style={{ padding: 10, minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}><Text style={{ fontSize: 18, fontWeight: "900", color: palette.text }}>{"+"}</Text></TouchableOpacity>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Moon size={20} color={palette.text} />
        <Text style={s.switchLabel}>{label}</Text>
      </View>
    </View>;
  };
  const ROWS = [["notifications_enabled", Bell, t("كل الإشعارات")], ["price_alerts", Bell, t("تنبيهات الأسعار")], ["category_alerts", FolderOpen, t("تنبيهات التصنيفات")], ["messages", MessageCircle, t("رسائل المحادثة")], ["listing_status", ClipboardList, t("حالة الإعلانات")], ["watchlist", Eye, t("قائمة المتابعة")], ["comments", MessageSquare, t("التعليقات والردود")], ["listing_questions", HelpCircle, t("أسئلة وأجوبة")], ["broadcasts", Megaphone, t("الإعلانات العامة")], ["deals", Sparkles, t("صفقات اليوم والمزادات")], ["jobs", FileText, t("تحديثات الوظائف")], ["stale_listing_alerts", Bell, t("تنبيه الإعلان الراكد")], ["email_notifications", Mail, t("إشعارات البريد الإلكتروني")]];
  if (!user) return (<View testID="notif-settings-guest" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 }}>
    <Text style={{ fontSize: 16, fontWeight: "700", textAlign: "center" }}>{t("يجب تسجيل الدخول أولاً")}</Text>
    <TouchableOpacity testID="notif-settings-guest-login-btn" onPress={() => goNav(navigation, "Login", { returnTo: "NotifSettings" })} style={{ paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12, backgroundColor: palette.primary }}>
      <Text style={{ color: palette.onMedia, fontWeight: "800" }}>{t("تسجيل الدخول")}</Text>
    </TouchableOpacity>
  </View>);
  if (!loaded) return <View style={{
    flex: 1,
    justifyContent: "center"
  }} testID="notif-settings-screen"><ActivityIndicator color={palette.primary} /></View>;
  if (loadError) return <View style={{
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: palette.bg
  }} testID="notif-settings-error"><TouchableOpacity onPress={load} testID="notif-settings-retry"><Text style={{
      color: palette.primaryText,
      fontWeight: "900",
      padding: 16
    }}>{t("إعادة المحاولة")}</Text></TouchableOpacity></View>;
  return <ScrollView testID="notif-settings-screen" style={{
    flex: 1,
    backgroundColor: palette.bg
  }}>
            <Text style={{
      padding: 16,
      fontSize: 18,
      fontWeight: "900",
      color: palette.text,
      textAlign: "auto"
    }}>{t("إعدادات الإشعارات")}</Text>
            <View style={{
      marginHorizontal: 16,
      backgroundColor: palette.surface,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: palette.border,
      overflow: "hidden"
    }}>
                {ROWS.map(([k, RowIcon, label]) => <View key={k} style={s.switchRow}>
                        <ToggleSwitch checked={!!prefs[k]} onChange={() => toggle(k)} label={label} testID={`notif-toggle-${k}`} />
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                            <RowIcon size={20} color={palette.text} />
                            <Text style={s.switchLabel}>{label}</Text>
                        </View>
                    </View>)}
                {quietRow("quiet_start", t("ساعات الهدوء من"))}
                {quietRow("quiet_end", t("ساعات الهدوء إلى"))}
            </View>
            {pushHardDenied && <Pressable testID="notif-open-device-settings" accessibilityRole="button" accessibilityLabel={t("الإعدادات")} onPress={() => { Linking.openSettings().catch(() => {}); }} style={({ pressed }) => [{ marginHorizontal: 16, marginTop: 12, padding: 14, borderRadius: 12, backgroundColor: palette.primary, alignItems: "center" }, pressed && { opacity: stateTokens.pressedOpacity }]}>
                <Text style={{ color: palette.onPrimary, fontWeight: "700" }}>{t("الإشعارات مرفوضة من إعدادات الجهاز")} — {t("الإعدادات")}</Text>
            </Pressable>}
            <Text style={{ padding: 16, fontSize: 12, color: palette.textMuted || palette.text, textAlign: "auto" }}>{t("تتأجل إشعارات الجهاز في هذه الساعات وتصل بعدها. المكالمات الواردة لا تتأجل.")}</Text>
        </ScrollView>;
}