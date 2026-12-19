import { useCallback, useEffect, useState } from "react";
import { View, Text, TouchableOpacity, ScrollView, StyleSheet, Alert, Linking, Image, RefreshControl } from "react-native";
import api from "../api";
import { theme } from "../theme";
import { useI18n } from "../I18nContext";
import { useCountry } from "../CountryContext";
import { useAuth } from "../AuthContext";
import { APPLICATION_STATUS } from "../components/JobSectionsMobile";
import PriceDisplay from "../components/PriceDisplay";
import { thumbUrl } from "../imageUrl";
import { applicationPageParams, applicationPageState, appendUniqueById } from "../cursorPaging";

/**
 * Phase 4 slices 4J-2/4J-3 (mobile): «تقديماتي» + employer inbox with // i18n-data: source key rendered via tr()/t() or test fixture
 * status transitions, and the minimal public company profile.
 * Status changes notify the applicant server-side.
 */
const NEXT_STATUSES = {
    submitted: ["viewed", "shortlisted", "rejected", "hired"],
    viewed: ["shortlisted", "rejected", "hired"],
    shortlisted: ["rejected", "hired"],
    rejected: [],
    hired: [],
};

export function MyApplicationsScreen({ route, navigation }) {
    const { t, lang } = useI18n();
    const { user } = useAuth();
    const [tab, setTab] = useState(route.params?.tab === "inbox" ? "inbox" : "mine");
    const [rows, setRows] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadingMore, setLoadingMore] = useState(false);
    const [nextCursor, setNextCursor] = useState(null);
    const [hasMore, setHasMore] = useState(false);
    const [error, setError] = useState("");
    const path = tab === "inbox"
        ? "/users/me/job-applicants" : "/users/me/job-applications";

    const load = useCallback(async () => {
        if (!user) { setLoading(false); return; }
        setLoading(true); setError("");
        try {
            const { data } = await api.get(path,
                { params: applicationPageParams() });
            const state = applicationPageState(data);
            setRows(state.items);
            setNextCursor(state.nextCursor);
            setHasMore(state.hasMore);
        } catch (e) {
            setRows([]); setNextCursor(null); setHasMore(false);
            setError(e.response?.data?.detail || t("تعذر تحميل البيانات"));
        } finally { setLoading(false); }
    }, [path, t, user]);

    const loadMore = async () => {
        if (loadingMore || !hasMore) return;
        setLoadingMore(true);
        try {
            const { data } = await api.get(path, { params:
                applicationPageParams({ cursor: nextCursor, offset: rows.length }) });
            const state = applicationPageState(data);
            setRows((prev) => appendUniqueById(prev, state.items));
            setNextCursor(state.nextCursor);
            setHasMore(state.hasMore);
        } catch (e) {
            setError(e.response?.data?.detail || t("تعذر تحميل البيانات"));
        } finally { setLoadingMore(false); }
    };

    useEffect(() => { load(); }, [load]);
    useEffect(() => {
        if (route.params?.tab) setTab(route.params.tab);
    }, [route.params?.tab]);

    const changeStatus = async (row, status) => {
        try {
            await api.patch(`/job-applications/${row.id}`, null,
                { params: { status } });
            setRows((items) => items.map((r) =>
                (r.id === row.id ? { ...r, status } : r)));
            Alert.alert(t("تم"), t("تم تحديث الحالة وإعلام المتقدم"));
        } catch (e) {
            Alert.alert(t("خطأ"),
                e.response?.data?.detail || t("تعذر تحديث الحالة"));
        }
    };

    if (!user) return (<View testID="my-applications-guest" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 }}>
    <Text style={{ fontSize: 15, fontWeight: "700", textAlign: "center" }}>{t("يجب تسجيل الدخول أولاً")}</Text>
    <TouchableOpacity testID="my-applications-guest-login-btn" onPress={() => navigation.navigate("Login")} style={{ paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12, backgroundColor: "#0B5FFF" }}>
      <Text style={{ color: "#fff", fontWeight: "800" }}>{t("تسجيل الدخول")}</Text>
    </TouchableOpacity>
  </View>);
    return (
        <ScrollView style={styles.wrap} testID="my-applications-screen"
            contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
            refreshControl={<RefreshControl refreshing={loading} onRefresh={load} />}>
            <View style={styles.tabRow}>
                {[["mine", t("تقديماتي")], ["inbox", t("المتقدمون لوظائفي")]]
                    .map(([key, label]) => (
                        <TouchableOpacity key={key} onPress={() => setTab(key)}
                            style={[styles.tab, tab === key && styles.tabActive]}>
                            <Text style={[styles.tabText,
                                tab === key && styles.tabTextActive]}>{label}</Text>
                        </TouchableOpacity>
                    ))}
            </View>
            <Text style={styles.hint}>
                {tab === "inbox"
                    ? t("راجع الطلبات وحدّث حالتها — يصل المتقدم إشعار بكل تغيير")
                    : t("تابع حالة طلباتك خطوة بخطوة")}
            </Text>
            {!!error && <Text style={styles.errorText}>{error}</Text>}
            {!loading && rows.length === 0 && (
                <Text style={styles.empty}>
                    {tab === "inbox" ? t("لا متقدمون بعد")
                        : t("لم تقدّم على أي وظيفة بعد")}
                </Text>
            )}
            {rows.map((row) => (
                <View key={row.id} style={styles.card} testID="application-row">
                    <View style={styles.cardHeader}>
                        <View style={{ flex: 1 }}>
                            {tab === "inbox" ? (
                                <>
                                    <Text style={styles.cardTitle}>
                                        {row.applicant?.name || t("مستخدم")}
                                    </Text>
                                    <TouchableOpacity onPress={() =>
                                        navigation.navigate("ListingDetail",
                                            { id: row.listing_id })}>
                                        <Text style={styles.linkText}>
                                            {row.listing?.title || t("وظيفة")}
                                        </Text>
                                    </TouchableOpacity>
                                </>
                            ) : (
                                <>
                                    <TouchableOpacity onPress={() =>
                                        navigation.navigate("ListingDetail",
                                            { id: row.listing_id })}>
                                        <Text style={styles.cardTitle}>
                                            {row.listing?.title || t("وظيفة")}
                                        </Text>
                                    </TouchableOpacity>
                                    <Text style={styles.meta}>
                                        {[row.listing?.company_name,
                                            row.listing?.city]
                                            .filter(Boolean).join(" · ")}
                                    </Text>
                                </>
                            )}
                            <Text style={styles.meta}>
                                {t("قدّمت في")}{" "}
                                {new Date(row.created_at)
                                    .toLocaleDateString(lang === "ar" ? "ar" : "en")}
                            </Text>
                        </View>
                        <View style={styles.statusChip}>
                            <Text style={styles.statusText}>
                                {t(APPLICATION_STATUS[row.status]
                                    || APPLICATION_STATUS.submitted)}
                            </Text>
                        </View>
                    </View>
                    {!!row.cover_note && (
                        <Text style={styles.coverNote}>{row.cover_note}</Text>
                    )}
                    {(row.screening_questions || []).map((q, i) => (
                        <View key={i} style={styles.qaBox}>
                            <Text style={styles.qaQ}>{q}</Text>
                            <Text style={styles.meta}>
                                {row.screening_answers?.[i]}
                            </Text>
                        </View>
                    ))}
                    <View style={styles.actionRow}>
                        {!!row.resume_url && (
                            <TouchableOpacity style={styles.actionBtn}
                                onPress={() => Linking.openURL(row.resume_url).catch(() => {})}>
                                <Text style={styles.actionText}>
                                    {t("السيرة الذاتية")}
                                </Text>
                            </TouchableOpacity>
                        )}
                        {tab === "inbox"
                            && (NEXT_STATUSES[row.status] || []).map((next) => (
                                <TouchableOpacity key={next}
                                    style={styles.actionBtn}
                                    onPress={() => changeStatus(row, next)}>
                                    <Text style={styles.actionText}>
                                        {t(APPLICATION_STATUS[next])}
                                    </Text>
                                </TouchableOpacity>
                            ))}
                    </View>
                </View>
            ))}
            {hasMore && (
                <TouchableOpacity onPress={loadMore} disabled={loadingMore}
                    testID="applications-load-more" accessibilityRole="button"
                    accessibilityLabel={t("عرض المزيد")} style={styles.loadMoreBtn}>
                    <Text style={styles.loadMoreText}>
                        {loadingMore ? t("جاري التحميل...") : t("عرض المزيد")}
                    </Text>
                </TouchableOpacity>
            )}
        </ScrollView>
    );
}

export function CompanyScreen({ route, navigation }) {
    const { employerId } = route.params || {};
    const { t, lang } = useI18n();
    const { country } = useCountry();
    const [company, setCompany] = useState(null);
    const [categories, setCategories] = useState([]);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        let active = true;
        setLoading(true);
        Promise.allSettled([
            api.get(`/employers/${employerId}`,
                { params: { country_code: country } }),
            api.get("/meta/categories",
                { params: { lang, country_code: country } }),
        ]).then(([emp, cats]) => {
            if (!active) return;
            setCompany(emp.status === "fulfilled" ? emp.value.data : null);
            if (cats.status === "fulfilled") {
                const data = cats.value.data;
                setCategories(Array.isArray(data) ? data : (data?.items || []));
            }
        }).finally(() => { if (active) setLoading(false); });
        return () => { active = false; };
    }, [employerId, country, lang]);

    if (loading) {
        return <View style={styles.center} testID="company-page"><Text style={styles.meta}>{t("جاري التحميل...")}</Text></View>;
    }
    if (!company) {
        return <View style={styles.center} testID="company-page"><Text style={styles.meta}>{t("جهة التوظيف غير موجودة")}</Text></View>;
    }
    const jobsCat = categories.find((c) => c.key === "jobs");
    const sectorLabel = (key) => (jobsCat?.subcategories || [])
        .find((s) => s.key === key)?.label || key;
    const fieldLabel = (fieldKey, value) => {
        const field = (jobsCat?.fields || []).find((f) => f.key === fieldKey);
        const hit = (field?.options_detail || [])
            .find((o) => String(o.key) === String(value));
        return hit ? (hit.label || hit.label_ar) : value;
    };

    return (
        <ScrollView style={styles.wrap}
            contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
            <View style={styles.companyCard} testID="company-page">
                <View style={styles.companyHeader}>
                    {company.avatar_url
                        ? <Image source={{ uri: thumbUrl(company.avatar_url, 200) }} style={styles.companyAvatar} />
                        : <View style={styles.companyAvatarFallback}>
                            <Text style={styles.companyAvatarText}>
                                {(company.name || "U")[0]}
                            </Text>
                        </View>}
                    <View style={{ flex: 1 }}>
                        <Text style={styles.companyName}>{company.name}</Text>
                        <Text style={styles.meta}>
                            {[company.employer_type
                                ? fieldLabel("employer_type", company.employer_type) : null,
                                company.sector ? sectorLabel(company.sector) : null,
                                company.company_size
                                    ? `${t("حجم الشركة")}: ${fieldLabel("company_size", company.company_size)}` : null,
                                company.city,
                                `${company.active_jobs_count} ${t("وظيفة مفتوحة")}`,
                            ].filter(Boolean).join(" · ")}
                        </Text>
                        {company.account_verified && (
                            <Text style={styles.verifiedNote}>
                                {t("حساب موثّق الهوية — لا يعني ضمانًا من المنصة")}
                            </Text>
                        )}
                    </View>
                </View>
                {!!company.about && (
                    <Text style={styles.coverNote}>{company.about}</Text>
                )}
                <TouchableOpacity style={styles.contactBtn}
                    onPress={() => navigation.navigate("Chat", { to: company.id })}>
                    <Text style={styles.contactBtnText}>{t("تواصل")}</Text>
                </TouchableOpacity>
            </View>
            <Text style={styles.sectionTitle}>{t("الوظائف المفتوحة")}</Text>
            {(company.active_jobs || []).map((job) => (
                <TouchableOpacity key={job.id} style={styles.jobRow}
                    onPress={() => navigation.navigate("ListingDetail", { id: job.id })}>
                    <View style={{ flex: 1 }}>
                        <Text style={styles.cardTitle} numberOfLines={1}>{job.title}</Text>
                        <Text style={styles.meta}>
                            {[sectorLabel(job.subcategory), job.city]
                                .filter(Boolean).join(" · ")}
                        </Text>
                    </View>
                    <PriceDisplay listing={job} />
                </TouchableOpacity>
            ))}
            {(company.active_jobs || []).length === 0 && (
                <Text style={styles.empty}>
                    {t("لا وظائف مفتوحة حاليًا في دولتك")}
                </Text>
            )}
        </ScrollView>
    );
}

const styles = StyleSheet.create({
    wrap: { flex: 1, backgroundColor: theme.colors.bg },
    center: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.bg },
    tabRow: { flexDirection: "row", gap: 8, marginBottom: 10 },
    tab: { borderRadius: 12, paddingHorizontal: 14, paddingVertical: 9, backgroundColor: theme.colors.surfaceElevated },
    tabActive: { backgroundColor: theme.colors.primary },
    tabText: { color: theme.colors.text, fontWeight: "800", fontSize: 13 },
    tabTextActive: { color: "#fff" },
    hint: { color: theme.colors.textMuted, fontSize: 12, marginBottom: 12 },
    errorText: { color: "#DC2626", fontSize: 12, marginBottom: 10 },
    empty: { color: theme.colors.textMuted, textAlign: "center", paddingVertical: 36, fontSize: 13 },
    card: { backgroundColor: theme.colors.surfaceElevated, borderRadius: 16, padding: 14, marginBottom: 10 },
    cardHeader: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
    cardTitle: { color: theme.colors.text, fontWeight: "900", fontSize: 14 },
    linkText: { color: theme.colors.primaryHover, fontSize: 13, marginTop: 2 },
    meta: { color: theme.colors.textMuted, fontSize: 12, marginTop: 2 },
    statusChip: { backgroundColor: "rgba(79,182,230,0.14)", borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
    statusText: { color: theme.colors.primaryHover, fontWeight: "800", fontSize: 11 },
    coverNote: { color: theme.colors.text, fontSize: 13, marginTop: 10, lineHeight: 20 },
    qaBox: { backgroundColor: theme.colors.surface, borderRadius: 12, padding: 10, marginTop: 8 },
    qaQ: { color: theme.colors.text, fontWeight: "800", fontSize: 12 },
    actionRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 12 },
    actionBtn: { backgroundColor: theme.colors.surface, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 },
    actionText: { color: theme.colors.text, fontWeight: "800", fontSize: 12 },
    companyCard: { backgroundColor: theme.colors.surfaceElevated, borderRadius: 20, padding: 16, marginBottom: 8 },
    companyHeader: { flexDirection: "row", alignItems: "center", gap: 12 },
    companyAvatar: { width: 64, height: 64, borderRadius: 18 },
    companyAvatarFallback: { width: 64, height: 64, borderRadius: 18, backgroundColor: theme.colors.primary, alignItems: "center", justifyContent: "center" },
    companyAvatarText: { color: "#fff", fontWeight: "900", fontSize: 24 },
    companyName: { color: theme.colors.text, fontWeight: "900", fontSize: 19 },
    verifiedNote: { color: theme.colors.primaryHover, fontWeight: "700", fontSize: 11, marginTop: 4 },
    contactBtn: { backgroundColor: theme.colors.primary, borderRadius: 14, paddingVertical: 12, alignItems: "center", marginTop: 14 },
    contactBtnText: { color: "#fff", fontWeight: "900", fontSize: 14 },
    sectionTitle: { color: theme.colors.text, fontWeight: "900", fontSize: 16, marginTop: 14, marginBottom: 10 },
    loadMoreBtn: { backgroundColor: theme.colors.surfaceElevated, borderRadius: 14, paddingVertical: 12, alignItems: "center", marginTop: 4 },
    loadMoreText: { color: theme.colors.text, fontWeight: "800", fontSize: 13 },
    jobRow: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: theme.colors.surfaceElevated, borderRadius: 16, padding: 14, marginBottom: 8 },
});
