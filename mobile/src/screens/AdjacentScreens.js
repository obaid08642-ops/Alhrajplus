// Adjacent hub (final sweep A): mobile mirror of web
// pages/AdjacentPage.js — bundle offers, reservations, rental
// requests with photo verification, sold-price confirmations +
// gated history, vacation mode, barter browse/matches. No
// payments: agreements recorded here, money stays offline.
import { useCallback, useEffect, useRef, useState } from "react";
import { showFeedback } from "../feedbackStore";
import {
    View, Text, ScrollView, TouchableOpacity, StyleSheet,
    ActivityIndicator, RefreshControl, TextInput,
} from "react-native";
import { Camera, Palmtree, Square, SquareCheck } from "lucide-react-native";
import api, { formatApiError } from "../api";
import { colors, radius } from "../theme";
import { useAuth } from "../AuthContext";
import { useCountry } from "../CountryContext";
import { useI18n } from "../I18nContext";
import { toLatinDigits } from "../latinDigits";
import ListingCard from "../components/ListingCard";
import { Novel2Hub } from "../components/Novel2Bits";
import { Novel3Hub } from "../components/Novel3Bits";
import {
    BUNDLE_STATUS_LABELS, DEAL_STATUS_LABELS, MATCH_REASON_LABELS,
    RENTAL_STATUS_LABELS, RESERVATION_STATUS_LABELS, labelOf,
} from "../adjacent";
import { useThemeMode } from "../ThemeContext";

const TABS = [
    ["bundles", "عروض الحزم"], // i18n-data: t() key
    ["reservations", "الحجوزات"], // i18n-data: t() key
    ["rentals", "طلبات الإيجار"], // i18n-data: t() key
    ["deals", "تأكيدات الأسعار"], // i18n-data: t() key
    ["vacation", "وضع الإجازة"], // i18n-data: t() key
    ["barter", "المقايضة"], // i18n-data: t() key
    ["dealtools", "أدوات الصفقة الآمنة"], // i18n-data: t() key
    ["novel3", "أدوات الجدية والثقة"], // i18n-data: t() key
];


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
function textOf(v, max = 500) {
  if (typeof v === "string") return v.slice(0, max);
  if (typeof v === "number" && Number.isFinite(v)) return String(v).slice(0, max);
  return "";
}
function idOf(v) {
  const raw = textOf(v, 200).trim();
  return /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(raw) ? raw : "";
}
function finiteOf(v, fallback = 0) {
  try {
    const num = typeof v === "number" || typeof v === "string" ? Number(toLatinDigits(v)) : NaN;
    return Number.isFinite(num) ? num : fallback;
  } catch (_) { return fallback; }
}
function countOf(v) {
  return Math.min(1000000000, Math.max(0, Math.floor(finiteOf(v, 0))));
}
function moneyTextOf(v, lang) {
  const num = Math.min(1e12, Math.max(0, finiteOf(v, 0)));
  try { return num.toLocaleString(lang === "ar" ? "ar" : "en-US"); }
  catch (_) { return String(num); }
}
function rowsOf(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  const seen = new Set();
  for (const row of v.slice(0, 500)) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const copy = plainCopyOf(row);
    const rid = idOf(field(copy, "id"));
    if (rid) {
      if (seen.has(rid)) continue;
      seen.add(rid);
    }
    out.push(copy);
  }
  return out;
}
function dateTextOf(v) {
  if (typeof v !== "string" && typeof v !== "number") return "";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return ""; // invalid date: no display
  try { return d.toLocaleString(); } catch (_) { return ""; }
}
function errorTextOf(e, fallback) {
  let detail = field(field(field(e, "response"), "data"), "detail");
  if (detail === undefined) detail = e;
  try {
    const msg = typeof formatApiError === "function" ? formatApiError(detail) : "";
    const clean = textOf(msg, 300).trim();
    if (clean) return clean;
  } catch (_) { /* fall through */ }
  return textOf(fallback, 300);
}
function tOf(tRaw) {
  return (v) => {
    try {
      const r = typeof tRaw === "function" ? tRaw(v) : v;
      return typeof r === "string" ? r : textOf(v, 500);
    } catch (_) { return textOf(v, 500); }
  };
}
function callOf(fn, ...args) {
  try { return typeof fn === "function" ? fn(...args) : undefined; }
  catch (_) { return undefined; }
}

const safeColors = plainCopyOf(colors);
const safeRadius = plainCopyOf(radius);
function labelTextOf(labels, status) {
  try { return textOf(labelOf(labels, textOf(status, 64)), 200); }
  catch (_) { return ""; }
}

export function AdjacentScreen(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const safeProps = plainCopyOf(props);
    const navigation = field(safeProps, "navigation");
    const route = field(safeProps, "route");
    const routeParams = plainCopyOf(field(route, "params"));
    const t = tOf(field(useI18n(), "t"));
    const user = recordOrNull(field(useAuth(), "user"));
    const country = recordOrNull(field(useCountry(), "current"));
    const countryCode = textOf(field(country, "code"), 8);
    const userId = idOf(field(user, "id"));
    const aliveRef = useRef(true);
    const busyRef = useRef(new Set());
    const navBusyRef = useRef(false);
    const refreshBusyRef = useRef(false);
    useEffect(() => {
        aliveRef.current = true;
        return () => { aliveRef.current = false; };
    }, []);
    const navTo = (name, params) => { // double-tap nav guard
        if (navBusyRef.current) return;
        if (!["Login", "ListingDetail"].includes(name)) return;
        if (name === "ListingDetail" && !idOf(field(params, "id"))) return; // missing-id: no navigation
        navBusyRef.current = true;
        setTimeout(() => { navBusyRef.current = false; }, 600);
        callOf(field(navigation, "navigate"), name, params);
    };
    const [tab, setTab] = useState(
        TABS.some(([k]) => k === field(routeParams, "tab"))
            ? field(routeParams, "tab") : "bundles");
    // Deep link shaary://adjacent?tab=<key> must switch the tab even
    // when this screen is already mounted (useState initial value only
    // runs once). Horizontal chip strip is off-screen for later tabs.
    useEffect(() => {
        if (TABS.some(([k]) => k === field(routeParams, "tab"))) setTab(field(routeParams, "tab"));
    }, [routeParams]);
    const [items, setItems] = useState(null);
    const [busyId, setBusyId] = useState("");
    const [refreshing, setRefreshing] = useState(false);
    const [vacation, setVacation] = useState(null);
    const [vacDays, setVacDays] = useState("7");
    const [vacMessage, setVacMessage] = useState("");
    const [vacPauseNotifs, setVacPauseNotifs] = useState(true);
    const [barterItems, setBarterItems] = useState(null);
    const [matchItems, setMatchItems] = useState(null);
    const [categories, setCategories] = useState([]);
    const [haveCat, setHaveCat] = useState("");
    const [wantCat, setWantCat] = useState("");
    const [historyCat, setHistoryCat] = useState("");
    const [history, setHistory] = useState(null);
    const [photoUrls, setPhotoUrls] = useState({});
    const [counterPct, setCounterPct] = useState({});
    const seqRef = useRef(0);

    const endpoint = {
        bundles: "/bundle-offers/mine",
        reservations: "/reservations/mine",
        rentals: "/rental-requests/mine",
        deals: "/deal-confirmations/mine",
    }[tab];

    const load = useCallback(() => {
        // Guests: barter browse + deal-price history categories are
        // public; bundles/reservations/rentals/deals/vacation are
        // account-only and must not fire authed loads (401).
        if (!user && tab !== "barter" && tab !== "deals") {
            setItems([]); return Promise.resolve();
        }
        const seq = ++seqRef.current;
        const jobs = [];
        if (endpoint && user) {
            setItems(null);
            jobs.push(api.get(endpoint).then((res) => {
                if (aliveRef.current && seqRef.current === seq) {
                    setItems(rowsOf(field(field(res, "data"), "items")));
                }
            }).catch(() => {
                if (aliveRef.current && seqRef.current === seq) setItems([]);
            }));
        }
        if (tab === "vacation" && user) {
            jobs.push(api.get("/users/me/vacation")
                .then((res) => {
                    if (!aliveRef.current || seqRef.current !== seq) return;
                    const data = recordOrNull(field(res, "data"));
                    setVacation(data);
                    setVacMessage(textOf(field(data, "message"), 200));
                    setVacPauseNotifs(
                        field(data, "pause_notifications") !== false);
                }).catch(() => {
                    if (aliveRef.current && seqRef.current === seq) setVacation(null);
                }));
        }
        if (tab === "barter" || tab === "deals") {
            jobs.push(api.get("/meta/categories", { params: { view: "summary" } })
                .then((res) => {
                    if (!aliveRef.current || seqRef.current !== seq) return;
                    const data = field(res, "data");
                    const rows = rowsOf(Array.isArray(data) ? data
                        : field(data, "items"));
                    setCategories(rows.filter((c) => textOf(field(c, "key"), 64)
                        && textOf(field(c, "key"), 64) !== "all"));
                }).catch(() => {
                    if (aliveRef.current && seqRef.current === seq) setCategories([]);
                }));
        }
        if (tab === "barter") {
            jobs.push(api.get("/barter/listings",
                { params: { limit: 20 } }).then((res) => {
                if (aliveRef.current && seqRef.current === seq) {
                    setBarterItems(rowsOf(field(field(res, "data"), "items")));
                }
            }).catch(() => {
                if (aliveRef.current && seqRef.current === seq) setBarterItems([]);
            }));
        }
        return Promise.all(jobs);
    }, [user, tab, endpoint, countryCode]);

    useEffect(() => { load(); }, [load]);

    const act = async (id, run) => { // double-tap act guard
        const safeId = idOf(id);
        if (!safeId || typeof run !== "function") return; // missing-id: no action
        if (busyRef.current.has(safeId)) return;
        busyRef.current.add(safeId);
        setBusyId(safeId);
        try {
            await run();
            if (!aliveRef.current) return;
            showFeedback(t("تم التحديث"));
            await load();
        } catch (e) {
            if (aliveRef.current) showFeedback(errorTextOf(e, t("تعذر التحديث")));
        } finally {
            busyRef.current.delete(safeId);
            if (aliveRef.current) setBusyId("");
        }
    };

    const saveVacation = async () => { // double-tap vacation guard
        if (busyRef.current.has("vacation")) return;
        const days = Math.floor(finiteOf(vacDays, 0));
        if (!days || days < 1 || days > 365) {
            showFeedback(t("أدخل عدد أيام صحيحًا"));
            return;
        }
        busyRef.current.add("vacation");
        setBusyId("vacation");
        try {
            const res = await api.put("/users/me/vacation", {
                ends_at: new Date(
                    Date.now() + days * 86400000).toISOString(),
                message: textOf(vacMessage, 200),
                pause_notifications: vacPauseNotifs === true,
            });
            if (!aliveRef.current) return;
            setVacation(recordOrNull(field(res, "data")));
            showFeedback(t("فُعّل وضع الإجازة"));
        } catch (e) {
            if (aliveRef.current) showFeedback(errorTextOf(e, t("تعذر تفعيل وضع الإجازة")));
        } finally {
            busyRef.current.delete("vacation");
            if (aliveRef.current) setBusyId("");
        }
    };

    const endVacation = async () => { // double-tap vacation guard
        if (busyRef.current.has("vacation")) return;
        busyRef.current.add("vacation");
        setBusyId("vacation");
        try {
            const res = await api.delete("/users/me/vacation");
            if (!aliveRef.current) return;
            setVacation(recordOrNull(field(res, "data")));
            showFeedback(t("انتهى وضع الإجازة وعادت إعلاناتك"));
        } catch (e) {
            if (aliveRef.current) showFeedback(errorTextOf(e, t("تعذر إنهاء وضع الإجازة")));
        } finally {
            busyRef.current.delete("vacation");
            if (aliveRef.current) setBusyId("");
        }
    };

    const loadMatches = async () => { // double-tap matches guard
        if (busyRef.current.has("matches")) return;
        if (!textOf(haveCat, 64) || !textOf(wantCat, 64)) {
            showFeedback(t("اختر فئتي عندي وأريد بدلًا"));
            return;
        }
        busyRef.current.add("matches");
        setBusyId("matches");
        const seq = ++seqRef.current;
        try {
            const res = await api.get("/barter/matches", {
                params: { have_category: textOf(haveCat, 64),
                          want_category: textOf(wantCat, 64) },
            });
            if (aliveRef.current && seqRef.current === seq) {
                setMatchItems(rowsOf(field(field(res, "data"), "items")));
            }
        } catch (e) {
            if (!aliveRef.current || seqRef.current !== seq) return;
            showFeedback(errorTextOf(e, t("تعذر جلب المطابقات")));
            setMatchItems([]);
        } finally {
            busyRef.current.delete("matches");
            if (aliveRef.current) setBusyId("");
        }
    };

    const loadHistory = async () => { // double-tap history guard
        if (busyRef.current.has("history")) return;
        if (!textOf(historyCat, 64)) {
            showFeedback(t("اختر الفئة"));
            return;
        }
        busyRef.current.add("history");
        setBusyId("history");
        const seq = ++seqRef.current;
        try {
            const res = await api.get("/sold-prices/history", {
                params: { category: textOf(historyCat, 64) },
            });
            if (aliveRef.current && seqRef.current === seq) {
                setHistory(recordOrNull(field(res, "data")));
            }
        } catch (e) {
            if (!aliveRef.current || seqRef.current !== seq) return;
            showFeedback(errorTextOf(e, t("تعذر جلب سجل الأسعار")));
            setHistory(null);
        } finally {
            busyRef.current.delete("history");
            if (aliveRef.current) setBusyId("");
        }
    };

    const photoStep = (item, step) => {
        const itemId = idOf(field(item, "id"));
        if (!itemId || !["handover", "return"].includes(step)) return;
        const urls = textOf(field(photoUrls, itemId), 10000)
            .split(/\s+/).map((u) => u.trim())
            .filter((u) => /^https:\/\/[^\s]{1,2048}$/.test(u)) // empty/non-https url: no send
            .slice(0, 10);
        if (!urls.length) {
            showFeedback(t("روابط صور الحالة (رابط في كل سطر)"));
            return;
        }
        act(itemId, () => api.post(
            `/rental-requests/${encodeURIComponent(itemId)}/${step}`,
            { photo_urls: urls }));
    };

    const btn = (label, onPress, primary, id) => {
        const safeId = idOf(id);
        const labelText = textOf(label, 200);
        const disabled = !safeId || busyId === safeId || typeof onPress !== "function";
        return (
        <TouchableOpacity key={labelText || safeId}
            style={primary ? s.primaryBtn : s.btn}
            accessibilityRole="button" accessibilityLabel={labelText}
            accessibilityState={{ disabled, busy: busyId === safeId }}
            disabled={disabled} onPress={onPress}>
            <Text style={primary ? s.primaryBtnText : s.btnText}>
                {labelText}</Text>
        </TouchableOpacity>
        );
    };

    const card = (item, title, status, body, actions) => (
        <View key={idOf(field(item, "id")) || textOf(title, 120) || "card"} style={s.card}>
            <View style={s.titleRow}>
                <Text style={[s.cardTitle, { flex: 1 }]}
                    numberOfLines={1}>{textOf(title, 300)}</Text>
                {textOf(status, 200) ? (
                    <Text style={s.statusPill}>{textOf(status, 200)}</Text>
                ) : null}
            </View>
            {body}
            {Array.isArray(actions) && actions.filter(Boolean).length ? (
                <View style={s.actionsRow}>{actions}</View>
            ) : null}
        </View>
    );

    const categoryChips = (value, setValue) => (
        <ScrollView horizontal showsHorizontalScrollIndicator={false}
            contentContainerStyle={s.chipsRow}>
            {rowsOf(categories).map((c, cIndex) => {
                const catKey = textOf(field(c, "key"), 64);
                const catLabel = textOf(field(c, "name_ar"), 120)
                    || textOf(field(c, "name_en"), 120) || catKey;
                return (
                <TouchableOpacity key={catKey || `cat-${cIndex}`}
                    onPress={() => { if (catKey) callOf(setValue, catKey); }}
                    disabled={!catKey}
                    accessibilityRole="button" accessibilityLabel={catLabel}
                    accessibilityState={{ selected: value === catKey, disabled: !catKey }}
                    style={[s.chip, value === catKey && s.chipActive]}>
                    <Text style={[s.chipText,
                        value === catKey && s.chipTextActive]}>
                        {catLabel}</Text>
                </TouchableOpacity>
                );
            })}
        </ScrollView>
    );

    return (
        <ScrollView testID="adjacent-screen" style={s.screen}
            contentContainerStyle={s.content}
            refreshControl={(
                <RefreshControl refreshing={refreshing}
                    onRefresh={async () => { // double-tap refresh guard
                        if (refreshBusyRef.current) return;
                        refreshBusyRef.current = true;
                        setRefreshing(true);
                        try { await load(); }
                        finally {
                            refreshBusyRef.current = false;
                            if (aliveRef.current) setRefreshing(false);
                        }
                    }} />
            )}>
            <Text style={s.h1}>
                {t("الحزم والحجز والإيجار والمقايضة")}</Text>
            <Text style={s.body}>
                {t("اتفاقات تُسجَّل هنا والدفع دائمًا خارج المنصة بين الطرفين — لا مدفوعات ولا حجز أموال.")}
            </Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}
                contentContainerStyle={s.chipsRow}>
                {TABS.map(([key, label]) => (
                    <TouchableOpacity key={key} testID={`adjacent-tab-${key}`}
                        accessibilityRole="button" accessibilityLabel={t(label)}
                        accessibilityState={{ selected: tab === key }}
                        onPress={() => setTab(key)}
                        style={[s.chip, tab === key && s.chipActive]}>
                        <Text style={[s.chipText,
                            tab === key && s.chipTextActive]}>
                            {t(label)}</Text>
                    </TouchableOpacity>
                ))}
            </ScrollView>

            {tab === "dealtools" && (
                <Novel2Hub user={user} countryCode={countryCode || undefined}
                    initialListingId={idOf(field(routeParams, "listing"))}
                    dealReceiptId={idOf(field(routeParams, "dealReceiptId"))}
                    dealReceiptCode={idOf(field(routeParams, "dealReceiptCode"))} />
            )}
            {tab === "novel3" && <Novel3Hub user={user} />}

            {!user && ["bundles", "reservations", "rentals", "vacation"].includes(tab) && (
                <View testID="adjacent-guest" style={s.card}>
                    <Text style={s.body}>{t("يجب تسجيل الدخول أولاً")}</Text>
                    <View style={s.actionsRow}>
                        <TouchableOpacity testID="adjacent-guest-login-btn"
                            accessibilityRole="button" accessibilityLabel={t("تسجيل الدخول")}
                            onPress={() => navTo("Login", { returnTo: "Adjacent" })}
                            style={s.primaryBtn}>
                            <Text style={s.primaryBtnText}>{t("تسجيل الدخول")}</Text>
                        </TouchableOpacity>
                    </View>
                </View>
            )}

            {endpoint && user && (items === null ? (
                <ActivityIndicator color={palette.primary} />
            ) : rowsOf(items).length === 0 ? (
                <Text style={s.body} accessibilityLiveRegion="polite">{t("لا عناصر هنا بعد")}</Text>
            ) : (
                <View>
                    {tab === "bundles" && rowsOf(items).map((item) => card(
                        item,
                        rowsOf(field(item, "items")).map((i) => textOf(field(i, "title"), 120)).filter(Boolean).join(" + "),
                        t(labelTextOf(BUNDLE_STATUS_LABELS, field(item, "status"))),
                        <View>
                            <Text style={s.body}>
                                {t("المجموع قبل الخصم")}: {moneyTextOf(field(item, "subtotal"))}
                                {" · "}{t("الخصم")}: {Math.min(100, Math.max(0, finiteOf(field(item, "counter_discount_percent") ?? field(item, "discount_percent"), 0)))}٪
                                {" · "}{t("الإجمالي المتفق عليه")}: {moneyTextOf(field(item, "total"))} {textOf(field(item, "currency_code"), 12)}
                            </Text>
                            {textOf(field(item, "message"), 500)
                                ? <Text style={s.body}>{textOf(field(item, "message"), 500)}</Text>
                                : null}
                            {field(item, "status") === "pending"
                                && field(item, "role") === "seller" && (
                                <View style={s.counterRow}>
                                    <TextInput placeholderTextColor={palette.textMuted}
                                        value={textOf(field(counterPct, idOf(field(item, "id"))), 6)}
                                        onChangeText={(v) => setCounterPct(
                                            (prev) => ({ ...plainCopyOf(prev),
                                                [idOf(field(item, "id"))]: textOf(v, 6) }))}
                                        maxLength={6}
                                        accessibilityLabel={t("نسبة الخصم المضادة ٪")}
                                        keyboardType="numeric"
                                        placeholder={t("نسبة الخصم المضادة ٪")}
                                        style={[s.input, { flex: 1 }]} />
                                    {btn(t("عرض مضاد"), () => act(idOf(field(item, "id")), () => api.post(`/bundle-offers/${encodeURIComponent(idOf(field(item, "id")))}/respond`, { action: "counter",
                                          counter_discount_percent:
                                              Math.min(100, Math.max(0, finiteOf(field(counterPct, idOf(field(item, "id"))), 0))) })),
                                        false, idOf(field(item, "id")))}
                                </View>
                            )}
                        </View>,
                        [
                            ...(field(item, "status") === "pending"
                                && field(item, "role") === "seller" ? [
                                btn(t("قبول الحزمة"), () => act(idOf(field(item, "id")), () => api.post(`/bundle-offers/${encodeURIComponent(idOf(field(item, "id")))}/respond`, { action: "accept" })), true, idOf(field(item, "id"))),
                                btn(t("رفض"), () => act(idOf(field(item, "id")), () => api.post(`/bundle-offers/${encodeURIComponent(idOf(field(item, "id")))}/respond`, { action: "reject" })), false, idOf(field(item, "id"))),
                            ] : []),
                            ...(field(item, "status") === "countered"
                                && field(item, "role") === "buyer" ? [
                                btn(t("قبول العرض المضاد"), () => act(idOf(field(item, "id")), () => api.post(`/bundle-offers/${encodeURIComponent(idOf(field(item, "id")))}/respond`, { action: "accept" })), true, idOf(field(item, "id"))),
                                btn(t("رفض"), () => act(idOf(field(item, "id")), () => api.post(`/bundle-offers/${encodeURIComponent(idOf(field(item, "id")))}/respond`, { action: "reject" })), false, idOf(field(item, "id"))),
                            ] : []),
                            ...(["pending", "countered"].includes(field(item, "status"))
                                && field(item, "role") === "buyer" ? [
                                btn(t("إلغاء العرض"), () => act(idOf(field(item, "id")), () => api.post(`/bundle-offers/${encodeURIComponent(idOf(field(item, "id")))}/respond`, { action: "cancel" })), false, idOf(field(item, "id"))),
                            ] : []),
                        ],
                    ))}
                    {tab === "reservations" && rowsOf(items).map((item) => card(
                        item, textOf(field(item, "listing_title"), 300),
                        t(labelTextOf(RESERVATION_STATUS_LABELS, field(item, "status"))),
                        <View>
                            <Text style={s.body}>
                                {t("مدة الحجز")}: {countOf(field(item, "hold_hours"))} {t("ساعة")}
                                {dateTextOf(field(item, "expires_at"))
                                    ? ` · ${t("ينتهي")}: ${dateTextOf(field(item, "expires_at"))}`
                                    : ""}
                            </Text>
                            {textOf(field(item, "message"), 500)
                                ? <Text style={s.body}>{textOf(field(item, "message"), 500)}</Text>
                                : null}
                        </View>,
                        [
                            btn(t("عرض الإعلان"), () => navTo(
                                "ListingDetail",
                                { id: idOf(field(item, "listing_id")) }), false, idOf(field(item, "id"))),
                            ...(field(item, "status") === "requested"
                                && field(item, "role") === "seller" ? [
                                btn(t("قبول الحجز"), () => act(idOf(field(item, "id")), () => api.post(`/reservations/${encodeURIComponent(idOf(field(item, "id")))}/respond`, { action: "accept" })), true, idOf(field(item, "id"))),
                                btn(t("رفض"), () => act(idOf(field(item, "id")), () => api.post(`/reservations/${encodeURIComponent(idOf(field(item, "id")))}/respond`, { action: "reject" })), false, idOf(field(item, "id"))),
                            ] : []),
                            ...(field(item, "status") === "reserved"
                                && field(item, "role") === "seller" ? [
                                btn(t("اكتملت الصفقة"), () => act(idOf(field(item, "id")), () => api.post(`/reservations/${encodeURIComponent(idOf(field(item, "id")))}/respond`, { action: "complete" })), true, idOf(field(item, "id"))),
                                btn(t("تحرير الحجز"), () => act(idOf(field(item, "id")), () => api.post(`/reservations/${encodeURIComponent(idOf(field(item, "id")))}/respond`, { action: "release" })), false, idOf(field(item, "id"))),
                            ] : []),
                            ...(["requested", "reserved"].includes(field(item, "status"))
                                && field(item, "role") === "buyer" ? [
                                btn(t("إلغاء الحجز"), () => act(idOf(field(item, "id")), () => api.post(`/reservations/${encodeURIComponent(idOf(field(item, "id")))}/respond`, { action: "cancel" })), false, idOf(field(item, "id"))),
                            ] : []),
                        ],
                    ))}
                    {tab === "rentals" && rowsOf(items).map((item) => card(
                        item, textOf(field(item, "listing_title"), 300),
                        t(labelTextOf(RENTAL_STATUS_LABELS, field(item, "status"))),
                        <View>
                            <Text style={s.body}>
                                {dateTextOf(field(item, "start_date"))} ← {dateTextOf(field(item, "end_date"))}
                                {" · "}{countOf(field(item, "days"))} {t("يوم")}
                                {" · "}{t("الإجمالي التقديري")}: {moneyTextOf(field(item, "total_estimate"))} {textOf(field(item, "currency_code"), 12)}
                            </Text>
                            <Text style={s.body}>
                                {t("التسليم بالصور")}: {field(field(item, "handover"), "mine_confirmed") === true ? t("أكّدت") : t("لم تؤكد بعد")}
                                {" / "}{field(field(item, "handover"), "other_confirmed") === true ? t("أكّد الطرف الآخر") : t("بانتظار الطرف الآخر")}
                                {" · "}{t("الإرجاع بالصور")}: {field(field(item, "return"), "mine_confirmed") === true ? t("أكّدت") : t("لم تؤكد بعد")}
                                {" / "}{field(field(item, "return"), "other_confirmed") === true ? t("أكّد الطرف الآخر") : t("بانتظار الطرف الآخر")}
                            </Text>
                            {["accepted", "handover_pending", "active",
                              "return_pending"].includes(field(item, "status")) && (
                                <View>
                                    <View style={s.titleRow}>
                                        <Camera size={16}
                                            color={safeColors.primary} />
                                        <Text style={s.label}>
                                            {t("روابط صور الحالة (رابط في كل سطر)")}
                                        </Text>
                                    </View>
                                    <TextInput placeholderTextColor={palette.textMuted} multiline maxLength={10000}
                                        value={textOf(field(photoUrls, idOf(field(item, "id"))), 10000)}
                                        onChangeText={(v) => setPhotoUrls(
                                            (prev) => ({ ...plainCopyOf(prev),
                                                [idOf(field(item, "id"))]: textOf(v, 10000) }))}
                                        accessibilityLabel={t("روابط صور الحالة (رابط في كل سطر)")}
                                        placeholder="https://…"
                                        style={s.input} />
                                    <View style={s.actionsRow}>
                                        {["accepted", "handover_pending"]
                                            .includes(field(item, "status"))
                                            && field(field(item, "handover"), "mine_confirmed") !== true
                                            && btn(t("تأكيد التسليم بالصور"),
                                                () => photoStep(item, "handover"),
                                                true, idOf(field(item, "id")))}
                                        {["active", "return_pending"]
                                            .includes(field(item, "status"))
                                            && field(field(item, "return"), "mine_confirmed") !== true
                                            && btn(t("تأكيد الإرجاع بالصور"),
                                                () => photoStep(item, "return"),
                                                true, idOf(field(item, "id")))}
                                    </View>
                                </View>
                            )}
                        </View>,
                        [
                            btn(t("عرض الإعلان"), () => navTo(
                                "ListingDetail",
                                { id: idOf(field(item, "listing_id")) }), false, idOf(field(item, "id"))),
                            ...(field(item, "status") === "requested"
                                && field(item, "role") === "owner" ? [
                                btn(t("قبول الإيجار"), () => act(idOf(field(item, "id")), () => api.post(`/rental-requests/${encodeURIComponent(idOf(field(item, "id")))}/respond`, { action: "accept" })), true, idOf(field(item, "id"))),
                                btn(t("رفض"), () => act(idOf(field(item, "id")), () => api.post(`/rental-requests/${encodeURIComponent(idOf(field(item, "id")))}/respond`, { action: "reject" })), false, idOf(field(item, "id"))),
                            ] : []),
                            ...(["requested", "accepted"].includes(field(item, "status"))
                                && (field(item, "role") === "renter"
                                    || field(item, "status") === "accepted") ? [
                                btn(t("إلغاء"), () => act(idOf(field(item, "id")), () => api.post(`/rental-requests/${encodeURIComponent(idOf(field(item, "id")))}/respond`, { action: "cancel" })), false, idOf(field(item, "id"))),
                            ] : []),
                        ],
                    ))}
                    {tab === "deals" && rowsOf(items).map((item) => card(
                        item, textOf(field(item, "listing_title"), 300),
                        t(labelTextOf(DEAL_STATUS_LABELS, field(item, "status"))),
                        <Text style={s.body}>
                            {t("السعر النهائي")}: {moneyTextOf(field(item, "final_price"))} {textOf(field(item, "currency_code"), 12)}
                            {field(item, "public_display") === true
                                ? ` · ${t("معروض علنًا بموافقة الطرفين")}` : ""}
                        </Text>,
                        [
                            btn(t("عرض الإعلان"), () => navTo(
                                "ListingDetail",
                                { id: idOf(field(item, "listing_id")) }), false, idOf(field(item, "id"))),
                            ...(field(item, "status") === "pending"
                                && !!userId && idOf(field(item, "initiator_id")) !== userId ? [
                                btn(t("تأكيد نفس السعر"), () => act(idOf(field(item, "id")), () => api.post(`/deal-confirmations/${encodeURIComponent(idOf(field(item, "id")))}/respond`, { action: "confirm",
                                      final_price: Math.min(1e12, Math.max(0, finiteOf(field(item, "final_price"), 0))),
                                      consent_public: true })),
                                    true, idOf(field(item, "id"))),
                                btn(t("رفض"), () => act(idOf(field(item, "id")), () => api.post(`/deal-confirmations/${encodeURIComponent(idOf(field(item, "id")))}/respond`, { action: "reject" })), false, idOf(field(item, "id"))),
                            ] : []),
                            ...(field(item, "status") === "pending"
                                && !!userId && idOf(field(item, "initiator_id")) === userId ? [
                                btn(t("إلغاء التأكيد"), () => act(idOf(field(item, "id")), () => api.post(`/deal-confirmations/${encodeURIComponent(idOf(field(item, "id")))}/respond`, { action: "cancel" })), false, idOf(field(item, "id"))),
                            ] : []),
                        ],
                    ))}
                </View>
            ))}

            {tab === "deals" && (
                <View style={s.card}>
                    <Text style={s.cardTitle}>
                        {t("سجل أسعار البيع المؤكدة")}</Text>
                    <Text style={s.body}>
                        {t("يظهر الوسيط فقط عند توفر صفقات مؤكدة من الطرفين بما يكفي في دولتك — دون أسماء أو أسعار فردية.")}
                    </Text>
                    <Text style={s.label}>{t("الفئة")}</Text>
                    {categoryChips(historyCat, setHistoryCat)}
                    <View style={s.actionsRow}>
                        {btn(t("عرض"), loadHistory, true, "history")}
                    </View>
                    {history && (field(history, "available") === true ? (
                        <Text style={s.body}>
                            {t("الوسيط")}: {moneyTextOf(field(plainCopyOf(field(history, "aggregate")), "median"))}
                            {" · "}{t("النطاق الأوسط")}: {moneyTextOf(field(plainCopyOf(field(history, "aggregate")), "p25"))}
                            –{moneyTextOf(field(plainCopyOf(field(history, "aggregate")), "p75"))}
                            {" · "}{countOf(field(plainCopyOf(field(history, "aggregate")), "samples"))} {t("صفقة مؤكدة")}
                        </Text>
                    ) : (
                        <Text style={s.body}>
                            {t("لا توجد صفقات مؤكدة كافية بعد لعرض سجل موثوق لهذه الفئة في دولتك.")}
                        </Text>
                    ))}
                </View>
            )}

            {tab === "vacation" && user && (
                <View style={s.card}>
                    <View style={s.titleRow}>
                        <Palmtree size={20} color={palette.primary} />
                        <Text style={s.cardTitle}>{t("وضع الإجازة")}</Text>
                    </View>
                    <Text style={s.body}>
                        {t("يوقف إعلاناتك النشطة في دولتك الحالية (عدا المزادات المباشرة) ويصمت الإشعارات غير الأساسية حتى موعد عودتك، ثم تعود تلقائيًا.")}
                    </Text>
                    {field(vacation, "active") === true ? (
                        <View>
                            <Text style={s.body}>
                                {t("مفعّل حتى")}: {dateTextOf(field(vacation, "ends_at"))}
                                {" · "}{t("إعلانات موقوفة")}: {countOf(field(vacation, "paused_listings"))}
                            </Text>
                            {textOf(field(vacation, "message"), 500)
                                ? <Text style={s.body}>{textOf(field(vacation, "message"), 500)}</Text>
                                : null}
                            <View style={s.actionsRow}>
                                {btn(t("إنهاء الإجازة الآن واستئناف الإعلانات"),
                                    endVacation, true, "vacation")}
                            </View>
                        </View>
                    ) : (
                        <View>
                            <Text style={s.label}>
                                {t("مدة الإجازة (أيام)")}</Text>
                            <TextInput value={textOf(vacDays, 3)}
                                onChangeText={(v) => setVacDays(textOf(v, 3))}
                                maxLength={3}
                                accessibilityLabel={t("مدة الإجازة (أيام)")}
                                keyboardType="numeric" style={s.input} />
                            <Text style={s.label}>
                                {t("رسالة للزوار (اختياري)")}</Text>
                            <TextInput placeholderTextColor={palette.textMuted} value={textOf(vacMessage, 200)}
                                onChangeText={(v) => setVacMessage(textOf(v, 200))}
                                accessibilityLabel={t("رسالة للزوار (اختياري)")}
                                maxLength={200} style={s.input}
                                placeholder={t("في إجازة — أرد عند العودة")} />
                            <TouchableOpacity style={s.checkRow}
                                accessibilityRole="checkbox"
                                accessibilityLabel={t("إيقاف الإشعارات غير الأساسية أثناء الإجازة")}
                                accessibilityState={{ checked: vacPauseNotifs === true }}
                                onPress={() => setVacPauseNotifs(
                                    (v) => v !== true)}>
                                <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{vacPauseNotifs ? <SquareCheck size={22} color={palette.primaryText} /> : <Square size={22} color={palette.textMuted} />}</View>
                                <Text style={[s.body, { flex: 1 }]}>
                                    {t("إيقاف الإشعارات غير الأساسية أثناء الإجازة")}
                                </Text>
                            </TouchableOpacity>
                            <View style={s.actionsRow}>
                                {btn(t("تفعيل وضع الإجازة"),
                                    saveVacation, true, "vacation")}
                            </View>
                        </View>
                    )}
                </View>
            )}

            {tab === "barter" && (
                <View>
                    <View style={s.card}>
                        <Text style={s.cardTitle}>
                            {t("مطابقات المقايضة")}</Text>
                        <Text style={s.body}>
                            {t("من عنده ما تريد ويريد ما عندك — في دولتك فقط.")}
                        </Text>
                        <Text style={s.label}>{t("عندي — الفئة")}</Text>
                        {categoryChips(haveCat, setHaveCat)}
                        <Text style={s.label}>{t("أريد بدلًا — الفئة")}</Text>
                        {categoryChips(wantCat, setWantCat)}
                        <View style={s.actionsRow}>
                            {btn(t("ابحث عن مطابقات"), loadMatches,
                                true, "matches")}
                        </View>
                        {matchItems && (rowsOf(matchItems).length === 0 ? (
                            <Text style={s.body}>
                                {t("لا مطابقات بعد — انشر إعلان مقايضة ليجدك الآخرون.")}
                            </Text>
                        ) : rowsOf(matchItems).map((item, itemIndex) => (
                            <View key={idOf(field(item, "id")) || `match-${itemIndex}`}>
                                <ListingCard listing={item}
                                    navigation={navigation} />
                                <Text style={s.body}>
                                    {(Array.isArray(field(item, "match_reasons"))
                                        ? field(item, "match_reasons").slice(0, 10) : [])
                                        .map((r) => t(labelTextOf(
                                            MATCH_REASON_LABELS, r)))
                                        .filter(Boolean).join(" · ")}
                                </Text>
                            </View>
                        )))}
                    </View>
                    <Text style={[s.cardTitle, { marginTop: 16 }]}>
                        {t("أحدث إعلانات المقايضة")}</Text>
                    {barterItems === null ? (
                        <ActivityIndicator color={palette.primary} />
                    ) : rowsOf(barterItems).length === 0 ? (
                        <Text style={s.body}>
                            {t("لا إعلانات مقايضة بعد في دولتك")}</Text>
                    ) : rowsOf(barterItems).map((item, itemIndex) => (
                        <ListingCard key={idOf(field(item, "id")) || `barter-${itemIndex}`} listing={item}
                            navigation={navigation} />
                    ))}
                </View>
            )}
        </ScrollView>
    );
}

const makeStyles_s = (palette) => StyleSheet.create({
    screen: { flex: 1, backgroundColor: palette.bg },
    content: { padding: 16, paddingBottom: 48 },
    h1: { fontSize: 20, fontWeight: "900", color: palette.text },
    body: { fontSize: 14, color: palette.textMuted, marginTop: 4 },
    label: {
        fontSize: 14, fontWeight: "700", color: palette.text,
        marginTop: 10, marginBottom: 4,
    },
    chipsRow: { gap: 8, paddingVertical: 10 },
    chip: {
        borderWidth: 1, borderColor: palette.border,
        borderRadius: safeRadius.full, paddingHorizontal: 14,
        paddingVertical: 9, minHeight: 48, justifyContent: "center",
        backgroundColor: palette.surface,
    },
    chipActive: { backgroundColor: palette.primary, borderColor: palette.primary },
    chipText: { fontSize: 14, fontWeight: "700", color: palette.text },
    chipTextActive: { color: palette.primaryFg },
    card: {
        backgroundColor: palette.surface, borderWidth: 1,
        borderColor: palette.border, borderRadius: safeRadius.lg,
        padding: 14, marginTop: 12,
    },
    titleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
    cardTitle: { fontSize: 16, fontWeight: "700", color: palette.text },
    statusPill: {
        fontSize: 12, fontWeight: "700", color: palette.primaryText,
        backgroundColor: palette.surfaceElevated, borderRadius: safeRadius.full,
        paddingHorizontal: 8, paddingVertical: 3, overflow: "hidden",
    },
    actionsRow: {
        flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10,
    },
    btn: {
        borderWidth: 1, borderColor: palette.border,
        borderRadius: safeRadius.md, paddingHorizontal: 14,
        paddingVertical: 10, minHeight: 48, justifyContent: "center",
    },
    btnText: { fontSize: 14, fontWeight: "700", color: palette.text },
    primaryBtn: {
        backgroundColor: palette.primary, borderRadius: safeRadius.md,
        paddingHorizontal: 14, paddingVertical: 10, minHeight: 48,
        justifyContent: "center",
    },
    primaryBtnText: {
        fontSize: 14, fontWeight: "700", color: palette.primaryFg,
    },
    input: {
        backgroundColor: palette.surfaceElevated, borderWidth: 1,
        borderColor: palette.border, borderRadius: safeRadius.md,
        paddingHorizontal: 12, paddingVertical: 10, color: palette.text,
    },
    counterRow: {
        flexDirection: "row", gap: 8, marginTop: 10,
        alignItems: "center",
    },
    checkRow: { minHeight: 44, justifyContent: "center",
        flexDirection: "row", alignItems: "center", gap: 8,
        paddingVertical: 8,
    },
    checkMark: { fontSize: 18, color: palette.primaryText },
});
