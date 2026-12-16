// Seller dashboard + my reports (competitor-gap batch 3, slice C).
//
// Mobile mirror of web pages/SellerDashboardPage.js + MyReportsPage.js.
// Country-isolated: every read carries the active country (the api
// interceptor also stamps it) and the server refuses a foreign one.
// The reports payload carries no reported-user or admin identity, and
// neither do these screens.
import { useCallback, useEffect, useRef, useState } from "react";
import {
    View, Text, ScrollView, TouchableOpacity, StyleSheet,
    ActivityIndicator, RefreshControl,
} from "react-native";
import {
    Coins, Eye, Flag, Gauge, Heart, LayoutDashboard, MessageCircle,
    RefreshCw, Tag,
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
import {
    DASHBOARD_BUCKET_LABELS, REPORT_CATEGORY_LABELS,
    REPORT_OUTCOME_LABELS, REPORT_SEVERITY_LABELS, REPORT_STATUS_LABELS,
    labelKey,
} from "../sellerOps";

const num = (v) => Number(v || 0).toLocaleString();

function Stat({ icon: Icon, label, value, sub, onPress, testID }) {
    const body = (
        <>
            <View style={s.statHead}>
                <Icon size={14} color={colors.textMuted} />
                <Text style={s.statLabel} numberOfLines={1}>{label}</Text>
            </View>
            <Text style={s.statValue}>{value}</Text>
            {!!sub && <Text style={s.statSub}>{sub}</Text>}
        </>
    );
    if (onPress) {
        return (
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={label} testID={testID} onPress={onPress}
                style={[s.statCard, shadow.card]}>{body}</TouchableOpacity>
        );
    }
    return <View testID={testID} style={[s.statCard, shadow.card]}>{body}</View>;
}

function Section({ title, testID, children }) {
    return (
        <View testID={testID} style={[s.section, shadow.card]}>
            <Text style={s.sectionTitle}>{title}</Text>
            {children}
        </View>
    );
}

function ScreenHead({ icon: Icon, title, sub, busy, onRefresh, t }) {
    return (
        <View style={s.head}>
            <View style={s.headIcon}><Icon size={20} color={colors.primaryHover} /></View>
            <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={s.headTitle} numberOfLines={1}>{title}</Text>
                {!!sub && <Text style={s.headSub}>{sub}</Text>}
            </View>
            <TouchableOpacity onPress={onRefresh} disabled={busy}
                accessibilityLabel={t("تحديث")} testID="seller-ops-refresh"
                style={[s.refreshBtn, busy && { opacity: 0.5 }]}>
                <RefreshCw size={16} color={colors.text} />
            </TouchableOpacity>
        </View>
    );
}

export function SellerDashboardScreen({ navigation }) {
    const { t } = useI18n();
    const { palette } = useThemeMode();
    const { user, loading } = useAuth();
    const { country, dataVersion } = useCountry();
    const fmt = useDateFmtMobile();
    const [data, setData] = useState(null);
    const [due, setDue] = useState([]);
    const [dueTotal, setDueTotal] = useState(0);
    const [busy, setBusy] = useState(true);
    const [error, setError] = useState("");

    const load = useCallback(async () => {
        if (!user) return;
        setBusy(true); setError("");
        try {
            const [dash, dueRes] = await Promise.all([
                api.get("/seller/dashboard", { params: { country_code: country } }),
                api.get("/listings/reconfirm-due", { params: { country_code: country } })
                    .catch(() => ({ data: { items: [] } })),
            ]);
            setData(dash.data || null);
            setDue(Array.isArray(dueRes.data?.items) ? dueRes.data.items : []);
            setDueTotal(Number(dueRes.data?.total
                ?? (Array.isArray(dueRes.data?.items) ? dueRes.data.items.length : 0)));
        } catch (e) {
            setError(formatApiError(e) || t("تعذر تحميل البيانات"));
        } finally { setBusy(false); }
    }, [user, country, t]);
    useEffect(() => { load(); }, [load, dataVersion]);

    if (!loading && !user) return (<View testID="seller-dashboard-guest" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14, backgroundColor: palette.bg }}>
      <Text style={{ fontSize: 15, fontWeight: "700", textAlign: "center", color: palette.text }}>{t("يجب تسجيل الدخول أولاً")}</Text>
      <TouchableOpacity testID="seller-dashboard-guest-login-btn" onPress={() => navigation.navigate("Login")} style={{ paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12, backgroundColor: "#0B5FFF" }}>
        <Text style={{ color: "#fff", fontWeight: "800" }}>{t("تسجيل الدخول")}</Text>
      </TouchableOpacity>
    </View>);
    const listings = data?.listings || {};
    const quality = listings.quality || {};
    const offers = data?.offers || {};
    const chats = data?.chats || {};
    const coins = data?.coins || {};
    const reports = data?.reports_on_my_listings || {};
    const lists = data?.action_lists || {};
    const buckets = ["active", "pending", "paused", "sold", "expired", "rejected", "other"]
        .filter((b) => Number(listings[b] || 0) > 0 || b === "active");

    return (
        <ScrollView testID="seller-dashboard"
            style={{ flex: 1, backgroundColor: palette.bg }}
            contentContainerStyle={s.content}
            refreshControl={<RefreshControl refreshing={busy && !!data} onRefresh={load} />}>
            <ScreenHead icon={LayoutDashboard} title={t("لوحة البائع")}
                sub={`${t("البيانات مرتبطة بالدولة المختارة")}: ${country || ""}`}
                busy={busy} onRefresh={load} t={t} />
            {!!error && (
                <View style={s.errorBox}>
                    <Text style={[s.errorText, { flex: 1 }]}>{error}</Text>
                    <TouchableOpacity onPress={load}>
                        <Text style={s.retryText}>{t("إعادة المحاولة")}</Text>
                    </TouchableOpacity>
                </View>
            )}
            {busy && !data ? (
                <View style={s.center}>
                    <ActivityIndicator color={colors.primaryHover} size="large" />
                    <Text style={s.muted}>{t("جاري التحميل...")}</Text>
                </View>
            ) : data && (
                <View style={{ gap: 16 }}>
                    <View style={s.grid}>
                        <Stat icon={LayoutDashboard} label={t("إعلاناتي")}
                            value={num(listings.total)}
                            sub={buckets.map((b) => `${t(labelKey(DASHBOARD_BUCKET_LABELS, b))} ${num(listings[b])}`).join(" · ")}
                            onPress={() => navigation.navigate("MyListings")} />
                        <Stat icon={Eye} label={t("المشاهدات")}
                            value={num(listings.views_active)}
                            sub={`${t("إجمالي المشاهدات")}: ${num(listings.views_total)}`} />
                        <Stat icon={Heart} label={t("المفضلة")}
                            value={num(listings.favorites_active)}
                            sub={t("على إعلاناتك النشطة")} />
                        <Stat icon={Gauge} label={t("جودة الإعلان")}
                            value={quality.average != null ? `${quality.average}/100` : "—"}
                            sub={quality.scored
                                ? `${t("متوسط")} ${num(quality.scored)} ${t("إعلان")}${quality.unscored ? ` · ${num(quality.unscored)} ${t("بلا درجة بعد")}` : ""}`
                                : t("لا درجات بعد — انشر إعلانًا لتظهر درجته")} />
                        <Stat icon={Tag} label={t("العروض")}
                            value={num(offers.actionable)}
                            sub={`${t("بانتظار ردك")} · ${t("قيد المراجعة")} ${num(offers.pending)}`}
                            onPress={() => navigation.navigate("Offers")} />
                        <Stat icon={MessageCircle} label={t("المحادثات")}
                            value={num(chats.unread)}
                            sub={`${t("رسائل غير مقروءة")} · ${num(chats.conversations)} ${t("محادثة")}`}
                            onPress={() => navigation.navigate("ChatTab")} />
                        <Stat icon={Coins} label={t("النقاط")}
                            value={num(coins.balance)}
                            sub={`${t("المستوى")} ${num(coins.level)} · ${t("مُروَّج الآن")} ${num(coins.featured_active)}/${num(coins.featured_limit)}`}
                            onPress={() => navigation.navigate("Wallet")} />
                        <Stat icon={Flag} label={t("بلاغات على إعلاناتي")}
                            value={num(reports.open)}
                            sub={`${t("مفتوحة")} · ${t("تم اتخاذ إجراء")} ${num(reports.action_taken)} · ${t("لا مخالفة")} ${num(reports.no_violation)}`} />
                    </View>

                    {due.length > 0 && (
                        <Section title={`${t("تأكيد التوفر")} (${num(Math.max(dueTotal, due.length))})`}
                            testID="dashboard-reconfirm">
                            {due.map((item) => (
                                <View key={item.id} style={{ gap: 8 }}>
                                    <TouchableOpacity
                                        onPress={() => navigation.navigate("ListingDetail", { id: item.id })}>
                                        <Text style={s.itemTitle} numberOfLines={1}>
                                            {item.title || t("إعلان")}
                                        </Text>
                                    </TouchableOpacity>
                                    <ReconfirmPromptMobile item={item}
                                        onDone={(id) => { setDue((rows) => rows.filter((r) => r.id !== id)); setDueTotal((n) => Math.max(0, n - 1)); }} />
                                </View>
                            ))}
                        </Section>
                    )}

                    {(lists.expiring_soon || []).length > 0 && (
                        <Section title={`${t("تنتهي قريبًا")} (${num(listings.expiring_soon_count)})`}
                            testID="dashboard-expiring">
                            {lists.expiring_soon.map((item) => (
                                <View key={item.id} style={s.expiringRow}>
                                    <TouchableOpacity style={{ flex: 1, minWidth: 0 }}
                                        onPress={() => navigation.navigate("ListingDetail", { id: item.id })}>
                                        <Text style={s.itemTitle} numberOfLines={1}>
                                            {item.title || t("إعلان")}
                                        </Text>
                                    </TouchableOpacity>
                                    <Text style={s.expiringText}>
                                        {item.days_left != null
                                            ? `${t("ينتهي خلال")} ${item.days_left} ${t("يوم")}`
                                            : fmt(item.expires_at)}
                                    </Text>
                                    <TouchableOpacity onPress={() => navigation.navigate("MyListings")}>
                                        <Text style={s.linkText}>{t("تجديد الإعلان")}</Text>
                                    </TouchableOpacity>
                                </View>
                            ))}
                        </Section>
                    )}

                    {(lists.rejected || []).length > 0 && (
                        <Section testID="dashboard-rejected"
                            title={`${t("إعلانات مرفوضة")}${data.appeals?.pending ? ` · ${t("استئنافات قيد المراجعة")}: ${num(data.appeals.pending)}` : ""}`}>
                            {lists.rejected.map((item) => (
                                <View key={item.id} style={{ gap: 8 }}>
                                    <Text style={s.itemTitle} numberOfLines={1}>
                                        {item.title || t("إعلان")}
                                    </Text>
                                    <AppealBlockMobile
                                        listing={{ ...item, status: "rejected" }}
                                        onDone={load} />
                                </View>
                            ))}
                        </Section>
                    )}

                    <SellerFeaturePanelsMobile country={country}
                        userId={user?.id} navigation={navigation} />

                    {due.length === 0 && !(lists.expiring_soon || []).length
                        && !(lists.rejected || []).length && (
                        <View style={s.emptyBox}>
                            <Text style={s.emptyText}>
                                {t("لا إجراءات مطلوبة الآن — إعلاناتك بحالة جيدة.")}
                            </Text>
                            <TouchableOpacity onPress={() => navigation.navigate("Post")}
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

export function MyReportsScreen({ navigation }) {
    const { t } = useI18n();
    const { palette } = useThemeMode();
    const { user, loading } = useAuth();
    const { country, dataVersion } = useCountry();
    const fmt = useDateFmtMobile();
    const [rows, setRows] = useState([]);
    const [total, setTotal] = useState(0);
    const [busy, setBusy] = useState(true);
    const [error, setError] = useState("");

    const seqRef = useRef(0);
    const load = useCallback(async (offset = 0) => {
        if (!user) return;
        const seq = ++seqRef.current;
        setBusy(true); setError("");
        try {
            const { data } = await api.get("/reports/mine", {
                params: { country_code: country, limit: PAGE, offset },
            });
            if (seqRef.current !== seq) return; // stale page/country
            const items = Array.isArray(data?.items) ? data.items : [];
            setRows((prev) => (offset
                ? [...prev, ...items.filter(
                    (i) => !prev.some((p) => p.id === i.id))]
                : items));
            setTotal(Number(data?.total || items.length));
        } catch (e) {
            if (seqRef.current === seq) {
                setError(formatApiError(e) || t("تعذر تحميل البيانات"));
            }
        } finally { if (seqRef.current === seq) setBusy(false); }
    }, [user, country, t]);
    useEffect(() => { load(0); }, [load, dataVersion]);

    if (!loading && !user) return (<View testID="my-reports-guest" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14, backgroundColor: palette.bg }}>
      <Text style={{ fontSize: 15, fontWeight: "700", textAlign: "center", color: palette.text }}>{t("يجب تسجيل الدخول أولاً")}</Text>
      <TouchableOpacity testID="my-reports-guest-login-btn" onPress={() => navigation.navigate("Login")} style={{ paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12, backgroundColor: "#0B5FFF" }}>
        <Text style={{ color: "#fff", fontWeight: "800" }}>{t("تسجيل الدخول")}</Text>
      </TouchableOpacity>
    </View>);
    return (
        <ScrollView testID="my-reports"
            style={{ flex: 1, backgroundColor: palette.bg }}
            contentContainerStyle={s.content}
            refreshControl={<RefreshControl refreshing={busy && rows.length > 0}
                onRefresh={() => load(0)} />}>
            <ScreenHead icon={Flag} title={t("بلاغاتي")}
                sub={`${t("تابع حالة كل بلاغ وموعد مراجعته المستهدف")} · ${country || ""}`}
                busy={busy} onRefresh={() => load(0)} t={t} />
            {!!error && (
                <View style={s.errorBox}>
                    <Text style={[s.errorText, { flex: 1 }]}>{error}</Text>
                    <TouchableOpacity onPress={() => load(0)}>
                        <Text style={s.retryText}>{t("إعادة المحاولة")}</Text>
                    </TouchableOpacity>
                </View>
            )}
            {busy && rows.length === 0 ? (
                <View style={s.center}>
                    <ActivityIndicator color={colors.primaryHover} size="large" />
                    <Text style={s.muted}>{t("جاري التحميل...")}</Text>
                </View>
            ) : rows.length === 0 && !error ? (
                <View style={s.emptyBox}>
                    <Flag size={36} color={colors.textMuted} />
                    <Text style={s.emptyText}>{t("لا بلاغات بعد")}</Text>
                    <Text style={s.muted}>
                        {t("عند الإبلاغ عن إعلان أو مستخدم ستظهر حالة البلاغ هنا خطوة بخطوة.")}
                    </Text>
                </View>
            ) : (
                <View style={{ gap: 12 }}>
                    {rows.map((r) => {
                        const statusKey = labelKey(REPORT_STATUS_LABELS, r.status);
                        const categoryKey = labelKey(REPORT_CATEGORY_LABELS, r.category);
                        const severityKey = labelKey(REPORT_SEVERITY_LABELS, r.severity);
                        const outcomeKey = labelKey(REPORT_OUTCOME_LABELS, r.outcome_code);
                        const terminal = ["action_taken", "no_violation", "closed"].includes(r.status);
                        return (
                            <View key={r.id} testID={`my-report-${r.id}`}
                                style={[s.reportCard, shadow.card]}>
                                <View style={s.rowWrap}>
                                    <View style={[s.chip, {
                                        backgroundColor: terminal
                                            ? "rgba(16,185,129,0.15)" : "rgba(245,158,11,0.15)",
                                    }]}>
                                        <Text style={[s.chipText, {
                                            color: terminal ? "#047857" : "#B45309",
                                        }]}>{statusKey ? t(statusKey) : r.status}</Text>
                                    </View>
                                    {!!categoryKey && (
                                        <View style={[s.chip, { backgroundColor: "rgba(79,182,230,0.15)" }]}>
                                            <Text style={[s.chipText, { color: colors.primaryHover }]}>
                                                {t(categoryKey)}
                                            </Text>
                                        </View>
                                    )}
                                    {!!severityKey && (
                                        <View style={[s.chip, { backgroundColor: colors.surfaceElevated }]}>
                                            <Text style={[s.chipText, { color: colors.textMuted }]}>
                                                {t("الخطورة")}: {t(severityKey)}
                                            </Text>
                                        </View>
                                    )}
                                    <Text style={[s.muted, { marginStart: "auto" }]}>
                                        {fmt(r.created_at, true)}
                                    </Text>
                                </View>
                                {!!r.reason && (
                                    <Text style={s.bodyText}>
                                        <Text style={s.strongText}>{t("السبب")}: </Text>{r.reason}
                                    </Text>
                                )}
                                {!!outcomeKey && (
                                    <Text style={s.strongText}>
                                        {t("النتيجة")}: {t(outcomeKey)}
                                    </Text>
                                )}
                                <ReportTimelineMobile report={r} />
                                {!!r.listing_id && (
                                    <TouchableOpacity
                                        onPress={() => navigation.navigate("ListingDetail", { id: r.listing_id })}>
                                        <Text style={s.linkText}>{t("فتح الإعلان")}</Text>
                                    </TouchableOpacity>
                                )}
                            </View>
                        );
                    })}
                    {rows.length < total && (
                        <TouchableOpacity disabled={busy}
                            onPress={() => load(rows.length)}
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

const s = StyleSheet.create({
    content: { padding: 16, paddingBottom: 130 },
    head: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 16 },
    headIcon: {
        width: 44, height: 44, borderRadius: 16,
        backgroundColor: "rgba(79,182,230,0.15)",
        alignItems: "center", justifyContent: "center",
    },
    headTitle: { fontSize: 20, fontWeight: "900", color: colors.text },
    headSub: { fontSize: 11, color: colors.textMuted, marginTop: 2 },
    refreshBtn: {
        padding: 10, borderRadius: 12, borderWidth: 1,
        borderColor: colors.border, backgroundColor: colors.surface,
    },
    errorBox: {
        flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 16,
        borderWidth: 1, borderColor: "rgba(239,68,68,0.4)",
        backgroundColor: "rgba(239,68,68,0.05)", borderRadius: 16, padding: 14,
    },
    errorText: { fontSize: 13, color: "#B91C1C" },
    retryText: { fontSize: 13, fontWeight: "800", color: "#B91C1C", textDecorationLine: "underline" },
    center: { paddingVertical: 70, alignItems: "center", gap: 10 },
    muted: { fontSize: 11, color: colors.textMuted, lineHeight: 16 },
    grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
    statCard: {
        width: "48%", flexGrow: 1, borderWidth: 1, borderColor: colors.border,
        backgroundColor: colors.surface, borderRadius: 16, padding: 12,
    },
    statHead: { flexDirection: "row", alignItems: "center", gap: 6 },
    statLabel: { flex: 1, fontSize: 11, color: colors.textMuted },
    statValue: { fontSize: 20, fontWeight: "900", color: colors.text, marginTop: 4 },
    statSub: { fontSize: 11, color: colors.textMuted, marginTop: 2, lineHeight: 15 },
    section: {
        borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface,
        borderRadius: 20, padding: 16, gap: 12,
    },
    sectionTitle: { fontSize: 15, fontWeight: "900", color: colors.text },
    itemTitle: { fontSize: 13, fontWeight: "800", color: colors.text },
    expiringRow: { flexDirection: "row", alignItems: "center", gap: 10 },
    expiringText: { fontSize: 11, fontWeight: "800", color: "#B45309" },
    linkText: { fontSize: 12, fontWeight: "800", color: colors.primaryHover },
    emptyBox: {
        borderWidth: 1, borderStyle: "dashed", borderColor: colors.border,
        backgroundColor: colors.surface, borderRadius: 20, padding: 28,
        alignItems: "center", gap: 10,
    },
    emptyText: { fontSize: 14, fontWeight: "800", color: colors.text, textAlign: "center" },
    primaryBtn: {
        backgroundColor: colors.primaryHover, borderRadius: 12,
        paddingHorizontal: 16, paddingVertical: 10,
    },
    primaryBtnText: { color: "#fff", fontSize: 13, fontWeight: "800" },
    reportCard: {
        borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface,
        borderRadius: 20, padding: 16, gap: 10,
    },
    rowWrap: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
    chip: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 },
    chipText: { fontSize: 10, fontWeight: "800" },
    bodyText: { fontSize: 13, color: colors.text, lineHeight: 18 },
    strongText: { fontSize: 12, fontWeight: "800", color: colors.text },
    moreBtn: {
        borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface,
        borderRadius: 16, paddingVertical: 12, alignItems: "center",
    },
    moreBtnText: { fontSize: 13, fontWeight: "800", color: colors.text },
});
