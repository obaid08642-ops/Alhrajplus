// Web↔mobile parity screens (Axis D): mirrors of web-only pages —
// HiddenListings (/hidden-listings), VerifySeller (/verify-seller),
// Compare (/compare) and MarketReport (/market/...). Same backend
// endpoints and same honest labelling as the web twins; no new data.
import { useCallback, useEffect, useRef, useState } from "react";
import {
    View, Text, ScrollView, FlatList, TouchableOpacity, TextInput,
    ActivityIndicator, StyleSheet, Share, Linking,
} from "react-native";
import api, { formatApiError } from "../api";
import { colors, shadow } from "../theme";
import { useCountry } from "../CountryContext";
import { useI18n } from "../I18nContext";
import { toLatinDigits } from "../latinDigits";
import { useAuth } from "../AuthContext";
import ListingCard from "../components/ListingCard";
import { setHiddenCached } from "../listingFlags";
import ListingCompareMobile from "../components/ListingCompareMobile";
import { loadCompareIds } from "../compareStore";
import { useThemeMode } from "../ThemeContext";
import CityPickerMobile from "../components/CityPickerMobile";
import { SITE_URL } from "../siteConfig";
import { Select } from "../components/ui/primitives";
// FlatList perf defaults — defined once at module scope.
const FLAT_PERF = {
  initialNumToRender: 8,
  maxToRenderPerBatch: 8,
  windowSize: 7,
  removeClippedSubviews: true
};



function field(obj, key) {
  try { return obj?.[key]; } catch (_) { return undefined; }
}
function recordOf(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}
function plainCopyOf(v) {
  const rec = recordOf(v);
  const out = {};
  let keys = [];
  try { keys = Object.keys(rec).slice(0, 200); } catch (_) { keys = []; }
  for (const key of keys) out[key] = field(rec, key);
  return out;
}
function safeHookValue(fn) {
  try { return fn(); } catch (_) { return null; }
}
function textOf(v, max = 500) {
  if (typeof v === "string") return v.slice(0, max);
  if (typeof v === "number" && Number.isFinite(v)) return String(v).slice(0, max);
  return "";
}
function idOf(v) {
  const s = textOf(v, 200).trim();
  return s || "";
}
function rowsOf(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const row of v.slice(0, 500)) {
    if (row && typeof row === "object" && !Array.isArray(row)) out.push(plainCopyOf(row));
  }
  return out;
}
function itemsOf(data) {
  return rowsOf(field(data, "items"));
}
function finiteOf(v, fallback = 0) {
  try {
    const num = typeof v === "number" || typeof v === "string" ? Number(toLatinDigits(v)) : NaN;
    return Number.isFinite(num) ? num : fallback;
  } catch (_) { return fallback; }
}
function numberTextOf(v) {
  return finiteOf(v, 0).toLocaleString("en-US");
}
function errorTextOf(err, fallback) {
  try {
    const detail = field(field(field(err, "response"), "data"), "detail");
    const formatted = typeof formatApiError === "function" ? formatApiError(detail) : "";
    return textOf(formatted) || fallback;
  } catch (_) { return fallback; }
}

const colorOf = (key, fallback) => {
  const value = field(colors, key);
  return typeof value === "string" && value ? value : fallback;
};
const primaryColor = colorOf("primary", colors.primary);
const bgColor = colorOf("bg", colors.surface);
const surfaceColor = colorOf("surface", colors.surface);
const textColor = colorOf("text", colors.brandBlack);
const textMutedColor = colorOf("textMuted", colors.textMuted);
const borderColor = colorOf("border", colors.border);
const shadowCard = (() => {
  const card = field(shadow, "card");
  return card && typeof card === "object" && !Array.isArray(card) ? card : {};
})();
function useSafeT() {
  const i18n = safeHookValue(useI18n);
  const tRaw = field(i18n, "t");
  const t = useCallback((v) => { try { const r = typeof tRaw === "function" ? tRaw(v) : v; return typeof r === "string" && r ? r.slice(0, 500) : v; } catch (_) { return v; } }, [tRaw]);
  return { t, lang: textOf(field(i18n, "lang"), 20) };
}
function useAlive() {
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);
  return aliveRef;
}
function countryOf() {
  const ctx = safeHookValue(useCountry);
  return { country: textOf(field(ctx, "country"), 20), dataVersion: field(ctx, "dataVersion") };
}
function navigateOf(nav, route, params) {
  try {
    const navigate = field(nav, "navigate");
    if (typeof navigate === "function") navigate(route, params);
  } catch (_) {}
}
function hiddenIdOf(row) {
  const listing = plainCopyOf(field(row, "listing"));
  return idOf(field(listing, "id")) || idOf(field(row, "listing_id")) || idOf(field(row, "id"));
}


// ---------- HIDDEN LISTINGS (web AccountCollectionPage kind=hidden) ----------
export function HiddenListingsScreen(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const navigation = field(props, "navigation");
    const { t } = useSafeT();
    const rawUser = field(safeHookValue(useAuth), "user");
    const user = rawUser && typeof rawUser === "object" && !Array.isArray(rawUser) ? plainCopyOf(rawUser) : null;
    const userId = idOf(field(user, "id"));
    const { country, dataVersion } = countryOf();
    const aliveRef = useAlive();
    const loadSeqRef = useRef(0);
    const unhideRef = useRef(new Set());
    const loginRef = useRef(0);
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState("");
    const [total, setTotal] = useState(0);
    const [loadingMore, setLoadingMore] = useState(false);
    const load = useCallback(async () => {
        const seq = ++loadSeqRef.current;
        const current = () => aliveRef.current && loadSeqRef.current === seq;
        if (aliveRef.current) { setLoading(true); setError(""); }
        try {
            const response = await api.get("/hidden-listings", { params: { limit: 50, offset: 0 } });
            const data = field(response, "data");
            if (current()) {
                const rows = Array.isArray(data) ? rowsOf(data) : itemsOf(data);
                setItems(rows);
                const tot = field(data, "total");
                setTotal(Number.isSafeInteger(tot) && tot >= 0 ? tot : rows.length);
            }
        } catch (e) {
            if (current()) setError(errorTextOf(e, t("تعذر تحميل البيانات")));
        } finally { if (current()) setLoading(false); }
    }, [t, aliveRef]);
    const loadMore = useCallback(async () => {
        if (loadingMore || items.length >= total) return;
        setLoadingMore(true);
        try {
            const response = await api.get("/hidden-listings",
                { params: { limit: 50, offset: items.length } });
            if (!aliveRef.current) return;
            const data = field(response, "data");
            const rows = Array.isArray(data) ? rowsOf(data) : itemsOf(data);
            setItems((prev) => [...prev,
                ...rows.filter((n) => !prev.some((x) => hiddenIdOf(x) === hiddenIdOf(n)))]);
            const tot = field(data, "total");
            if (Number.isSafeInteger(tot) && tot >= 0) setTotal(tot);
        } catch (e) {
            if (aliveRef.current) setError(errorTextOf(e, t("تعذر تحميل البيانات")));
        } finally { if (aliveRef.current) setLoadingMore(false); }
    }, [items.length, loadingMore, total, t, aliveRef]);
    useEffect(() => { if (userId) load(); }, [load, dataVersion, userId]);
    const unhide = async (rawId) => {
        const id = idOf(rawId);
        if (!id || unhideRef.current.has(id)) return; // double-tap unhide guard
        unhideRef.current.add(id);
        if (aliveRef.current) setBusy(id);
        try {
            await api.delete(`/hidden-listings/${encodeURIComponent(id)}`);
            try { setHiddenCached(userId, id, false); } catch (_) {}
            if (aliveRef.current) setItems((rows) => (Array.isArray(rows) ? rows : []).filter((r) => hiddenIdOf(r) !== id));
        } catch (e) {
            if (aliveRef.current) setError(errorTextOf(e, t("تعذر تنفيذ الإجراء")));
        } finally {
            unhideRef.current.delete(id);
            if (aliveRef.current) setBusy((prev) => (prev === id ? "" : prev));
        }
    };
    if (!user) return (<View testID="hidden-listings-guest" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 }}>
      <Text style={{ fontSize: 16, fontWeight: "700", textAlign: "center" }}>{t("يجب تسجيل الدخول أولاً")}</Text>
      <TouchableOpacity testID="hidden-listings-guest-login-btn" accessibilityRole="button" accessibilityLabel={t("تسجيل الدخول")} onPress={() => { const now = Date.now(); if (now - loginRef.current < 600) return; loginRef.current = now; navigateOf(navigation, "Login", { returnTo: "HiddenListings" }); }} style={{ paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12, backgroundColor: palette.primary }}>
        <Text style={{ color: palette.onMedia, fontWeight: "800" }}>{t("تسجيل الدخول")}</Text>
      </TouchableOpacity>
    </View>);
    if (loading) return <View style={s.center} testID="hidden-listings-screen" accessibilityRole="progressbar" accessibilityLabel={t("جاري التحميل…")}><ActivityIndicator color={primaryColor} size="large" /></View>;
    return (
        <View style={s.wrap} testID="hidden-listings-screen">
            {!!error && <Text style={s.error}>{error}</Text>}
            <FlatList
                data={items} numColumns={2}
                keyExtractor={(r, index) => hiddenIdOf(r) || `hidden-${index}`}
                contentContainerStyle={{ padding: 8, paddingBottom: 130 }}
                renderItem={({ item: rawItem }) => {
                    const item = plainCopyOf(rawItem);
                    const rawListing = field(item, "listing");
                    const listing = rawListing && typeof rawListing === "object" && !Array.isArray(rawListing) ? plainCopyOf(rawListing) : item;
                    const id = hiddenIdOf(item);
                    return (
                        <View style={{ flex: 1, margin: 4 }}>
                            <ListingCard listing={listing} />
                            <TouchableOpacity testID={`unhide-${id}`} disabled={busy === id || !id}
                                onPress={() => unhide(id)} style={s.unhideBtn}
                                accessibilityRole="button" accessibilityLabel={t("إظهار الإعلان")}
                                accessibilityState={{ disabled: busy === id || !id, busy: busy === id }}>
                                <Text style={s.unhideText}>{t("إظهار الإعلان")}</Text>
                            </TouchableOpacity>
                        </View>
                    );
                }}
                onEndReached={loadMore} onEndReachedThreshold={0.4}
                ListFooterComponent={loadingMore ? <ActivityIndicator color={primaryColor} /> : null}
                ListEmptyComponent={<Text style={s.muted}>{t("لا توجد بيانات بعد")}</Text>}
                {...FLAT_PERF}
            />
        </View>
    );
}

// ---------- VERIFY SELLER (web VerifySellerPage) ----------
export function VerifySellerScreen() { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const { t } = useSafeT();
    const { country } = countryOf();
    const aliveRef = useAlive();
    const checkRef = useRef(false);
    const [phone, setPhone] = useState("");
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState(null);
    const [error, setError] = useState("");
    const check = async () => {
        const cleanPhone = textOf(phone, 40).trim();
        if (!cleanPhone || busy || checkRef.current) return;
        checkRef.current = true;
        if (aliveRef.current) { setBusy(true); setError(""); setResult(null); }
        try {
            const response = await api.get("/verify/phone", { params: { phone: cleanPhone, country_code: country } });
            if (aliveRef.current) setResult(plainCopyOf(field(response, "data")));
        } catch (e) {
            if (aliveRef.current) setError(errorTextOf(e, t("تعذر تحميل البيانات")));
        } finally {
            checkRef.current = false;
            if (aliveRef.current) setBusy(false);
        }
    };
    const resultFound = field(result, "found") === true;
    const memberSince = textOf(field(result, "member_since"), 100);
    const resultCountry = textOf(field(result, "country_code"), 20);
    return (
        <ScrollView style={s.wrap} contentContainerStyle={s.content}>
            <Text style={s.title}>{t("التحقق من البائع")}</Text>
            <Text style={s.muted}>{t("أدخل رقم جوال البائع للتحقق من حسابه قبل التعامل معه")}</Text>
            <TextInput placeholderTextColor={palette.textMuted} testID="verify-seller-phone" accessibilityLabel={t("رقم الجوال")} style={s.input} keyboardType="phone-pad"
                placeholder="+9665xxxxxxxx" value={phone} onChangeText={(v) => setPhone(toLatinDigits(textOf(v, 40)).replace(/[^0-9+]/g, "").slice(0, 20))} />
            <TouchableOpacity testID="verify-seller-check" disabled={busy || !phone.trim()} onPress={check}
                style={[s.btn, (busy || !phone.trim()) && s.disabled]}
                accessibilityRole="button" accessibilityLabel={t("تحقق الآن")}
                accessibilityState={{ disabled: busy || !phone.trim(), busy }}>
                <Text style={s.btnText}>{busy ? t("جاري التحميل…") : t("تحقق الآن")}</Text>
            </TouchableOpacity>
            {!!error && <Text style={s.error}>{error}</Text>}
            {result && (resultFound ? (
                <View style={[s.section, shadowCard]} testID="verify-result-found">
                    <Text style={s.body}>{field(result, "phone_verified") === true ? t("حساب مسجل وموثّق") : t("حساب مسجل — الجوال غير موثّق")}</Text>
                    {!!memberSince && <Text style={s.muted}>{t("عضو منذ")} {memberSince}</Text>}
                    {!!resultCountry && <Text style={s.muted}>{resultCountry}</Text>}
                </View>
            ) : (
                <View style={[s.section, shadowCard]} testID="verify-result-missing">
                    <Text style={s.body}>{t("لا يوجد حساب مسجل بهذا الرقم")}</Text>
                    <Text style={s.muted}>{t("شاري وسيط فقط لربط البائع بالمشتري ولا نتلقى أي مدفوعات. يُرجى توخي الحذر، التحقق من المنتج، والمقابلة في أماكن عامة آمنة عند إتمام الصفقة.")}</Text>
                </View>
            ))}
        </ScrollView>
    );
}

// ---------- COMPARE (web ComparePage, GET /seo/compare) ----------
export function CompareScreen(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const { t, lang } = useSafeT();
    const params = plainCopyOf(field(field(props, "route"), "params"));
    const routeIds = textOf(field(params, "ids"), 500);
    const routeCountry = textOf(field(params, "country_code") || field(params, "country"), 8).toUpperCase();
    const [storedIds, setStoredIds] = useState(null);
    useEffect(() => {
        let cancelled = false;
        loadCompareIds().then((ids) => { if (!cancelled) setStoredIds(ids); });
        return () => { cancelled = true; };
    }, [routeIds]);
    const listingMode = routeIds.split(",").filter(Boolean).length >= 2
        || (storedIds !== null && storedIds.length >= 2);
    // All hooks before the listingMode return (S27): shareRef/data/
    // state/effect used to sit below it, so switching between
    // listing-compare and platform-compare changed hook count.
    const shareRef = useRef(0);
    const [data, setData] = useState(null);
    const [state, setState] = useState("loading");
    const payloadLang = lang === "en" ? "en" : "ar";
    useEffect(() => {
        if (listingMode) return undefined;
        let cancelled = false;
        setState("loading");
        api.get("/seo/compare", { params: { lang: payloadLang } })
            .then((response) => { if (!cancelled) { setData(plainCopyOf(field(response, "data"))); setState("ready"); } })
            .catch(() => { if (!cancelled) setState("error"); });
        return () => { cancelled = true; };
    }, [payloadLang, listingMode]);
    if (listingMode) {
        return (
            <ScrollView style={s.wrap} contentContainerStyle={s.content} testID="compare-screen">
                <Text style={s.title}>{t("مقارنة إعلانات")}</Text>
                <ListingCompareMobile navigation={field(props, "navigation")}
                    routeIds={routeIds} routeCountry={routeCountry} />
            </ScrollView>
        );
    }
    const title = textOf(field(data, "title"), 300) || t("مقارنة منصات الإعلانات المبوبة");
    const compareRows = rowsOf(field(data, "rows"));
    const platforms = rowsOf(field(data, "platforms"));
    return (
        <ScrollView style={s.wrap} contentContainerStyle={s.content} testID="compare-screen">
            <Text style={s.title}>{title}</Text>
            {state === "loading" && <Text style={s.muted}>{t("جاري التحميل…")}</Text>}
            {state === "error" && <Text style={s.muted}>{t("تعذر تحميل المقارنة حاليًا.")}</Text>}
            {state === "ready" && data && (
                <>
                    <Text style={s.body}>{textOf(field(data, "intro"), 2000)}</Text>
                    <Text style={s.muted}>{t("تاريخ مراجعة المصادر")}: {textOf(field(data, "reviewed_at"), 100)} • {t("آخر تحديث")}: {textOf(field(data, "updated_at"), 100)}</Text>
                    {compareRows.map((row, rowIndex) => (
                        <View key={textOf(field(row, "feature"), 200) || `row-${rowIndex}`} style={[s.section, shadowCard]}>
                            <Text style={s.cardTitle}>{textOf(field(row, "feature"), 300)}</Text>
                            {!!textOf(field(row, "note"), 1000) && <Text style={s.muted}>{textOf(field(row, "note"), 1000)}</Text>}
                            {platforms.map((platform, platformIndex) => (
                                <Text key={textOf(field(platform, "key"), 100) || `platform-${platformIndex}`} style={s.body}>{textOf(field(platform, "name"), 200)}: {textOf(field(recordOf(field(row, "values")), textOf(field(platform, "key"), 100)), 500)}</Text>
                            ))}
                        </View>
                    ))}
                    <Text style={s.cardTitle}>{t("المصادر")}</Text>
                    {platforms.filter((platform) => /^https?:\/\//i.test(textOf(field(platform, "source"), 2000))).map((platform, platformIndex) => {
                        const source = textOf(field(platform, "source"), 2000);
                        const name = textOf(field(platform, "name"), 200);
                        return (
                        <TouchableOpacity key={textOf(field(platform, "key"), 100) || `source-${platformIndex}`} accessibilityRole="link" accessibilityLabel={name || source} onPress={() => { try { const opened = Linking.openURL(source); if (opened && typeof opened.catch === "function") opened.catch(() => {}); } catch (_) {} }}>
                            <Text style={s.link}>{name}: {source}</Text>
                        </TouchableOpacity>
                        );
                    })}
                    <Text style={s.muted}>{textOf(field(data, "disclaimer"), 2000)}</Text>
                    <TouchableOpacity style={s.btn} accessibilityRole="button" accessibilityLabel={t("مشاركة")}
                        onPress={() => { const now = Date.now(); if (now - shareRef.current < 600) return; shareRef.current = now; try { const shared = Share.share({ title, message: `${title}\n${SITE_URL}/compare`, url: `${SITE_URL}/compare` }); if (shared && typeof shared.catch === "function") shared.catch(() => {}); } catch (_) {} }}>
                        <Text style={s.btnText}>{t("مشاركة")}</Text>
                    </TouchableOpacity>
                </>
            )}
        </ScrollView>
    );
}

// ---------- MARKET REPORT (web MarketReportPage, GET /seo/market-report) ----------
export function MarketReportScreen(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const { t } = useSafeT();
    const { country, dataVersion } = countryOf();
    const aliveRef = useAlive();
    const runRef = useRef(false);
    const runSeqRef = useRef(0);
    const params = plainCopyOf(field(field(props, "route"), "params"));
    const [category, setCategory] = useState(textOf(field(params, "category"), 100) || "cars");
    const [brand, setBrand] = useState(textOf(field(params, "brand"), 100));
    const [model, setModel] = useState(textOf(field(params, "model"), 100));
    const [cityId, setCityId] = useState(textOf(field(params, "cityId"), 100));
    const [cityName, setCityName] = useState("");
    // Pickers from DB lists (categories + brand/model catalogs):
    // the form used to demand hand-typed English slugs.
    const [catOptions, setCatOptions] = useState([]);
    const [brandOptions, setBrandOptions] = useState([]);
    const [modelOptions, setModelOptions] = useState([]);
    const [listState, setListState] = useState("loading");
    const catalogName = category === "cars" ? "cars"
        : category === "phones" ? "phones" : "";
    const cleanOptions = (data) => {
        const rows = Array.isArray(field(data, "items")) ? field(data, "items")
            : Array.isArray(field(data, "entries")) ? field(data, "entries")
            : Array.isArray(data) ? data : [];
        const seen = new Set(); const out = [];
        for (const r of rows.slice(0, 500)) {
            const rec = recordOf(r);
            const key = textOf(field(rec, "key"), 100).trim();
            const label = textOf(field(rec, "name_ar"), 100).trim()
                || textOf(field(rec, "label"), 100).trim()
                || textOf(field(rec, "name"), 100).trim() || key;
            if (!key || key === "all" || seen.has(key)) continue;
            seen.add(key); out.push({ key, label });
        }
        return out;
    };
    useEffect(() => {
        let cancelled = false;
        api.get("/meta/categories", { params: { view: "summary" } })
            .then(({ data }) => { if (!cancelled) { setCatOptions(cleanOptions(data)); setListState("ready"); } })
            .catch(() => { if (!cancelled) setListState("error"); });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    useEffect(() => {
        if (!catalogName) { setBrandOptions([]); return undefined; }
        let cancelled = false;
        api.get(`/meta/catalog/${catalogName}`)
            .then(({ data }) => { if (!cancelled) setBrandOptions(cleanOptions(data)); })
            .catch(() => { if (!cancelled) setBrandOptions([]); });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [catalogName]);
    useEffect(() => {
        if (!catalogName || !brand) { setModelOptions([]); return undefined; }
        let cancelled = false;
        api.get(`/meta/catalog/${catalogName}`, { params: { brand } })
            .then(({ data }) => { if (!cancelled) setModelOptions(cleanOptions(data)); })
            .catch(() => { if (!cancelled) setModelOptions([]); });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [catalogName, brand]);
    const [data, setData] = useState(null);
    const [state, setState] = useState("idle");
    // Deep-link parity with the three web MarketReportPage routes:
    // parseDeepLink passes type + the country the link names. That
    // country is authoritative for this report (isolation: a report
    // link must not silently re-scope to the device country); the
    // selected country is only the fallback for in-app entry.
    const paramType = ["model-country", "model-city", "city-category"]
        .includes(field(params, "type")) ? field(params, "type") : "";
    const paramCountryRaw = textOf(field(params, "country"), 8).toUpperCase();
    const reportCountry = ["SA", "AE", "KW", "QA", "BH", "OM", "EG"].includes(paramCountryRaw)
        ? paramCountryRaw
        : (/^[A-Z]{2}$/.test(textOf(country, 8).toUpperCase()) ? textOf(country, 8).toUpperCase() : "");
    const autoRunRef = useRef(false);
    const seenDataVersionRef = useRef(dataVersion);
    const run = async () => {
        if (runRef.current) return; // double-tap market-report guard
        runRef.current = true;
        const seq = ++runSeqRef.current;
        const current = () => aliveRef.current && runSeqRef.current === seq;
        if (aliveRef.current) { setState("loading"); setData(null); }
        const type = paramType || (brand.trim() && model.trim()
            ? (cityId.trim() ? "model-city" : "model-country") : "city-category");
        const query = { type, category: category.trim().toLowerCase(),
            ...(reportCountry ? { country_code: reportCountry } : {}) };
        if (type !== "city-category") {
            query.brand = brand.trim().toLowerCase();
            query.model = model.trim().toLowerCase();
        }
        if (type !== "model-country") query.city_id = cityId.trim().toLowerCase();
        try {
            const response = await api.get("/seo/market-report", { params: query });
            const payload = plainCopyOf(field(response, "data"));
            if (current()) {
                setData(payload);
                setState(finiteOf(field(payload, "total_count"), 0) > 0 ? "ready" : "empty");
            }
        } catch (e) {
            if (current()) setState(finiteOf(field(field(e, "response"), "status"), 0) === 404 ? "notfound" : "error");
        } finally {
            runRef.current = false;
        }
    };
    // A deep link lands on the report itself (web behaviour), not an
    // idle form: auto-run once when the link supplied a scope. Manual
    // in-app entry (no params) keeps the form-first flow.
    useEffect(() => {
        if (autoRunRef.current) return;
        if (!paramType && !field(params, "brand") && !field(params, "model") && !field(params, "cityId")) return;
        autoRunRef.current = true;
        run();
    }, []); // eslint-disable-line react-hooks/exhaustive-deps
    // Country switch must not leave the previous country's report on
    // screen (stale-scope parity gap): clear + invalidate in-flight.
    useEffect(() => {
        if (seenDataVersionRef.current === dataVersion) return;
        seenDataVersionRef.current = dataVersion;
        runSeqRef.current += 1;
        if (aliveRef.current) { setData(null); setState("idle"); }
    }, [dataVersion]); // eslint-disable-line react-hooks/exhaustive-deps
    const indexable = state === "ready" && field(recordOf(field(data, "gate")), "indexable") === true;
    const statRows = indexable ? [
        [t("السعر الوسيط"), field(data, "price_median")], [t("المتوسط الحسابي"), field(data, "price_mean")],
        [t("الربع الأدنى"), field(data, "price_p25")], [t("الربع الأعلى"), field(data, "price_p75")],
        [t("أدنى سعر معلن"), field(data, "price_min")], [t("أعلى سعر معلن"), field(data, "price_max")],
    ].filter(([, v]) => (typeof v === "number" || typeof v === "string") && Number.isFinite(Number(v))) : [];
    return (
        <ScrollView style={s.wrap} contentContainerStyle={s.content} testID="market-report-screen">
            <Text style={s.title}>{t("تقرير أسعار السوق")}</Text>
            <Select testID="market-report-category" label={t("الفئة")}
                placeholder={t("اختر الفئة")} options={catOptions}
                selectedKey={category}
                valueLabel={(catOptions.find((o) => o.key === category) || {}).label || category}
                loading={listState === "loading"}
                loadError={listState === "error"}
                onChange={(o) => { setCategory(o.key); setBrand(""); setModel(""); }} />
            {!!catalogName && (
                <Select testID="market-report-brand" label={t("العلامة")}
                    placeholder={t("العلامة")} options={brandOptions}
                    selectedKey={brand}
                    valueLabel={(brandOptions.find((o) => o.key === brand) || {}).label || brand}
                    clearLabel={t("مسح")} onClear={() => { setBrand(""); setModel(""); }}
                    onChange={(o) => { setBrand(o.key); setModel(""); }} />
            )}
            {!!catalogName && (
                <Select testID="market-report-model" label={t("الموديل")}
                    placeholder={t("الموديل")} options={modelOptions}
                    selectedKey={model} disabled={!brand}
                    valueLabel={(modelOptions.find((o) => o.key === model) || {}).label || model}
                    clearLabel={t("مسح")} onClear={() => setModel("")}
                    onChange={(o) => setModel(o.key)} />
            )}
            <CityPickerMobile country={reportCountry || "SA"} value={cityName}
                testID="market-report-city" style={{ marginBottom: 10 }}
                onChange={(name, node) => {
                    setCityName(name);
                    setCityId(node ? node.id : "");
                }} />
            <TouchableOpacity testID="market-report-run" style={[s.btn, state === "loading" && s.disabled]} onPress={run} disabled={state === "loading"}
                accessibilityRole="button" accessibilityLabel={t("عرض")}
                accessibilityState={{ disabled: state === "loading", busy: state === "loading" }}>
                <Text style={s.btnText}>{t("عرض")}</Text>
            </TouchableOpacity>
            {state === "loading" && <Text style={s.muted}>{t("جاري التحميل…")}</Text>}
            {(state === "empty" || state === "notfound") && <Text style={s.muted} testID="market-report-empty">{t("لا توجد بيانات كافية بعد لنشر هذا التقرير.")}</Text>}
            {state === "error" && <Text style={s.error} testID="market-report-error">{t("تعذر تحميل البيانات")}</Text>}
            {state === "ready" && data && (
                <View style={[s.section, shadowCard]} testID="market-report-ready">
                    {!!textOf(field(data, "heading"), 300) && <Text style={s.cardTitle}>{textOf(field(data, "heading"), 300)}</Text>}
                    <Text style={s.body}>{textOf(field(data, "summary_ar"), 2000) || t("لا توجد بيانات كافية بعد لنشر هذا التقرير.")}</Text>
                    {statRows.map(([label, value]) => (
                        <Text key={label} style={s.body}>{label}: {numberTextOf(value)}</Text>
                    ))}
                </View>
            )}
        </ScrollView>
    );
}

// ---------- CAR REPORT (web CarReportPage, GET /cars/:id/report) ----------
export function CarReportScreen(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const { t } = useSafeT();
    const params = plainCopyOf(field(field(props, "route"), "params"));
    const carId = idOf(field(params, "carId"));
    const token = textOf(field(params, "token"), 500);
    const [report, setReport] = useState(null);
    const [error, setError] = useState("");
    useEffect(() => {
        let cancelled = false;
        if (!carId) { setError(t("تقرير السيارة غير متاح")); return () => { cancelled = true; }; }
        api.get(`/cars/${encodeURIComponent(carId)}/report`, { params: { token } })
            .then((response) => { if (!cancelled) setReport(plainCopyOf(field(response, "data"))); })
            .catch(() => { if (!cancelled) setError(t("تقرير السيارة غير متاح")); });
        return () => { cancelled = true; };
    }, [carId, token, t]);
    const records = rowsOf(field(report, "records"));
    const kindLabels = { service: t("صيانة"), repair: t("إصلاح"), accident: t("حادث"), mileage: t("عداد"), document: t("مستند"), other: t("أخرى") };
    if (error) return <View style={s.center} testID="car-report-screen"><Text style={s.error} testID="car-report-error">{error}</Text></View>;
    if (!report) return <View style={s.center} testID="car-report-screen" accessibilityRole="progressbar" accessibilityLabel={t("جاري التحميل…")}><ActivityIndicator color={primaryColor} size="large" /></View>;
    return (
        <ScrollView style={s.wrap} contentContainerStyle={s.content} testID="car-report-screen">
            <Text style={s.title}>{textOf(field(report, "brand"), 100)} {textOf(field(report, "model"), 100)} {textOf(field(report, "trim"), 100)} {textOf(field(report, "year"), 20)}</Text>
            <Text style={s.muted}>{t("تقرير تاريخ سجله المالك — ليست فحصًا من المنصة")}</Text>
            {records.map((r, i) => (
                <View key={i} style={[s.section, shadowCard]}>
                    <Text style={s.cardTitle}>{field(kindLabels, textOf(field(r, "kind"), 50)) || t("أخرى")}</Text>
                    <Text style={s.body}>{textOf(field(r, "title"), 500)}</Text>
                    {!!textOf(field(r, "date"), 100) && <Text style={s.muted}>{textOf(field(r, "date"), 100)}</Text>}
                </View>
            ))}
        </ScrollView>
    );
}

const makeStyles_s = (palette) => StyleSheet.create({
    wrap: { flex: 1, backgroundColor: bgColor },
    center: { flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: bgColor },
    content: { padding: 16, gap: 12, paddingBottom: 40 },
    section: { backgroundColor: surfaceColor, borderRadius: 20, padding: 16, gap: 8 },
    title: { fontSize: 20, fontWeight: "900", color: textColor },
    cardTitle: { fontSize: 16, fontWeight: "800", color: textColor },
    body: { fontSize: 14, color: textColor },
    muted: { fontSize: 12, color: textMutedColor },
    error: { fontSize: 14, color: palette.danger, padding: 12 },
    link: { fontSize: 12, color: primaryColor },
    input: { borderWidth: 1, borderColor: borderColor, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, color: textColor, backgroundColor: surfaceColor },
    btn: { backgroundColor: primaryColor, borderRadius: 12, paddingVertical: 12, alignItems: "center" },
    btnText: { color: palette.onMedia, fontWeight: "800" },
    disabled: { opacity: 0.5 },
    unhideBtn: { minHeight: 44, justifyContent: "center", marginTop: 4, padding: 8, borderRadius: 9, backgroundColor: surfaceColor, alignItems: "center" },
    unhideText: { color: primaryColor, fontWeight: "700", fontSize: 12 },
});
