// Seller dashboard + my reports (competitor-gap batch 3, slice C).
//
// Mobile mirror of web pages/SellerDashboardPage.js + MyReportsPage.js.
// Country-isolated: every read carries the active country (the api
// interceptor also stamps it) and the server refuses a foreign one.
// The reports payload carries no reported-user or admin identity, and
// neither do these screens.
import { useCallback, useEffect, useRef, useState } from "react";
import { showFeedback } from "../feedbackStore";
import {
    View, Text, ScrollView, TouchableOpacity, StyleSheet,
    ActivityIndicator, RefreshControl,
} from "react-native";
import {
    Eye, Flag, Gauge, Heart, LayoutDashboard, MessageCircle,
    MessagesSquare, RefreshCw, Star, Tag, Users,
} from "lucide-react-native";
import api, { formatApiError } from "../api";
import { colors, shadow } from "../theme";
import { useAuth } from "../AuthContext";
import { useCountry } from "../CountryContext";
import { useThemeMode } from "../ThemeContext";
import { useI18n } from "../I18nContext";
import {
    AppealBlockMobile, ReconfirmPromptMobile, ReportTimelineMobile,
    useDateFmtMobile,
} from "../components/SellerOpsBitsMobile";
import SellerFeaturePanelsMobile from "../components/SellerFeaturePanelsMobile";
import SellerS20PanelsMobile from "../components/SellerS20PanelsMobile";
import {
    DASHBOARD_BUCKET_LABELS, REPORT_CATEGORY_LABELS,
    REPORT_SEVERITY_LABELS, labelKey,
} from "../sellerOps";
import {
    reportReasonLabelKey, reportStatusLabelKey, reportOutcomeLabelKey,
    isReportTerminalStatus, reportContextPreview,
} from "../reportReasons";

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
function recordOrNull(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? plainCopyOf(v) : null;
}
function safeHookValue(fn) {
  try { return fn(); } catch (_) { return null; }
}
function textOf(v, max = 500) {
  if (typeof v === "string") return v.slice(0, max);
  if (typeof v === "number" && Number.isFinite(v)) return String(v).slice(0, max);
  return "";
}
function idOf(v) { return textOf(v, 200).trim(); }
function finiteOf(v, fallback = 0) {
  try {
    const num = typeof v === "number" || typeof v === "string" ? Number(v) : NaN;
    return Number.isFinite(num) ? num : fallback;
  } catch (_) { return fallback; }
}
function countOf(v) {
  return Math.min(1000000000, Math.max(0, Math.floor(finiteOf(v, 0))));
}
function numberTextOf(v) { return countOf(v).toLocaleString("en-US"); }
function rowsOf(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const row of v.slice(0, 500)) {
    if (row && typeof row === "object" && !Array.isArray(row)) out.push(plainCopyOf(row));
  }
  return out;
}
function useTOf(tRaw) {
  return useCallback((v) => {
    try {
      const r = typeof tRaw === "function" ? tRaw(v) : v;
      return typeof r === "string" && r ? r.slice(0, 500) : v;
    } catch (_) { return v; }
  }, [tRaw]);
}
function safeUserOf(v) { return recordOrNull(v); }
function navigateOf(nav, route, params) {
  try {
    const navigate = field(nav, "navigate");
    if (typeof navigate === "function" && /^[A-Za-z][A-Za-z0-9_]*$/.test(textOf(route, 80))) {
      navigate(route, params);
    }
  } catch (_) {}
}
function callOf(fn, ...args) {
  if (typeof fn !== "function") return undefined;
  return fn(...args);
}
function errorTextOf(err, fallback) {
  try {
    const formatted = typeof formatApiError === "function" ? formatApiError(err) : "";
    return textOf(formatted, 500) || fallback;
  } catch (_) { return fallback; }
}
function alertOf(title, message, buttons) {
  try { showFeedback(textOf(title, 300), message == null ? undefined : textOf(message, 1000), buttons); } catch (_) {}
}

const safeColors = plainCopyOf(colors);
const shadowCard = recordOf(field(shadow, "card"));
function labelKeyOf(labels, value) {
  try {
    const key = typeof labelKey === "function" ? labelKey(labels, textOf(value, 80)) : "";
    return textOf(key, 300);
  } catch (_) { return ""; }
}
function useFmtOf() {
  const fmtRaw = safeHookValue(useDateFmtMobile);
  return useCallback((value, withTime) => {
    try {
      const r = typeof fmtRaw === "function" ? fmtRaw(textOf(value, 100), withTime === true) : "";
      return textOf(r, 200);
    } catch (_) { return ""; }
  }, [fmtRaw]);
}
function useScreenHooks() {
  const i18n = plainCopyOf(safeHookValue(useI18n));
  const t = useTOf(field(i18n, "t"));
  const themeMode = plainCopyOf(safeHookValue(useThemeMode));
  const safePalette = plainCopyOf(field(themeMode, "palette"));
  const auth = plainCopyOf(safeHookValue(useAuth));
  const user = safeUserOf(field(auth, "user"));
  const loading = field(auth, "loading") === true;
  const countryCtx = plainCopyOf(safeHookValue(useCountry));
  const country = textOf(field(countryCtx, "country"), 10).trim() || undefined;
  const dataVersion = finiteOf(field(countryCtx, "dataVersion"), 0);
  const fmt = useFmtOf();
  return { t, safePalette, user, userId: idOf(field(user, "id")), loading, country, dataVersion, fmt };
}


const num = (v) => numberTextOf(v);

function Stat(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const Icon = typeof field(props, "icon") === "function" ? field(props, "icon") : Gauge;
    const label = textOf(field(props, "label"), 200);
    const value = textOf(field(props, "value"), 100) || "—";
    const sub = textOf(field(props, "sub"), 500);
    const onPress = field(props, "onPress");
    const testID = textOf(field(props, "testID"), 100) || undefined;
    const pressRef = useRef(0);
    const press = () => {
        const now = Date.now();
        if (now - pressRef.current < 600) return; // double-tap stat guard
        pressRef.current = now;
        try { callOf(onPress); } catch (_) {}
    };
    const body = (
        <>
            <View style={s.statHead}>
                <Icon size={16} color={palette.textMuted} />
                <Text style={s.statLabel} numberOfLines={1}>{label}</Text>
            </View>
            <Text style={s.statValue}>{value}</Text>
            {!!sub && <Text style={s.statSub}>{sub}</Text>}
        </>
    );
    if (typeof onPress === "function") {
        return (
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={`${label}: ${value}`} testID={testID} onPress={press}
                style={[s.statCard, shadowCard]}>{body}</TouchableOpacity>
        );
    }
    return <View accessibilityLabel={`${label}: ${value}`} testID={testID} style={[s.statCard, shadowCard]}>{body}</View>;
}

function Section(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const title = textOf(field(props, "title"), 300);
    const testID = textOf(field(props, "testID"), 100) || undefined;
    return (
        <View testID={testID} style={[s.section, shadowCard]}>
            <Text style={s.sectionTitle}>{title}</Text>
            {field(props, "children")}
        </View>
    );
}

function ScreenHead(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const Icon = typeof field(props, "icon") === "function" ? field(props, "icon") : LayoutDashboard;
    const title = textOf(field(props, "title"), 200);
    const sub = textOf(field(props, "sub"), 300);
    const busy = field(props, "busy") === true;
    const onRefresh = field(props, "onRefresh");
    const tRaw = field(props, "t");
    const t = useTOf(tRaw);
    const pressRef = useRef(0);
    const press = () => {
        if (busy) return;
        const now = Date.now();
        if (now - pressRef.current < 600) return; // double-tap refresh guard
        pressRef.current = now;
        try { callOf(onRefresh); } catch (_) {}
    };
    return (
        <View style={s.head}>
            <View style={s.headIcon}><Icon size={22} color={palette.primaryHover} /></View>
            <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={s.headTitle} numberOfLines={1}>{title}</Text>
                {!!sub && <Text style={s.headSub}>{sub}</Text>}
            </View>
            <TouchableOpacity accessibilityRole="button" onPress={press} disabled={busy}
                accessibilityLabel={t("تحديث")} accessibilityState={{ disabled: busy, busy }} testID="seller-ops-refresh"
                style={[s.refreshBtn, busy && { opacity: 0.5 }]}>
                <RefreshCw size={18} color={palette.text} />
            </TouchableOpacity>
        </View>
    );
}

export function SellerDashboardScreen(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const navigation = field(props, "navigation");
    const { t, safePalette, user, userId, loading, country, dataVersion, fmt } = useScreenHooks();
    const [data, setData] = useState(null);
    const [due, setDue] = useState([]);
    const [dueTotal, setDueTotal] = useState(0);
    const [listLimit, setListLimit] = useState(5);
    const [dueBusy, setDueBusy] = useState(false);
    const [busy, setBusy] = useState(true);
    const [error, setError] = useState("");
    const aliveRef = useRef(true);
    const seqRef = useRef(0);
    const loadRef = useRef(false);
    const navRef = useRef(0);
    useEffect(() => () => { aliveRef.current = false; }, []);
    const go = (routeName, params) => {
        const now = Date.now();
        if (now - navRef.current < 600) return; // double-tap nav guard
        navRef.current = now;
        navigateOf(navigation, routeName, params);
    };
    const load = useCallback(async () => {
        if (!userId || loadRef.current) return; // double-tap load guard
        loadRef.current = true;
        const seq = ++seqRef.current;
        const current = () => aliveRef.current && seqRef.current === seq;
        setBusy(true); setError("");
        try {
            const get = (url, fallback, extra) => {
                try {
                    const p = api.get(url, { params: { country_code: country, ...(extra || {}) } });
                    const promise = p && typeof p.catch === "function" ? p : Promise.resolve(fallback);
                    return fallback ? promise.catch(() => fallback) : promise;
                } catch (_) { return fallback ? Promise.resolve(fallback) : Promise.reject(new Error("unavailable")); }
            };
            const [dash, dueRes] = await Promise.all([
                get("/seller/dashboard", null, { list_limit: listLimit }),
                get("/listings/reconfirm-due", { data: { items: [] } },
                    { limit: 50, offset: 0 }),
            ]);
            if (!current()) return; // stale/unmounted: no setState
            const dueData = plainCopyOf(field(dueRes, "data"));
            const dueRows = rowsOf(field(dueData, "items"));
            setData(recordOrNull(field(dash, "data")));
            setDue(dueRows);
            setDueTotal(Math.max(dueRows.length, countOf(field(dueData, "total"))));
        } catch (e) {
            if (current()) setError(errorTextOf(e, t("تعذر تحميل البيانات")));
        } finally {
            loadRef.current = false;
            if (current()) setBusy(false);
        }
    }, [userId, country, t, listLimit]);
    useEffect(() => { load(); }, [load, dataVersion]);
    const loadMoreDue = async () => {
        if (dueBusy || due.length >= dueTotal) return;
        setDueBusy(true);
        try {
            const res = await api.get("/listings/reconfirm-due", {
                params: { country_code: country, limit: 50,
                    offset: due.length } });
            const dueData = plainCopyOf(field(res, "data"));
            const next = rowsOf(field(dueData, "items"));
            setDue((prev) => {
                const safeRows = rowsOf(prev);
                return [...safeRows, ...next.filter((r) => !safeRows
                    .some((x) => idOf(field(x, "id"))
                        === idOf(field(r, "id"))))];
            });
            setDueTotal(Math.max(due.length + next.length,
                countOf(field(dueData, "total"))));
        } catch (_) { /* button stays for retry */ }
        finally { setDueBusy(false); }
    };

    if (!loading && !user) return (<View testID="seller-dashboard-guest" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14, backgroundColor: safePalette.bg }}>
      <Text style={{ fontSize: 16, fontWeight: "700", textAlign: "center", color: safePalette.text }}>{t("يجب تسجيل الدخول أولاً")}</Text>
      <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("تسجيل الدخول")} testID="seller-dashboard-guest-login-btn" onPress={() => go("Login", { returnTo: "SellerDashboard" })} style={{ minHeight: 48, justifyContent: "center", paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12, backgroundColor: palette.primary }}>
        <Text style={{ color: palette.onPrimary, fontWeight: "800" }}>{t("تسجيل الدخول")}</Text>
      </TouchableOpacity>
    </View>);
    const listings = plainCopyOf(field(data, "listings"));
    const quality = plainCopyOf(field(listings, "quality"));
    const offers = plainCopyOf(field(data, "offers"));
    const chats = plainCopyOf(field(data, "chats"));
    const reports = plainCopyOf(field(data, "reports_on_my_listings"));
    const lists = plainCopyOf(field(data, "action_lists"));
    const appeals = plainCopyOf(field(data, "appeals"));
    const awaiting = plainCopyOf(field(data, "awaiting_reply"));
    const rating = plainCopyOf(field(data, "rating"));
    const ratingAverageRaw = field(rating, "average");
    const ratingAverage = typeof ratingAverageRaw === "number"
        && Number.isFinite(ratingAverageRaw)
        && ratingAverageRaw >= 1 && ratingAverageRaw <= 5
        ? Math.round(ratingAverageRaw * 10) / 10 : null;
    const awaitingRows = rowsOf(field(lists, "awaiting_reply"))
        .filter((r) => ["question", "comment"].includes(field(r, "kind"))
            && idOf(field(r, "listing_id")));
    const expiringSoon = rowsOf(field(lists, "expiring_soon"));
    const rejected = rowsOf(field(lists, "rejected"));
    const qualityAverage = field(quality, "average") == null ? null
        : Math.min(100, Math.max(0, Math.round(finiteOf(field(quality, "average"), 0))));
    const buckets = ["active", "pending", "paused", "sold", "expired", "rejected", "other"]
        .filter((b) => countOf(field(listings, b)) > 0 || b === "active");

    return (
        <ScrollView testID="seller-dashboard"
            style={{ flex: 1, backgroundColor: safePalette.bg }}
            contentContainerStyle={s.content}
            refreshControl={<RefreshControl refreshing={busy && !!data} onRefresh={load} />}>
            <ScreenHead icon={LayoutDashboard} title={t("لوحة البائع")}
                sub={`${t("البيانات مرتبطة بالدولة المختارة")}: ${country || ""}`}
                busy={busy} onRefresh={load} t={t} />
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("أدوات البائع والبحث")} testID="seller-tools-tab" onPress={() => go("SellerTools")} style={{ alignSelf: "flex-start", paddingHorizontal: 16, paddingVertical: 10, borderRadius: 999, borderWidth: 1, borderColor: safePalette.border, backgroundColor: safePalette.surface }}>
                <Text style={{ color: safePalette.primaryText, fontWeight: "800" }}>{t("أدوات البائع والبحث")}</Text>
            </TouchableOpacity>
            {!!error && (
                <View accessibilityLiveRegion="polite" style={s.errorBox}>
                    <Text style={[s.errorText, { flex: 1 }]}>{error}</Text>
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إعادة المحاولة")} accessibilityState={{ disabled: busy, busy }} disabled={busy} onPress={load}>
                        <Text style={s.retryText}>{t("إعادة المحاولة")}</Text>
                    </TouchableOpacity>
                </View>
            )}
            {busy && !data ? (
                <View style={s.center}>
                    <ActivityIndicator color={palette.primaryHover} size="large" />
                    <Text style={s.muted}>{t("جاري التحميل...")}</Text>
                </View>
            ) : data && (
                <View style={{ gap: 16 }}>
                    <View style={s.grid}>
                        <Stat icon={LayoutDashboard} label={t("إعلاناتي")}
                            value={num(field(listings, "total"))}
                            sub={buckets.map((b) => `${t(labelKeyOf(DASHBOARD_BUCKET_LABELS, b))} ${num(field(listings, b))}`).join(" · ")}
                            onPress={() => go("MyListings")} />
                        <Stat icon={Eye} label={t("المشاهدات")}
                            value={num(field(listings, "views_active"))}
                            sub={`${t("إجمالي المشاهدات")}: ${num(field(listings, "views_total"))}`} />
                        <Stat icon={Heart} label={t("المفضلة")}
                            value={num(field(listings, "favorites_active"))}
                            sub={t("على إعلاناتك النشطة")} />
                        <Stat icon={Gauge} label={t("جودة الإعلان")}
                            value={qualityAverage != null ? `${qualityAverage}/100` : "—"}
                            sub={countOf(field(quality, "scored")) > 0
                                ? `${t("متوسط")} ${num(field(quality, "scored"))} ${t("إعلان")}${countOf(field(quality, "unscored")) > 0 ? ` · ${num(field(quality, "unscored"))} ${t("بلا درجة بعد")}` : ""}`
                                : t("لا درجات بعد — انشر إعلانًا لتظهر درجته")} />
                        <Stat icon={Tag} label={t("العروض")}
                            value={num(field(offers, "actionable"))}
                            sub={`${t("بانتظار ردك")} · ${t("قيد المراجعة")} ${num(field(offers, "pending"))}`}
                            onPress={() => go("Offers")} />
                        <Stat icon={MessageCircle} label={t("المحادثات")}
                            value={num(field(chats, "unread"))}
                            sub={`${t("رسائل غير مقروءة")} · ${num(field(chats, "conversations"))} ${t("محادثة")}`}
                            onPress={() => go("ChatTab")} />
                        <Stat icon={Flag} label={t("بلاغات على إعلاناتي")}
                            value={num(field(reports, "open"))}
                            sub={`${t("مفتوحة")} · ${t("تم اتخاذ إجراء")} ${num(field(reports, "action_taken"))} · ${t("لا مخالفة")} ${num(field(reports, "no_violation"))}`} />
                        <Stat icon={MessagesSquare} label={t("ردود منتظرة")}
                            value={num(field(awaiting, "total"))}
                            sub={`${t("أسئلة بلا رد")} ${num(field(awaiting, "questions"))} · ${t("تعليقات بلا رد")} ${num(field(awaiting, "comments"))}`}
                            onPress={() => { if (listLimit < 50) setListLimit(50); }} />
                        <Stat icon={Star} label={t("تقييمي")}
                            onPress={() => userId && go("SellerProfile", { sellerId: userId })}
                            value={ratingAverage != null ? `${ratingAverage}/5` : "—"}
                            sub={countOf(field(rating, "count")) > 0
                                ? `${num(field(rating, "count"))} ${t("تقييم")}`
                                : t("لا تقييمات بعد")} />
                        <Stat icon={Users} label={t("المتابعون")}
                            onPress={() => userId && go("SellerProfile", { sellerId: userId })}
                            value={num(field(data, "followers"))}
                            sub={t("البيانات مرتبطة بالدولة المختارة")} />
                    </View>

                    {awaitingRows.length > 0 && (
                        <Section title={`${t("ردود منتظرة")} (${num(field(awaiting, "total"))})`}
                            testID="dashboard-awaiting-reply">
                            {awaitingRows.map((item, itemIndex) => {
                                const listingId = idOf(field(item, "listing_id"));
                                const body = textOf(field(item, "body"), 500).trim()
                                    || textOf(field(item, "title"), 300).trim();
                                return (
                                <View key={`${field(item, "kind")}-${idOf(field(item, "id")) || itemIndex}`}
                                    style={s.expiringRow}>
                                    <Text style={s.linkText}>
                                        {field(item, "kind") === "question"
                                            ? t("أسئلة بلا رد") : t("تعليقات بلا رد")}
                                    </Text>
                                    <Text style={[s.itemTitle, { flex: 1 }]} numberOfLines={1}>
                                        {body}
                                    </Text>
                                    <TouchableOpacity accessibilityRole="button"
                                        accessibilityLabel={t("افتح الإعلان للرد")}
                                        onPress={() => go("ListingDetail", { id: listingId })}>
                                        <Text style={s.linkText}>{t("افتح الإعلان للرد")}</Text>
                                    </TouchableOpacity>
                                </View>
                                );
                            })}
                        </Section>
                    )}

                    {due.length > 0 && (
                        <Section title={`${t("تأكيد التوفر")} (${num(Math.max(dueTotal, due.length))})`}
                            testID="dashboard-reconfirm">
                            {due.map((item, itemIndex) => {
                                const itemId = idOf(field(item, "id"));
                                const itemTitle = textOf(field(item, "title"), 300).trim() || t("إعلان");
                                return (
                                <View key={itemId || `due-${itemIndex}`} style={{ gap: 8 }}>
                                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={itemTitle} accessibilityState={{ disabled: !itemId }} disabled={!itemId}
                                        onPress={() => { if (itemId) go("ListingDetail", { id: itemId }); }}>
                                        <Text style={s.itemTitle} numberOfLines={1}>
                                            {itemTitle}
                                        </Text>
                                    </TouchableOpacity>
                                    <ReconfirmPromptMobile item={item}
                                        onDone={(id) => {
                                            const doneId = idOf(id);
                                            if (!doneId) return;
                                            setDue((rows) => {
                                                const safeRows = rowsOf(rows);
                                                const next = safeRows.filter((r) => idOf(field(r, "id")) !== doneId);
                                                if (next.length !== safeRows.length) {
                                                    setDueTotal((n) => Math.max(0, countOf(n) - 1));
                                                }
                                                return next;
                                            });
                                        }} />
                                </View>
                                );
                            })}
                            {due.length < dueTotal && (
                                <TouchableOpacity accessibilityRole="button"
                                    accessibilityLabel={t("عرض المزيد")}
                                    accessibilityState={{ disabled: dueBusy, busy: dueBusy }}
                                    disabled={dueBusy}
                                    testID="dashboard-reconfirm-more"
                                    onPress={loadMoreDue}
                                    style={s.primaryBtn}>
                                    <Text style={s.primaryBtnText}>
                                        {dueBusy ? t("جاري التحميل...")
                                            : `${t("عرض المزيد")} (${due.length} / ${dueTotal})`}
                                    </Text>
                                </TouchableOpacity>
                            )}
                        </Section>
                    )}

                    {expiringSoon.length > 0 && (
                        <Section title={`${t("تنتهي قريبًا")} (${num(field(listings, "expiring_soon_count"))})`}
                            testID="dashboard-expiring">
                            {expiringSoon.map((item, itemIndex) => {
                                const itemId = idOf(field(item, "id"));
                                const itemTitle = textOf(field(item, "title"), 300).trim() || t("إعلان");
                                const daysLeft = field(item, "days_left") == null ? null
                                    : Math.min(36500, Math.max(0, Math.floor(finiteOf(field(item, "days_left"), 0))));
                                return (
                                <View key={itemId || `expiring-${itemIndex}`} style={s.expiringRow}>
                                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={itemTitle} accessibilityState={{ disabled: !itemId }} disabled={!itemId} style={{ flex: 1, minWidth: 0 }}
                                        onPress={() => { if (itemId) go("ListingDetail", { id: itemId }); }}>
                                        <Text style={s.itemTitle} numberOfLines={1}>
                                            {itemTitle}
                                        </Text>
                                    </TouchableOpacity>
                                    <Text style={s.expiringText}>
                                        {daysLeft != null
                                            ? `${t("ينتهي خلال")} ${num(daysLeft)} ${t("يوم")}`
                                            : fmt(field(item, "expires_at"))}
                                    </Text>
                                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("تجديد الإعلان")} onPress={() => go("MyListings")}>
                                        <Text style={s.linkText}>{t("تجديد الإعلان")}</Text>
                                    </TouchableOpacity>
                                </View>
                                );
                            })}
                        </Section>
                    )}

                    {rejected.length > 0 && (
                        <Section testID="dashboard-rejected"
                            title={`${t("إعلانات مرفوضة")}${countOf(field(appeals, "pending")) > 0 ? ` · ${t("استئنافات قيد المراجعة")}: ${num(field(appeals, "pending"))}` : ""}`}>
                            {rejected.map((item, itemIndex) => {
                                const itemId = idOf(field(item, "id"));
                                return (
                                <View key={itemId || `rejected-${itemIndex}`} style={{ gap: 8 }}>
                                    <Text style={s.itemTitle} numberOfLines={1}>
                                        {textOf(field(item, "title"), 300).trim() || t("إعلان")}
                                    </Text>
                                    <AppealBlockMobile
                                        listing={{ ...item, status: "rejected" }}
                                        onDone={load} />
                                </View>
                                );
                            })}
                        </Section>
                    )}

                    {listLimit < 50 && (countOf(field(awaiting, "total")) > listLimit
                        || countOf(field(listings, "expiring_soon_count")) > listLimit
                        || rejected.length >= listLimit) && (
                        <TouchableOpacity accessibilityRole="button"
                            accessibilityLabel={t("عرض المزيد")}
                            testID="dashboard-lists-more"
                            onPress={() => setListLimit(
                                (n) => Math.min(50, n + 15))}
                            style={s.primaryBtn}>
                            <Text style={s.primaryBtnText}>
                                {t("عرض المزيد")} ({listLimit})
                            </Text>
                        </TouchableOpacity>
                    )}
                    <SellerS20PanelsMobile />
                    <SellerFeaturePanelsMobile country={country}
                        userId={userId || undefined} navigation={navigation} />

                    {due.length === 0 && expiringSoon.length === 0
                        && rejected.length === 0 && awaitingRows.length === 0 && (
                        <View style={s.emptyBox}>
                            <Text style={s.emptyText}>
                                {t("لا إجراءات مطلوبة الآن — إعلاناتك بحالة جيدة.")}
                            </Text>
                            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("انشر إعلانًا جديدًا")} onPress={() => go("Post")}
                                style={s.primaryBtn}>
                                <Text style={s.primaryBtnText}>{t("انشر إعلانًا جديدًا")}</Text>
                            </TouchableOpacity>
                        </View>
                    )}
                </View>
            )}
        </ScrollView>
    );
}

const PAGE = 50;

export function MyReportsScreen(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const navigation = field(props, "navigation");
    const { t, safePalette, user, userId, loading, country, dataVersion, fmt } = useScreenHooks();
    const [rows, setRows] = useState([]);
    const [total, setTotal] = useState(0);
    const [busy, setBusy] = useState(true);
    const [error, setError] = useState("");
    const aliveRef = useRef(true);
    const seqRef = useRef(0);
    const moreRef = useRef(false);
    const navRef = useRef(0);
    useEffect(() => () => { aliveRef.current = false; }, []);
    const go = (routeName, params) => {
        const now = Date.now();
        if (now - navRef.current < 600) return; // double-tap nav guard
        navRef.current = now;
        navigateOf(navigation, routeName, params);
    };
    const load = useCallback(async (offset = 0) => {
        if (!userId) return;
        const safeOffset = Math.min(1000000, Math.max(0, Math.floor(finiteOf(offset, 0))));
        if (safeOffset > 0 && moreRef.current) return; // double-tap load-more guard
        if (safeOffset > 0) moreRef.current = true;
        const seq = ++seqRef.current;
        const current = () => aliveRef.current && seqRef.current === seq;
        setBusy(true); setError("");
        try {
            const response = await api.get("/reports/mine", {
                params: { country_code: country, limit: PAGE, offset: safeOffset },
            });
            if (!current()) return; // stale page/country/unmounted
            const data = plainCopyOf(field(response, "data"));
            const items = rowsOf(field(data, "items"));
            setRows((prev) => {
                const safePrev = rowsOf(prev);
                if (!safeOffset) return items;
                const seen = new Set(safePrev.map((p) => idOf(field(p, "id"))).filter(Boolean));
                return [...safePrev, ...items.filter((i) => {
                    const itemId = idOf(field(i, "id"));
                    return !itemId || !seen.has(itemId);
                })].slice(0, 5000);
            });
            setTotal(Math.max(items.length, countOf(field(data, "total"))));
        } catch (e) {
            if (current()) setError(errorTextOf(e, t("تعذر تحميل البيانات")));
        } finally {
            if (safeOffset > 0) moreRef.current = false;
            if (current()) setBusy(false);
        }
    }, [userId, country, t]);
    useEffect(() => { load(0); }, [load, dataVersion]);
    const safeRows = rowsOf(rows);
    const safeTotal = Math.max(safeRows.length, countOf(total));

    if (!loading && !user) return (<View testID="my-reports-guest" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14, backgroundColor: safePalette.bg }}>
      <Text style={{ fontSize: 16, fontWeight: "700", textAlign: "center", color: safePalette.text }}>{t("يجب تسجيل الدخول أولاً")}</Text>
      <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("تسجيل الدخول")} testID="my-reports-guest-login-btn" onPress={() => go("Login", { returnTo: "MyReports" })} style={{ minHeight: 48, justifyContent: "center", paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12, backgroundColor: palette.primary }}>
        <Text style={{ color: palette.onPrimary, fontWeight: "800" }}>{t("تسجيل الدخول")}</Text>
      </TouchableOpacity>
    </View>);
    return (
        <ScrollView testID="my-reports"
            style={{ flex: 1, backgroundColor: safePalette.bg }}
            contentContainerStyle={s.content}
            refreshControl={<RefreshControl refreshing={busy && safeRows.length > 0}
                onRefresh={() => load(0)} />}>
            <ScreenHead icon={Flag} title={t("بلاغاتي")}
                sub={`${t("تابع حالة كل بلاغ وموعد مراجعته المستهدف")} · ${country || ""}`}
                busy={busy} onRefresh={() => load(0)} t={t} />
            {!!error && (
                <View accessibilityLiveRegion="polite" style={s.errorBox}>
                    <Text style={[s.errorText, { flex: 1 }]}>{error}</Text>
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إعادة المحاولة")} accessibilityState={{ disabled: busy, busy }} disabled={busy} onPress={() => load(0)}>
                        <Text style={s.retryText}>{t("إعادة المحاولة")}</Text>
                    </TouchableOpacity>
                </View>
            )}
            {busy && safeRows.length === 0 ? (
                <View style={s.center}>
                    <ActivityIndicator color={palette.primaryHover} size="large" />
                    <Text style={s.muted}>{t("جاري التحميل...")}</Text>
                </View>
            ) : safeRows.length === 0 && !error ? (
                <View style={s.emptyBox}>
                    <Flag size={36} color={palette.textMuted} />
                    <Text style={s.emptyText}>{t("لا بلاغات بعد")}</Text>
                    <Text style={s.muted}>
                        {t("عند الإبلاغ عن إعلان أو مستخدم ستظهر حالة البلاغ هنا خطوة بخطوة.")}
                    </Text>
                </View>
            ) : (
                <View style={{ gap: 12 }}>
                    {safeRows.map((r, reportIndex) => {
                        const reportId = idOf(field(r, "id"));
                        const status = textOf(field(r, "status"), 80);
                        const statusKey = reportStatusLabelKey(status);
                        const categoryKey = labelKeyOf(REPORT_CATEGORY_LABELS, field(r, "category"));
                        const severityKey = labelKeyOf(REPORT_SEVERITY_LABELS, field(r, "severity"));
                        const outcomeKey = reportOutcomeLabelKey(r);
                        const terminal = isReportTerminalStatus(status);
                        const reasonKey = reportReasonLabelKey(field(r, "reason"));
                        const details = textOf(field(r, "details"), 2000).trim();
                        const contextPreview = reportContextPreview(
                            field(r, "context_snapshot"));
                        const listingId = idOf(field(r, "listing_id"))
                            || (field(r, "target_type") === "listing"
                                ? idOf(field(r, "target_id")) : "");
                        return (
                            <View key={reportId || `report-${reportIndex}`} testID={reportId ? `my-report-${reportId}` : undefined}
                                style={[s.reportCard, shadowCard]}>
                                <View style={s.rowWrap}>
                                    <View style={[s.chip, {
                                        backgroundColor: terminal
                                            ? palette.successBg : palette.warningBg,
                                    }]}>
                                        <Text style={[s.chipText, {
                                            color: terminal ? palette.success : palette.warning,
                                        }]}>{statusKey ? t(statusKey) : t("تم الاستلام")}</Text>
                                    </View>
                                    {!!categoryKey && (
                                        <View style={[s.chip, { backgroundColor: palette.primaryTintBg }]}>
                                            <Text style={[s.chipText, { color: palette.primaryText }]}>
                                                {t(categoryKey)}
                                            </Text>
                                        </View>
                                    )}
                                    {!!severityKey && (
                                        <View style={[s.chip, { backgroundColor: palette.surfaceElevated }]}>
                                            <Text style={[s.chipText, { color: palette.textMuted }]}>
                                                {t("الخطورة")}: {t(severityKey)}
                                            </Text>
                                        </View>
                                    )}
                                    <Text style={[s.muted, { marginStart: "auto" }]}>
                                        {fmt(field(r, "created_at"), true)}
                                    </Text>
                                </View>
                                {!!reasonKey && (
                                    <Text style={s.bodyText}>
                                        <Text style={s.strongText}>{t("السبب")}: </Text>{t(reasonKey)}{details ? ` — ${details}` : ""}
                                    </Text>
                                )}
                                {!!contextPreview && (
                                    <View testID={reportId ? `my-report-context-${reportId}` : undefined}
                                        style={{ borderWidth: 1, borderColor: palette.border, borderRadius: 12, backgroundColor: palette.surfaceElevated, padding: 10 }}>
                                        <Text style={s.strongText}>{t("لقطة سياق البلاغ")}</Text>
                                        <Text style={s.bodyText}>{contextPreview}</Text>
                                    </View>
                                )}
                                {!!outcomeKey && (
                                    <Text style={s.strongText}>
                                        {t("النتيجة")}: {t(outcomeKey)}
                                    </Text>
                                )}
                                <ReportTimelineMobile report={r} />
                                {!!listingId && (
                                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("فتح الإعلان")}
                                        onPress={() => go("ListingDetail", { id: listingId })}>
                                        <Text style={s.linkText}>{t("فتح الإعلان")}</Text>
                                    </TouchableOpacity>
                                )}
                            </View>
                        );
                    })}
                    {safeRows.length < safeTotal && (
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("عرض المزيد")} accessibilityState={{ disabled: busy, busy }} disabled={busy}
                            onPress={() => load(safeRows.length)}
                            style={[s.moreBtn, busy && { opacity: 0.5 }]}>
                            <Text style={s.moreBtnText}>
                                {busy ? t("جاري التحميل...") : t("عرض المزيد")}
                            </Text>
                        </TouchableOpacity>
                    )}
                </View>
            )}
        </ScrollView>
    );
}

const makeStyles_s = (palette) => StyleSheet.create({
    content: { padding: 16, paddingBottom: 130 },
    head: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 16 },
    headIcon: {
        width: 44, height: 44, borderRadius: 16,
        backgroundColor: palette.primaryTintBg,
        alignItems: "center", justifyContent: "center",
    },
    headTitle: { fontSize: 20, fontWeight: "900", color: palette.text },
    headSub: { fontSize: 12, color: palette.textMuted, marginTop: 2 },
    refreshBtn: { minHeight: 44, justifyContent: "center",
        padding: 10, borderRadius: 12, borderWidth: 1,
        borderColor: palette.border, backgroundColor: palette.surface,
    },
    errorBox: {
        flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 16,
        borderWidth: 1, borderColor: palette.dangerBg,
        backgroundColor: palette.dangerBg, borderRadius: 16, padding: 14,
    },
    errorText: { fontSize: 14, color: palette.danger },
    retryText: { fontSize: 14, fontWeight: "700", color: palette.danger, textDecorationLine: "underline" },
    center: { paddingVertical: 70, alignItems: "center", gap: 10 },
    muted: { fontSize: 12, color: palette.textMuted, lineHeight: 16 },
    grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
    statCard: {
        width: "48%", flexGrow: 1, borderWidth: 1, borderColor: palette.border,
        backgroundColor: palette.surface, borderRadius: 16, padding: 12,
    },
    statHead: { flexDirection: "row", alignItems: "center", gap: 6 },
    statLabel: { flex: 1, fontSize: 12, color: palette.textMuted },
    statValue: { fontSize: 20, fontWeight: "900", color: palette.text, marginTop: 4 },
    statSub: { fontSize: 12, color: palette.textMuted, marginTop: 2, lineHeight: 15 },
    section: {
        borderWidth: 1, borderColor: palette.border, backgroundColor: palette.surface,
        borderRadius: 20, padding: 16, gap: 12,
    },
    sectionTitle: { fontSize: 16, fontWeight: "700", color: palette.text },
    itemTitle: { fontSize: 14, fontWeight: "700", color: palette.text },
    expiringRow: { flexDirection: "row", alignItems: "center", gap: 10 },
    expiringText: { fontSize: 12, fontWeight: "700", color: palette.warning },
    linkText: { fontSize: 12, fontWeight: "700", color: palette.primaryText },
    emptyBox: {
        borderWidth: 1, borderStyle: "dashed", borderColor: palette.border,
        backgroundColor: palette.surface, borderRadius: 20, padding: 28,
        alignItems: "center", gap: 10,
    },
    emptyText: { fontSize: 14, fontWeight: "700", color: palette.text, textAlign: "center" },
    primaryBtn: { minHeight: 44, justifyContent: "center",
        backgroundColor: palette.primaryHover, borderRadius: 12,
        paddingHorizontal: 16, paddingVertical: 10,
    },
    primaryBtnText: { color: palette.onPrimary, fontSize: 14, fontWeight: "700" },
    reportCard: {
        borderWidth: 1, borderColor: palette.border, backgroundColor: palette.surface,
        borderRadius: 20, padding: 16, gap: 10,
    },
    rowWrap: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
    chip: { minHeight: 44, justifyContent: "center", borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 },
    chipText: { fontSize: 12, fontWeight: "700" },
    bodyText: { fontSize: 14, color: palette.text, lineHeight: 18 },
    strongText: { fontSize: 12, fontWeight: "700", color: palette.text },
    moreBtn: {
        borderWidth: 1, borderColor: palette.border, backgroundColor: palette.surface,
        borderRadius: 16, paddingVertical: 12, alignItems: "center",
    },
    moreBtnText: { fontSize: 14, fontWeight: "700", color: palette.text },
});
