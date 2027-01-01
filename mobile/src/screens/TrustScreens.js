// Safe-meeting viewings + guides (competitor-gap batch 4, slice B).
// Mobile mirror of web pages/ViewingsPage.js and the /guides hub
// (editorial buying guides + live gate-clearing car/area price
// guides for the active market). No payments anywhere; a no-show
// report joins the closed report loop (MyReports).
import { useCallback, useEffect, useRef, useState } from "react";
import { showFeedback } from "../feedbackStore";
import {
    View, Text, ScrollView, TouchableOpacity, StyleSheet,
    ActivityIndicator, RefreshControl, Linking, } from "react-native";
import { CalendarClock, MapPin } from "lucide-react-native";
import api, { formatApiError } from "../api";
import { colors, radius, shadow } from "../theme";
import { useAuth } from "../AuthContext";
import { useCountry } from "../CountryContext";
import { useI18n } from "../I18nContext";
import { SafetyTipsMobile, SafeMeetingChecklistMobile } from "../components/TrustBitsMobile";
import { VIEWING_STATUS_LABELS, labelOf } from "../trust";
import { useThemeMode } from "../ThemeContext";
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
  return textOf(v, 200).trim();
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
  const direct = rowsOf(data);
  return direct.length || Array.isArray(data) ? direct : rowsOf(field(data, "items"));
}
function finiteOf(v, fallback = 0) {
  try {
    const num = typeof v === "number" || typeof v === "string" ? Number(v) : NaN;
    return Number.isFinite(num) ? num : fallback;
  } catch (_) { return fallback; }
}
function numberTextOf(v) {
  return finiteOf(v, 0).toLocaleString("en-US");
}
function navigateOf(nav, route, params) {
  try {
    const navigate = field(nav, "navigate");
    if (typeof navigate === "function") navigate(route, params);
  } catch (_) {}
}
function useSafeT() {
  const tRaw = field(safeHookValue(useI18n), "t");
  return useCallback((v) => {
    try {
      const r = typeof tRaw === "function" ? tRaw(v) : v;
      return typeof r === "string" && r ? r.slice(0, 500) : v;
    } catch (_) { return v; }
  }, [tRaw]);
}
function safeUserOf(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? plainCopyOf(v) : null;
}

const safeColors = plainCopyOf(colors);
const safeRadius = plainCopyOf(radius);
const shadowCard = recordOf(field(shadow, "card"));
function errorTextOf(err, fallback) {
  try {
    const formatted = typeof formatApiError === "function" ? formatApiError(err) : "";
    return textOf(formatted, 500) || fallback;
  } catch (_) { return fallback; }
}
function statusLabelOf(status) {
  try { return textOf(labelOf(VIEWING_STATUS_LABELS, textOf(status, 50)), 200); } catch (_) { return ""; }
}
function dateOf(v) {
  const text = textOf(v, 100);
  if (!text) return null;
  const parsed = new Date(text);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}
function openUrlOf(v) {
  const url = textOf(v, 2000).trim();
  if (!/^https?:\/\//i.test(url)) return; // non-http url: no open
  try {
    const opened = Linking.openURL(url);
    if (opened && typeof opened.catch === "function") opened.catch(() => {});
  } catch (_) {}
}


const FILTERS = [
    ["", "الكل"], // i18n-data: t() key
    ["proposed", "بانتظار الرد"], // i18n-data: t() key
    ["accepted", "مقبول"], // i18n-data: t() key
    ["completed", "تمت المعاينة"], // i18n-data: t() key
];

export function ViewingsScreen(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const navigation = field(props, "navigation");
    const route = plainCopyOf(field(props, "route"));
    const t = useSafeT();
    const user = safeUserOf(field(safeHookValue(useAuth), "user"));
    const country = plainCopyOf(field(safeHookValue(useCountry), "current"));
    const countryCode = textOf(field(country, "code"), 10) || undefined;
    const userId = idOf(field(user, "id"));
    const [items, setItems] = useState(null);
    const [filter, setFilter] = useState("");
    const [busyId, setBusyId] = useState("");
    const [tips, setTips] = useState(null);
    const [refreshing, setRefreshing] = useState(false);
    const seqRef = useRef(0);
    const aliveRef = useRef(true);
    const busyRef = useRef(new Set());
    const refreshRef = useRef(false);
    const navRef = useRef(0);
    useEffect(() => () => { aliveRef.current = false; }, []);
    const go = (routeName, params) => {
        const now = Date.now();
        if (now - navRef.current < 600) return; // double-tap nav guard
        navRef.current = now;
        navigateOf(navigation, routeName, params);
    };
    const safeFilter = ["", "proposed", "accepted", "completed"].includes(filter) ? filter : "";

    const load = useCallback(() => {
        if (!user) { if (aliveRef.current) setItems([]); return Promise.resolve(); }
        const seq = ++seqRef.current;
        const current = () => aliveRef.current && seqRef.current === seq;
        return api.get("/viewings/mine", {
            params: { status: safeFilter || undefined, limit: 50 },
        }).then((response) => {
            if (!current()) return;
            setItems(itemsOf(field(response, "data")));
        }).catch(() => {
            if (current()) setItems([]);
        });
    }, [userId, safeFilter, countryCode]);

    useEffect(() => { load(); }, [load]);
    const focusId = idOf(field(plainCopyOf(field(route, "params")), "id"));
    useEffect(() => {
        if (!focusId || !user) return; // empty-id: no fetch
        let alive = true;
        api.get(`/viewings/${encodeURIComponent(focusId)}`).then((response) => {
            if (!alive || !aliveRef.current) return;
            const data = field(response, "data");
            const one = plainCopyOf(field(data, "viewing") || data);
            const oneId = idOf(field(one, "id"));
            if (!oneId) return;
            setItems((prev) => [one,
                ...rowsOf(prev).filter((v) => idOf(field(v, "id")) !== oneId)]);
        }).catch(() => {});
        return () => { alive = false; };
    }, [focusId, userId]);
    useEffect(() => {
        let alive = true;
        api.get("/viewings/safety-tips", {
            params: { country_code: countryCode },
        }).then((response) => {
            if (!alive || !aliveRef.current) return;
            const tipsValue = field(field(response, "data"), "tips");
            setTips(Array.isArray(tipsValue) ? tipsValue.slice(0, 100) : plainCopyOf(tipsValue));
        }).catch(() => { if (alive && aliveRef.current) setTips(null); });
        return () => { alive = false; };
    }, [countryCode]);

    // Literal api.post per action (web mirror): a dynamic
    // `/viewings/${id}/${path}` suffix hid all four routes from the
    // wiring guard / linking matrix.
    const act = async (viewingRaw, pathRaw, bodyRaw, successKeyRaw) => {
        const viewing = plainCopyOf(viewingRaw);
        const viewingId = idOf(field(viewing, "id"));
        const path = textOf(pathRaw, 30);
        const body = plainCopyOf(bodyRaw);
        const successKey = textOf(successKeyRaw, 200);
        if (!viewingId) return; // empty-id: no fetch
        if (!["respond", "cancel", "complete", "report-no-show"].includes(path)) return;
        const busyKey = `${viewingId}:${path}`;
        if (busyRef.current.has(busyKey)) return; // double-tap action guard
        busyRef.current.add(busyKey);
        if (aliveRef.current) setBusyId(viewingId);
        try {
            const encodedId = encodeURIComponent(viewingId);
            const post = {
                respond: () => api.post(`/viewings/${encodedId}/respond`, body),
                cancel: () => api.post(`/viewings/${encodedId}/cancel`, body),
                complete: () => api.post(`/viewings/${encodedId}/complete`, body),
                "report-no-show": () => api.post(`/viewings/${encodedId}/report-no-show`, body),
            }[path];
            const response = await post();
            const data = field(response, "data");
            showFeedback(t(successKey));
            if (path === "report-no-show" && idOf(field(field(data, "report"), "id"))) {
                navigateOf(navigation, "MyReports");
                return;
            }
            await load();
        } catch (e) {
            showFeedback(errorTextOf(e, t("تعذر تنفيذ الإجراء")));
            await load();
        } finally {
            busyRef.current.delete(busyKey);
            if (aliveRef.current) setBusyId("");
        }
    };

    if (!user) return (<View testID="viewings-guest" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 }}>
        <Text style={{ fontSize: 16, fontWeight: "700", textAlign: "center" }}>{t("يجب تسجيل الدخول أولاً")}</Text>
        <TouchableOpacity testID="viewings-guest-login-btn" accessibilityRole="button" accessibilityLabel={t("تسجيل الدخول")} onPress={() => go("Login", { returnTo: "Viewings" })} style={{ paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12, backgroundColor: palette.primary }}>
            <Text style={{ color: palette.onMedia, fontWeight: "800" }}>{t("تسجيل الدخول")}</Text>
        </TouchableOpacity>
    </View>);

    return (
        <ScrollView style={s.screen} testID="viewings-screen"
            contentContainerStyle={{ padding: 16, gap: 12 }}
            refreshControl={(
                <RefreshControl refreshing={refreshing}
                    onRefresh={async () => {
                        if (refreshRef.current) return; // double-tap refresh guard
                        refreshRef.current = true;
                        if (aliveRef.current) setRefreshing(true);
                        try { await load(); } finally {
                            refreshRef.current = false;
                            if (aliveRef.current) setRefreshing(false);
                        }
                    }} />
            )}>
            <Text style={s.hint}>
                {t("معاينة آمنة في مكان عام قبل أي اتفاق. لا تحوّل مبلغًا مقدمًا أبدًا.")}
            </Text>
            <View style={s.chipRow}>
                {FILTERS.map(([value, label]) => (
                    <TouchableOpacity key={value || "all"}
                        accessibilityRole="button" accessibilityLabel={t(label)}
                        accessibilityState={{ selected: safeFilter === value }}
                        testID={`viewings-filter-${value || "all"}`}
                        onPress={() => setFilter(value)}
                        style={[s.chip, safeFilter === value && s.chipActive]}>
                        <Text style={[s.chipText,
                            safeFilter === value && s.chipTextActive]}>
                            {t(label)}
                        </Text>
                    </TouchableOpacity>
                ))}
            </View>
            {items === null && (
                <ActivityIndicator color={palette.primary} />
            )}
            {Array.isArray(items) && items.length === 0 && (
                <View testID="viewings-empty" style={[s.card, shadowCard]}>
                    <Text style={s.cardTitle}>
                        {t("لا مواعيد معاينة بعد")}
                    </Text>
                    <Text style={s.hint}>
                        {t("من صفحة أي إعلان اختر «اقترح موعد معاينة» لمقابلة البائع في مكان عام.")}
                    </Text>
                </View>
            )}
            {rowsOf(items).map((v, viewingIndex) => {
                const viewingId = idOf(field(v, "id"));
                const listingId = idOf(field(v, "listing_id"));
                const status = textOf(field(v, "status"), 50);
                const at = dateOf(field(v, "proposed_at"));
                const past = !!at && at.getTime() <= Date.now();
                const statusKey = statusLabelOf(status);
                const busy = !!viewingId && busyId === viewingId;
                return (
                    <View key={viewingId || `viewing-${viewingIndex}`} testID={`viewing-${viewingId || viewingIndex}`}
                        style={[s.card, shadowCard]}>
                        <TouchableOpacity
                            accessibilityRole="button"
                            accessibilityLabel={textOf(field(v, "listing_title"), 200) || t("إعلان")}
                            accessibilityState={{ disabled: !listingId }}
                            onPress={() => {
                                if (!listingId) return; // missing-id: no navigation
                                go("ListingDetail", { id: listingId });
                            }}>
                            <Text style={s.cardTitle}>
                                {textOf(field(v, "listing_title"), 200) || t("إعلان")}
                            </Text>
                        </TouchableOpacity>
                        <Text style={s.hint} accessibilityLiveRegion="polite">
                            {statusKey ? t(statusKey) : status}
                            {" · "}
                            {textOf(field(v, "role"), 30) === "seller"
                                ? t("أنت البائع") : t("أنت المشتري")}
                        </Text>
                        <View style={s.metaRow}>
                            <CalendarClock size={16} color={palette.primary} />
                            <Text style={s.body}>
                                {at ? at.toLocaleString() : ""}
                            </Text>
                        </View>
                        <View style={s.metaRow}>
                            <MapPin size={16} color={palette.primary} />
                            <Text style={s.body}>{textOf(field(v, "place_name"), 200)}</Text>
                        </View>
                        {!!textOf(field(v, "note"), 1000) && <Text style={s.hint}>{textOf(field(v, "note"), 1000)}</Text>}
                        <View style={s.chipRow}>
                            {status === "proposed" && field(v, "is_proposer") !== true && !past && (
                                <>
                                    <TouchableOpacity accessibilityRole="button" accessibilityState={{ disabled: busy, busy }} disabled={busy}
                                        testID={`viewing-accept-${viewingId || viewingIndex}`}
                                        style={[s.btn, s.btnPrimary]}
                                        onPress={() => act(v, "respond",
                                            { action: "accept" },
                                            "تم قبول موعد المعاينة")}> // i18n-data: t() key
                                        <Text style={s.btnPrimaryText}>
                                            {t("قبول")}
                                        </Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity accessibilityRole="button" accessibilityState={{ disabled: busy, busy }} disabled={busy}
                                        testID={`viewing-decline-${viewingId || viewingIndex}`}
                                        style={[s.btn, s.btnDanger]}
                                        onPress={() => act(v, "respond",
                                            { action: "decline" },
                                            "تم رفض موعد المعاينة")}> // i18n-data: t() key
                                        <Text style={s.btnDangerText}>
                                            {t("رفض")}
                                        </Text>
                                    </TouchableOpacity>
                                </>
                            )}
                            {["proposed", "accepted"].includes(status) && !past && (
                                <TouchableOpacity accessibilityRole="button" accessibilityState={{ disabled: busy, busy }} disabled={busy}
                                    testID={`viewing-cancel-${viewingId || viewingIndex}`}
                                    style={s.btn}
                                    onPress={() => act(v, "cancel", {},
                                        "تم إلغاء الموعد")}> // i18n-data: t() key
                                    <Text style={s.btnText}>
                                        {t("إلغاء الموعد")}
                                    </Text>
                                </TouchableOpacity>
                            )}
                            {status === "accepted" && past && (
                                <>
                                    <TouchableOpacity accessibilityRole="button" accessibilityState={{ disabled: busy, busy }} disabled={busy}
                                        testID={`viewing-complete-${viewingId || viewingIndex}`}
                                        style={[s.btn, s.btnPrimary]}
                                        onPress={() => act(v, "complete", {},
                                            "سُجّلت المعاينة كمكتملة")}> // i18n-data: t() key
                                        <Text style={s.btnPrimaryText}>
                                            {t("تمت المعاينة")}
                                        </Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity accessibilityRole="button" accessibilityState={{ disabled: busy, busy }} disabled={busy}
                                        testID={`viewing-noshow-${viewingId || viewingIndex}`}
                                        style={[s.btn, s.btnDanger]}
                                        onPress={() => act(v,
                                            "report-no-show", {},
                                            "تم إرسال بلاغ عدم الحضور")}> // i18n-data: t() key
                                        <Text style={s.btnDangerText}>
                                            {t("لم يحضر الطرف الآخر")}
                                        </Text>
                                    </TouchableOpacity>
                                </>
                            )}
                        </View>
                    </View>
                );
            })}
            <SafeMeetingChecklistMobile scope="viewings" />
            <View style={[s.card, shadowCard]}>
                <Text style={s.cardTitle}>{t("نصائح معاينة آمنة")}</Text>
                <SafetyTipsMobile tips={tips} />
                <TouchableOpacity
                    accessibilityRole="link" accessibilityLabel={t("مركز السلامة")}
                    onPress={() => go("StaticPage", { slug: "safety" })}>
                    <Text style={[s.hint, {
                        color: palette.primaryText, fontWeight: "800",
                        marginTop: 6,
                    }]}>
                        {t("مركز السلامة")}
                    </Text>
                </TouchableOpacity>
            </View>
        </ScrollView>
    );
}

export function GuidesScreen(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const route = plainCopyOf(field(props, "route"));
    const t = useSafeT();
    const country = plainCopyOf(field(safeHookValue(useCountry), "current"));
    const countryCode = textOf(field(country, "code"), 10) || undefined;
    const [guides, setGuides] = useState(null);
    const [priceGuides, setPriceGuides] = useState(null);
    const [openGuide, setOpenGuide] = useState(null);
    const aliveRef = useRef(true);
    const openSeqRef = useRef(0);
    const openBusyRef = useRef("");
    useEffect(() => () => { aliveRef.current = false; }, []);
    const routeSlug = idOf(field(plainCopyOf(field(route, "params")), "slug"));

    useEffect(() => {
        if (routeSlug) openEditorial({ slug: routeSlug });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [routeSlug]);
    useEffect(() => {
        let alive = true;
        api.get("/seo/guides")
            .then((response) => {
                if (!alive || !aliveRef.current) return;
                setGuides(rowsOf(field(field(response, "data"), "guides")));
            })
            .catch(() => { if (alive && aliveRef.current) setGuides([]); });
        return () => { alive = false; };
    }, []);
    useEffect(() => {
        let alive = true;
        api.get("/seo/price-guides", {
            params: { country_code: countryCode },
        }).then((response) => {
            if (!alive || !aliveRef.current) return;
            setPriceGuides(plainCopyOf(field(response, "data")));
        }).catch(() => { if (alive && aliveRef.current) setPriceGuides(null); });
        return () => { alive = false; };
    }, [countryCode]);

    const openEditorial = async (guideRaw) => {
        const slug = idOf(field(plainCopyOf(guideRaw), "slug"));
        if (!slug) return; // empty slug: no fetch
        if (idOf(field(plainCopyOf(openGuide), "slug")) === slug) {
            if (aliveRef.current) setOpenGuide(null);
            return;
        }
        if (openBusyRef.current === slug) return; // double-tap open guard
        openBusyRef.current = slug;
        const seq = ++openSeqRef.current;
        const current = () => aliveRef.current && openSeqRef.current === seq;
        try {
            const response = await api.get("/seo/guide",
                { params: { slug: encodeURIComponent(slug) } });
            if (current()) setOpenGuide(plainCopyOf(field(response, "data")));
        } catch (_) { if (current()) setOpenGuide(null); } finally {
            if (openBusyRef.current === slug) openBusyRef.current = "";
        }
    };
    const safePriceGuides = priceGuides ? plainCopyOf(priceGuides) : null;
    const safeOpenGuide = openGuide ? plainCopyOf(openGuide) : null;

    const priceSection = (keyRaw, headingRaw) => {
        const key = textOf(keyRaw, 50);
        const heading = textOf(headingRaw, 200);
        const sectionRows = rowsOf(field(safePriceGuides, key));
        return sectionRows.length > 0 && (
            <View key={key} style={{ gap: 8 }}>
                <Text style={s.sectionTitle}>{t(heading)}</Text>
                {sectionRows.map((guide, guideIndex) => {
                    const guidePath = textOf(field(guide, "path"), 500);
                    const guideTitle = textOf(field(guide, "title_ar"), 300);
                    return (
                    <TouchableOpacity key={guidePath || `price-guide-${guideIndex}`}
                        accessibilityRole="link" accessibilityLabel={guideTitle}
                        testID={`price-guide-${guidePath || guideIndex}`}
                        style={[s.card, shadowCard]}
                        onPress={() => openUrlOf(field(guide, "url"))}>
                        <Text style={s.cardTitle}>{guideTitle}</Text>
                        <Text style={s.hint}>
                            {t("بناءً على {n} إعلانًا مسعّرًا")
                                .replace("{n}",
                                    numberTextOf(Math.max(0, Math.floor(finiteOf(field(guide, "priced_listings"), 0)))))}
                        </Text>
                    </TouchableOpacity>
                    );
                })}
            </View>
        );
    };

    return (
        <ScrollView style={s.screen} testID="guides-screen"
            contentContainerStyle={{ padding: 16, gap: 12 }}>
            <Text style={s.sectionTitle}>{t("أدلة الشراء الآمن")}</Text>
            {guides === null && (
                <ActivityIndicator color={palette.primary} />
            )}
            {rowsOf(guides).map((guide, guideIndex) => {
                const guideSlug = idOf(field(guide, "slug"));
                const expanded = !!guideSlug && idOf(field(safeOpenGuide, "slug")) === guideSlug;
                return (
                <View key={guideSlug || `guide-${guideIndex}`} style={[s.card, shadowCard]}>
                    <TouchableOpacity testID={`guide-${guideSlug || guideIndex}`}
                        accessibilityRole="button"
                        accessibilityLabel={textOf(field(guide, "title_ar"), 300)}
                        accessibilityState={{ expanded, disabled: !guideSlug }}
                        onPress={() => openEditorial(guide)}>
                        <Text style={s.cardTitle}>{textOf(field(guide, "title_ar"), 300)}</Text>
                        <Text style={s.hint}>{textOf(field(guide, "description_ar"), 1000)}</Text>
                        <Text style={s.hint}>
                            {t("آخر تحديث")}: {textOf(field(guide, "updated"), 100)}
                        </Text>
                    </TouchableOpacity>
                    {expanded && (
                        <View style={{ marginTop: 8, gap: 6 }}>
                            {rowsOf(field(safeOpenGuide, "sections")).map((section, sectionIndex) => (
                                <View key={textOf(field(section, "heading"), 300) || `section-${sectionIndex}`}>
                                    <Text style={[s.body, { fontWeight: "900" }]}>
                                        {textOf(field(section, "heading"), 300)}
                                    </Text>
                                    {(Array.isArray(field(section, "paragraphs")) ? field(section, "paragraphs") : []).slice(0, 100).map((para, i) => (
                                        <Text key={i} style={s.body}>{textOf(para, 5000)}</Text>
                                    ))}
                                    {(Array.isArray(field(section, "bullets")) ? field(section, "bullets") : []).slice(0, 100).map((bullet, i) => (
                                        <Text key={i} style={s.body}>
                                            • {textOf(bullet, 2000)}
                                        </Text>
                                    ))}
                                </View>
                            ))}
                        </View>
                    )}
                </View>
                );
            })}

            {!!safePriceGuides && (
                <View testID="price-guides-hub" style={{ gap: 12 }}>
                    <Text style={s.sectionTitle}>
                        {t("أدلة أسعار حية من إعلانات المنصة")}
                    </Text>
                    <Text style={s.hint}>
                        {t("تقارير أسعار محسوبة من إعلانات مسعّرة حديثة في دولتك، تُنشر فقط عند توفر {min} إعلانًا مسعّرًا على الأقل من {sellers} بائعين مختلفين خلال آخر {days} يومًا.")
                            .replace("{min}",
                                numberTextOf(Math.max(0, Math.floor(finiteOf(field(plainCopyOf(field(safePriceGuides, "gate")), "min_priced"), 0)))))
                            .replace("{sellers}",
                                numberTextOf(Math.max(0, Math.floor(finiteOf(field(plainCopyOf(field(safePriceGuides, "gate")), "min_sellers"), 0)))))
                            .replace("{days}",
                                numberTextOf(Math.max(0, Math.floor(finiteOf(field(plainCopyOf(field(safePriceGuides, "gate")), "window_days"), 0)))))}
                        {textOf(field(safePriceGuides, "as_of"), 100)
                            ? ` ${t("حتى")} ${textOf(field(safePriceGuides, "as_of"), 100)}` : ""}
                    </Text>
                    {priceSection("car_price_guides",
                        "أدلة أسعار السيارات")} // i18n-data: t() key
                    {priceSection("area_guides",
                        "أدلة أسعار المناطق والمدن")} // i18n-data: t() key
                    {priceSection("model_price_guides",
                        "أدلة أسعار موديلات أخرى")} // i18n-data: t() key
                    {!rowsOf(field(safePriceGuides, "car_price_guides")).length
                        && !rowsOf(field(safePriceGuides, "area_guides")).length
                        && !rowsOf(field(safePriceGuides, "model_price_guides")).length && (
                        <Text testID="price-guides-empty" style={s.hint}>
                            {t("لا تقارير أسعار مستوفية حد النشر في دولتك بعد — تظهر هنا تلقائيًا عندما تتوفر إعلانات مسعّرة كافية.")}
                        </Text>
                    )}
                </View>
            )}
        </ScrollView>
    );
}

const makeStyles_s = (palette) => StyleSheet.create({
    screen: { flex: 1, backgroundColor: palette.bg },
    sectionTitle: { fontSize: 18, fontWeight: "900", color: palette.text },
    card: {
        backgroundColor: palette.surface, borderRadius: safeRadius.lg,
        padding: 14, gap: 6,
    },
    cardTitle: { fontSize: 16, fontWeight: "700", color: palette.text },
    hint: { fontSize: 12, color: palette.textMuted, lineHeight: 17 },
    body: { fontSize: 14, color: palette.text, lineHeight: 19 },
    metaRow: { flexDirection: "row", alignItems: "center", gap: 6 },
    chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
    chip: { minHeight: 44, justifyContent: "center",
        paddingHorizontal: 12, paddingVertical: 7,
        borderRadius: safeRadius.full, borderWidth: 1,
        borderColor: palette.border,
        backgroundColor: palette.surfaceElevated,
    },
    chipActive: {
        backgroundColor: palette.primary, borderColor: palette.primary,
    },
    chipText: { fontSize: 12, fontWeight: "700", color: palette.text },
    chipTextActive: { color: palette.primaryFg },
    btn: { minHeight: 44, justifyContent: "center",
        paddingHorizontal: 14, paddingVertical: 8,
        borderRadius: safeRadius.full, borderWidth: 1,
        borderColor: palette.border,
        backgroundColor: palette.surfaceElevated,
    },
    btnPrimary: {
        backgroundColor: palette.primary, borderColor: palette.primary,
    },
    btnDanger: {
        backgroundColor: palette.dangerBg,
        borderColor: palette.dangerBg,
    },
    btnText: { fontSize: 12, fontWeight: "700", color: palette.text },
    btnPrimaryText: {
        fontSize: 12, fontWeight: "700", color: palette.primaryFg,
    },
    btnDangerText: { fontSize: 12, fontWeight: "700", color: palette.danger },
});
