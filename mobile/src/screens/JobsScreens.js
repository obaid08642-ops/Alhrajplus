import { useCallback, useEffect, useRef, useState } from "react";
import { showFeedback } from "../feedbackStore";
import { View, Text, TouchableOpacity, ScrollView, StyleSheet, Linking, Image, RefreshControl } from "react-native";
import api, { formatApiError } from "../api";
import { withdrawJobApplication } from "../routeParity";
import { theme } from "../theme";
import { useI18n } from "../I18nContext";
import { useCountry } from "../CountryContext";
import { useAuth } from "../AuthContext";
import { APPLICATION_STATUS } from "../components/JobSectionsMobile";
import PriceDisplay from "../components/PriceDisplay";
import EmployerProfilePanelMobile from "../components/EmployerProfilePanelMobile";
import { thumbUrl } from "../imageUrl";
import { applicationPageParams, applicationPageState, appendUniqueById } from "../cursorPaging";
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
function errorTextOf(err, fallback) {
  try {
    const detail = field(field(field(err, "response"), "data"), "detail");
    const formatted = typeof formatApiError === "function" ? formatApiError(detail) : textOf(detail);
    return textOf(formatted) || fallback;
  } catch (_) { return fallback; }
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

const themeColors = plainCopyOf(field(theme, "colors"));
const statusMap = plainCopyOf(APPLICATION_STATUS);
function statusLabelOf(status) {
  return textOf(field(statusMap, textOf(status, 50)), 200)
    || textOf(field(statusMap, "submitted"), 200);
}
function pageStateOf(data) {
  try {
    const state = plainCopyOf(applicationPageState(data));
    return {
      items: rowsOf(field(state, "items")),
      nextCursor: field(state, "nextCursor") ?? null,
      hasMore: !!field(state, "hasMore"),
    };
  } catch (_) { return { items: [], nextCursor: null, hasMore: false }; }
}
function dateTextOf(v, lang) {
  const d = new Date(textOf(v, 100) || v);
  return Number.isFinite(d.getTime())
    ? d.toLocaleDateString(lang === "ar" ? "ar" : "en") : "";
}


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

export function MyApplicationsScreen(props) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
    const route = plainCopyOf(field(props, "route"));
    const navigation = field(props, "navigation");
    const routeParams = plainCopyOf(field(route, "params"));
    const i18n = plainCopyOf(safeHookValue(useI18n));
    const t = useSafeT();
    const lang = textOf(field(i18n, "lang"), 20);
    const user = safeUserOf(field(safeHookValue(useAuth), "user"));
    const aliveRef = useRef(true);
    const loadSeqRef = useRef(0);
    const loadMoreRef = useRef(false);
    const statusBusyRef = useRef(new Set());
    const [statusBusy, setStatusBusy] = useState("");
    useEffect(() => () => { aliveRef.current = false; }, []);
    const [tab, setTab] = useState(field(routeParams, "tab") === "inbox" ? "inbox" : "mine");
    const [rows, setRows] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadingMore, setLoadingMore] = useState(false);
    const [nextCursor, setNextCursor] = useState(null);
    const [hasMore, setHasMore] = useState(false);
    const [error, setError] = useState("");
    const [statusFilter, setStatusFilter] = useState("");
    const path = tab === "inbox"
        ? "/users/me/job-applicants" : "/users/me/job-applications";

    const load = useCallback(async () => {
        const seq = ++loadSeqRef.current;
        const current = () => aliveRef.current && loadSeqRef.current === seq;
        if (!user) { if (current()) setLoading(false); return; }
        if (current()) { setLoading(true); setError(""); }
        try {
            const response = await api.get(path,
                { params: { ...applicationPageParams(),
                    ...(statusFilter ? { status: statusFilter } : {}) } });
            if (!current()) return;
            const state = pageStateOf(field(response, "data"));
            setRows(state.items);
            setNextCursor(state.nextCursor);
            setHasMore(state.hasMore);
        } catch (e) {
            if (!current()) return;
            setRows([]); setNextCursor(null); setHasMore(false);
            setError(errorTextOf(e, t("تعذر تحميل البيانات")));
        } finally { if (current()) setLoading(false); }
    }, [path, t, user, statusFilter]);

    const loadMore = async () => {
        if (loadingMore || loadMoreRef.current || !hasMore) return; // double-tap loadMore guard
        loadMoreRef.current = true;
        if (aliveRef.current) setLoadingMore(true);
        try {
            const response = await api.get(path, { params: {
                ...applicationPageParams(
                    { cursor: nextCursor, offset: rows.length }),
                ...(statusFilter ? { status: statusFilter } : {}) } });
            if (!aliveRef.current) return;
            const state = pageStateOf(field(response, "data"));
            setRows((prev) => {
                try { return rowsOf(appendUniqueById(rowsOf(prev), state.items)); }
                catch (_) { return rowsOf(prev); }
            });
            setNextCursor(state.nextCursor);
            setHasMore(state.hasMore);
        } catch (e) {
            if (aliveRef.current) setError(errorTextOf(e, t("تعذر تحميل البيانات")));
        } finally {
            loadMoreRef.current = false;
            if (aliveRef.current) setLoadingMore(false);
        }
    };

    useEffect(() => { load(); }, [load]);
    const routeTab = field(routeParams, "tab");
    useEffect(() => {
        if (routeTab === "inbox" || routeTab === "mine") setTab(routeTab);
    }, [routeTab]);

    const changeStatus = async (row, status) => {
        const rowId = idOf(field(plainCopyOf(row), "id"));
        const nextStatus = textOf(status, 50);
        const allowed = NEXT_STATUSES[textOf(field(plainCopyOf(row), "status"), 50)] || [];
        if (!rowId || !allowed.includes(nextStatus)) return; // empty-id / invalid status: no fetch
        const busyKey = `${rowId}:${nextStatus}`;
        if (statusBusyRef.current.has(busyKey)) return; // double-tap status guard
        statusBusyRef.current.add(busyKey);
        if (aliveRef.current) setStatusBusy(busyKey);
        try {
            await api.patch(`/job-applications/${encodeURIComponent(rowId)}`, null,
                { params: { status: nextStatus } });
            if (aliveRef.current) {
                setRows((items) => rowsOf(items).map((r) =>
                    (idOf(field(r, "id")) === rowId ? { ...r, status: nextStatus } : r)));
            }
            showFeedback(t("تم"), t("تم تحديث الحالة وإعلام المتقدم"));
        } catch (e) {
            showFeedback(t("خطأ"), errorTextOf(e, t("تعذر تحديث الحالة")));
        } finally {
            statusBusyRef.current.delete(busyKey);
            if (aliveRef.current) setStatusBusy("");
        }
    };

    if (!user) return (<View testID="my-applications-guest" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 }}>
    <Text style={{ fontSize: 16, fontWeight: "700", textAlign: "center" }}>{t("يجب تسجيل الدخول أولاً")}</Text>
    <TouchableOpacity testID="my-applications-guest-login-btn" accessibilityRole="button" accessibilityLabel={t("تسجيل الدخول")} onPress={() => navigateOf(navigation, "Login", { returnTo: "MyApplications" })} style={{ paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12, backgroundColor: palette.primary }}>
      <Text style={{ color: palette.onPrimary, fontWeight: "800" }}>{t("تسجيل الدخول")}</Text>
    </TouchableOpacity>
  </View>);
    return (
        <ScrollView style={styles.wrap} testID="my-applications-screen"
            contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
            refreshControl={<RefreshControl refreshing={loading} onRefresh={load} />}>
            <View style={styles.tabRow}>
                {[["mine", t("تقديماتي")], ["inbox", t("المتقدمون لوظائفي")]]
                    .map(([key, label]) => (
                        <TouchableOpacity key={key} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{ selected: tab === key }} onPress={() => setTab(key)}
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
            <ScrollView horizontal showsHorizontalScrollIndicator={false}
                testID="applications-status-filter"
                contentContainerStyle={{ gap: 6, paddingBottom: 8 }}>
                {[["", t("كل الحالات")],
                  ...["submitted", "viewed", "shortlisted", "rejected",
                      "hired", "withdrawn"].map((key) => [
                      key, t(statusLabelOf(key))])].map(([key, label]) => (
                    <TouchableOpacity key={key || "all"}
                        testID={`applications-status-${key || "all"}`}
                        accessibilityRole="button" accessibilityLabel={label}
                        accessibilityState={{ selected: statusFilter === key }}
                        onPress={() => setStatusFilter(key)}
                        style={[styles.tab,
                            statusFilter === key && styles.tabActive]}>
                        <Text style={[styles.tabText,
                            statusFilter === key && styles.tabTextActive]}>
                            {label}
                        </Text>
                    </TouchableOpacity>
                ))}
            </ScrollView>
            {tab === "inbox" && <EmployerProfilePanelMobile />}
            {!!error && <Text accessibilityLiveRegion="polite" style={styles.errorText}>{textOf(error, 500)}</Text>}
            {!loading && !error && rows.length === 0 && (
                <Text style={styles.empty}>
                    {statusFilter ? t("لا نتائج مطابقة")
                        : tab === "inbox" ? t("لا متقدمون بعد")
                        : t("لم تقدّم على أي وظيفة بعد")}
                </Text>
            )}
            {rowsOf(rows).map((row, rowIndex) => { const applicant = plainCopyOf(field(row, "applicant")); const listing = plainCopyOf(field(row, "listing")); const listingId = idOf(field(row, "listing_id")); const resumeUrl = textOf(field(row, "resume_url"), 2000); const questions = Array.isArray(field(row, "screening_questions")) ? field(row, "screening_questions").slice(0, 50) : []; const answers = Array.isArray(field(row, "screening_answers")) ? field(row, "screening_answers") : []; return (
                <View key={idOf(field(row, "id")) || `application-${rowIndex}`} style={styles.card} testID="application-row">
                    <View style={styles.cardHeader}>
                        <View style={{ flex: 1 }}>
                            {tab === "inbox" ? (
                                <>
                                    <Text style={styles.cardTitle}>
                                        {textOf(field(applicant, "name"), 200) || t("مستخدم")}
                                    </Text>
                                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={textOf(field(listing, "title"), 300) || t("وظيفة")} accessibilityState={{ disabled: !listingId }} disabled={!listingId} onPress={() => { if (listingId) navigateOf(navigation, "ListingDetail", { id: listingId }); }}>
                                        <Text style={styles.linkText}>
                                            {textOf(field(listing, "title"), 300) || t("وظيفة")}
                                        </Text>
                                    </TouchableOpacity>
                                </>
                            ) : (
                                <>
                                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={textOf(field(listing, "title"), 300) || t("وظيفة")} accessibilityState={{ disabled: !listingId }} disabled={!listingId} onPress={() => { if (listingId) navigateOf(navigation, "ListingDetail", { id: listingId }); }}>
                                        <Text style={styles.cardTitle}>
                                            {textOf(field(listing, "title"), 300) || t("وظيفة")}
                                        </Text>
                                    </TouchableOpacity>
                                    <Text style={styles.meta}>
                                        {[textOf(field(listing, "company_name"), 200),
                                            textOf(field(listing, "city"), 200)]
                                            .filter(Boolean).join(" · ")}
                                    </Text>
                                </>
                            )}
                            <Text style={styles.meta}>
                                {t("قدّمت في")}{" "}
                                {dateTextOf(field(row, "created_at"), lang)}
                            </Text>
                        </View>
                        <View style={styles.statusChip}>
                            <Text style={styles.statusText}>
                                {t(statusLabelOf(field(row, "status")))}
                            </Text>
                        </View>
                    </View>
                    {!!textOf(field(row, "cover_note"), 2000) && (
                        <Text style={styles.coverNote}>{textOf(field(row, "cover_note"), 2000)}</Text>
                    )}
                    {questions.map((q, i) => (
                        <View key={i} style={styles.qaBox}>
                            <Text style={styles.qaQ}>{textOf(q, 1000)}</Text>
                            <Text style={styles.meta}>
                                {textOf(answers[i], 1000)}
                            </Text>
                        </View>
                    ))}
                    <View style={styles.actionRow}>
                        {/^https?:\/\//i.test(resumeUrl) && (
                            <TouchableOpacity style={styles.actionBtn} accessibilityRole="link" accessibilityLabel={t("السيرة الذاتية")}
                                onPress={() => { try { const r = Linking.openURL(resumeUrl); if (r && typeof r.catch === "function") r.catch(() => {}); } catch (_) {} }}>
                                <Text style={styles.actionText}>
                                    {t("السيرة الذاتية")}
                                </Text>
                            </TouchableOpacity>
                        )}
                        {tab === "mine"
                            && !["withdrawn", "rejected", "hired"].includes(textOf(field(row, "status"), 50)) && (
                            <TouchableOpacity style={styles.actionBtn}
                                accessibilityRole="button"
                                accessibilityLabel={t("سحب الطلب")}
                                accessibilityState={{ disabled: statusBusy === `${idOf(field(row, "id"))}:withdraw`, busy: statusBusy === `${idOf(field(row, "id"))}:withdraw` }}
                                disabled={statusBusy === `${idOf(field(row, "id"))}:withdraw`}
                                testID="application-withdraw"
                                onPress={async () => {
                                    const rowId = idOf(field(row, "id"));
                                    if (!rowId || statusBusyRef.current.has(`${rowId}:withdraw`)) return;
                                    statusBusyRef.current.add(`${rowId}:withdraw`);
                                    if (aliveRef.current) setStatusBusy(`${rowId}:withdraw`);
                                    try {
                                        await withdrawJobApplication(api, rowId);
                                        if (aliveRef.current) setRows((items) => rowsOf(items).map((r) => (idOf(field(r, "id")) === rowId ? { ...r, status: "withdrawn" } : r)));
                                    } catch (e) {
                                        showFeedback(t("خطأ"), errorTextOf(e, t("تعذر سحب الطلب")));
                                    } finally {
                                        statusBusyRef.current.delete(`${rowId}:withdraw`);
                                        if (aliveRef.current) setStatusBusy("");
                                    }
                                }}>
                                <Text style={styles.actionText}>{t("سحب الطلب")}</Text>
                            </TouchableOpacity>
                        )}
                        {tab === "inbox"
                            && (NEXT_STATUSES[textOf(field(row, "status"), 50)] || []).map((next) => (
                                <TouchableOpacity key={next}
                                    style={styles.actionBtn}
                                    accessibilityRole="button"
                                    accessibilityLabel={t(statusLabelOf(next))}
                                    accessibilityState={{ disabled: statusBusy === `${idOf(field(row, "id"))}:${next}`, busy: statusBusy === `${idOf(field(row, "id"))}:${next}` }}
                                    disabled={statusBusy === `${idOf(field(row, "id"))}:${next}`}
                                    onPress={() => changeStatus(row, next)}>
                                    <Text style={styles.actionText}>
                                        {t(statusLabelOf(next))}
                                    </Text>
                                </TouchableOpacity>
                            ))}
                    </View>
                </View>
            ); })}
            {hasMore && (
                <TouchableOpacity onPress={loadMore} disabled={loadingMore}
                    testID="applications-load-more" accessibilityRole="button"
                    accessibilityLabel={t("عرض المزيد")} accessibilityState={{ disabled: loadingMore, busy: loadingMore }} style={styles.loadMoreBtn}>
                    <Text style={styles.loadMoreText}>
                        {loadingMore ? t("جاري التحميل...") : t("عرض المزيد")}
                    </Text>
                </TouchableOpacity>
            )}
        </ScrollView>
    );
}

export function CompanyScreen(props) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
    const route = plainCopyOf(field(props, "route"));
    const navigation = field(props, "navigation");
    const employerId = idOf(field(plainCopyOf(field(route, "params")), "employerId"));
    const i18n = plainCopyOf(safeHookValue(useI18n));
    const t = useSafeT();
    const lang = textOf(field(i18n, "lang"), 20);
    const country = textOf(field(safeHookValue(useCountry), "country"), 20);
    const [company, setCompany] = useState(null);
    const [categories, setCategories] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadFailed, setLoadFailed] = useState(false);
    const [reloadKey, setReloadKey] = useState(0);
    const [jobsBusy, setJobsBusy] = useState(false);
    const user = safeUserOf(field(safeHookValue(useAuth), "user"));

    useEffect(() => {
        let active = true;
        setLoading(true); setLoadFailed(false);
        if (!employerId) { setCompany(null); setCategories([]); setLoading(false); return () => { active = false; }; } // empty-id: no fetch
        Promise.allSettled([
            api.get(`/employers/${encodeURIComponent(employerId)}`,
                { params: { country_code: country, limit: 50, offset: 0 } }),
            api.get("/meta/categories",
                { params: { lang, country_code: country } }),
        ]).then((results) => {
            if (!active) return;
            const emp = plainCopyOf(Array.isArray(results) ? results[0] : null);
            const cats = plainCopyOf(Array.isArray(results) ? results[1] : null);
            const empData = field(plainCopyOf(field(emp, "value")), "data");
            const ok = field(emp, "status") === "fulfilled" && empData && typeof empData === "object" && !Array.isArray(empData);
            setLoadFailed(!ok);
            setCompany(ok ? plainCopyOf(empData) : null);
            if (field(cats, "status") === "fulfilled") {
                setCategories(itemsOf(field(plainCopyOf(field(cats, "value")), "data")));
            }
        }).catch(() => { if (active) setLoadFailed(true); })
            .finally(() => { if (active) setLoading(false); });
        return () => { active = false; };
    }, [employerId, country, lang, reloadKey]);

    if (loading) {
        return <View style={styles.center} testID="company-page"><Text style={styles.meta}>{t("جاري التحميل...")}</Text></View>;
    }
    if (!company) {
        return (
            <View style={styles.center} testID={loadFailed
                ? "company-error" : "company-not-found"}>
                <Text style={styles.meta}>
                    {loadFailed ? t("تعذر تحميل البيانات")
                        : t("جهة التوظيف غير موجودة")}
                </Text>
                {loadFailed ? (
                    <TouchableOpacity testID="company-retry"
                        accessibilityRole="button"
                        accessibilityLabel={t("إعادة المحاولة")}
                        onPress={() => setReloadKey((k) => k + 1)}
                        style={styles.contactBtn}>
                        <Text style={styles.contactBtnText}>
                            {t("إعادة المحاولة")}
                        </Text>
                    </TouchableOpacity>
                ) : (
                    <TouchableOpacity testID="company-not-found-cta"
                        accessibilityRole="button"
                        accessibilityLabel={t("وظائف")}
                        onPress={() => navigateOf(navigation,
                            "CategoryListings", { categoryKey: "jobs" })}
                        style={styles.contactBtn}>
                        <Text style={styles.contactBtnText}>{t("وظائف")}</Text>
                    </TouchableOpacity>
                )}
            </View>
        );
    }
    const loadMoreJobs = async () => {
        const current = rowsOf(field(company, "active_jobs"));
        if (jobsBusy || field(company, "jobs_has_more") !== true) return;
        setJobsBusy(true);
        try {
            const { data } = await api.get(
                `/employers/${encodeURIComponent(employerId)}`,
                { params: { country_code: country, limit: 50,
                    offset: current.length } });
            const next = rowsOf(field(plainCopyOf(data), "active_jobs"));
            setCompany((prev) => prev ? {
                ...prev,
                active_jobs_count: field(data, "active_jobs_count"),
                jobs_has_more: field(data, "jobs_has_more") === true,
                active_jobs: [...rowsOf(field(prev, "active_jobs")),
                    ...next.filter((j) => !rowsOf(
                        field(prev, "active_jobs"))
                        .some((x) => idOf(field(x, "id"))
                            === idOf(field(j, "id"))))],
            } : prev);
        } catch (_) { /* button stays for retry */ }
        finally { setJobsBusy(false); }
    };
    const jobsCat = plainCopyOf(rowsOf(categories).find((c) => textOf(field(c, "key"), 50) === "jobs"));
    const sectorLabel = (key) => {
        const wanted = textOf(key, 100);
        const hit = rowsOf(field(jobsCat, "subcategories"))
            .find((s) => textOf(field(s, "key"), 100) === wanted);
        return textOf(field(plainCopyOf(hit), "label"), 200) || wanted;
    };
    const fieldLabel = (fieldKey, value) => {
        const wantedValue = textOf(value, 200);
        const def = plainCopyOf(rowsOf(field(jobsCat, "fields"))
            .find((f) => textOf(field(f, "key"), 100) === fieldKey));
        const hit = plainCopyOf(rowsOf(field(def, "options_detail"))
            .find((o) => textOf(field(o, "key"), 200) === wantedValue));
        return textOf(field(hit, "label"), 200) || textOf(field(hit, "label_ar"), 200) || wantedValue;
    };
    const companyName = textOf(field(company, "name"), 300);
    const avatarUrl = textOf(field(company, "avatar_url"), 2000);
    const activeJobs = rowsOf(field(company, "active_jobs"));
    const companyId = idOf(field(company, "id")) || employerId;

    return (
        <ScrollView style={styles.wrap}
            contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
            <View style={styles.companyCard} testID="company-page">
                <View style={styles.companyHeader}>
                    {avatarUrl
                        ? <Image accessibilityLabel={companyName} source={{ uri: (() => { try { return textOf(thumbUrl(avatarUrl, 200), 2000) || avatarUrl; } catch (_) { return avatarUrl; } })() }} style={styles.companyAvatar} />
                        : <View style={styles.companyAvatarFallback}>
                            <Text style={styles.companyAvatarText}>
                                {(companyName || "U").slice(0, 1)}
                            </Text>
                        </View>}
                    <View style={{ flex: 1 }}>
                        <Text style={styles.companyName}>{companyName}</Text>
                        <Text style={styles.meta}>
                            {[textOf(field(company, "employer_type"), 100)
                                ? fieldLabel("employer_type", field(company, "employer_type")) : null,
                                textOf(field(company, "sector"), 100) ? sectorLabel(field(company, "sector")) : null,
                                textOf(field(company, "company_size"), 100)
                                    ? `${t("حجم الشركة")}: ${fieldLabel("company_size", field(company, "company_size"))}` : null,
                                textOf(field(company, "city"), 200),
                                `${numberTextOf(Math.max(0, Math.floor(finiteOf(field(company, "active_jobs_count"), 0))))} ${t("وظيفة مفتوحة")}`,
                            ].filter(Boolean).join(" · ")}
                        </Text>
                        {!!field(company, "account_verified") && (
                            <Text style={styles.verifiedNote}>
                                {t("حساب موثّق الهوية — لا يعني ضمانًا من المنصة")}
                            </Text>
                        )}
                    </View>
                </View>
                {!!textOf(field(company, "about"), 3000) && (
                    <Text style={styles.coverNote}>{textOf(field(company, "about"), 3000)}</Text>
                )}
                {String(field(user, "id") || "") !== String(companyId) && (
                <TouchableOpacity style={styles.contactBtn} accessibilityRole="button" accessibilityLabel={t("تواصل")} accessibilityState={{ disabled: !companyId }} disabled={!companyId}
                    onPress={() => { if (companyId) navigateOf(navigation, "Chat", { to: companyId }); }}>
                    <Text style={styles.contactBtnText}>{t("تواصل")}</Text>
                </TouchableOpacity>)}
            </View>
            <Text style={styles.sectionTitle}>{t("الوظائف المفتوحة")}</Text>
            {activeJobs.map((job, jobIndex) => (
                <TouchableOpacity key={idOf(field(job, "id")) || `job-${jobIndex}`} style={styles.jobRow} accessibilityRole="button" accessibilityLabel={textOf(field(job, "title"), 300) || t("وظيفة")} accessibilityState={{ disabled: !idOf(field(job, "id")) }} disabled={!idOf(field(job, "id"))}
                    onPress={() => { const jobId = idOf(field(job, "id")); if (jobId) navigateOf(navigation, "ListingDetail", { id: jobId }); }}>
                    <View style={{ flex: 1 }}>
                        <Text style={styles.cardTitle} numberOfLines={1}>{textOf(field(job, "title"), 300)}</Text>
                        <Text style={styles.meta}>
                            {[sectorLabel(field(job, "subcategory")), textOf(field(job, "city"), 200)]
                                .filter(Boolean).join(" · ")}
                        </Text>
                    </View>
                    <PriceDisplay listing={job} />
                </TouchableOpacity>
            ))}
            {field(company, "jobs_has_more") === true && (
                <TouchableOpacity testID="company-jobs-more"
                    accessibilityRole="button"
                    accessibilityLabel={t("عرض المزيد")}
                    accessibilityState={{ disabled: jobsBusy, busy: jobsBusy }}
                    disabled={jobsBusy} onPress={loadMoreJobs}
                    style={styles.loadMoreBtn}>
                    <Text style={styles.loadMoreText}>
                        {jobsBusy ? t("جاري التحميل...")
                            : `${t("عرض المزيد")} (${activeJobs.length} / ${numberTextOf(Math.max(0, Math.floor(finiteOf(field(company, "active_jobs_count"), 0))))})`}
                    </Text>
                </TouchableOpacity>
            )}
            {activeJobs.length === 0 && (
                <View testID="company-jobs-empty">
                    <Text style={styles.empty}>
                        {t("لا وظائف مفتوحة حاليًا في دولتك")}
                    </Text>
                    <TouchableOpacity testID="company-jobs-empty-cta"
                        accessibilityRole="button"
                        accessibilityLabel={t("وظائف")}
                        onPress={() => navigateOf(navigation,
                            "CategoryListings", { categoryKey: "jobs" })}
                        style={styles.loadMoreBtn}>
                        <Text style={styles.loadMoreText}>{t("وظائف")}</Text>
                    </TouchableOpacity>
                </View>
            )}
        </ScrollView>
    );
}

const makeStyles_styles = (palette) => StyleSheet.create({
    wrap: { flex: 1, backgroundColor: themeColors.bg },
    center: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: themeColors.bg },
    tabRow: { flexDirection: "row", gap: 8, marginBottom: 10 },
    tab: { minHeight: 44, justifyContent: "center", borderRadius: 12, paddingHorizontal: 14, paddingVertical: 9, backgroundColor: themeColors.surfaceElevated },
    tabActive: { backgroundColor: themeColors.primary },
    tabText: { color: themeColors.text, fontWeight: "700", fontSize: 14 },
    tabTextActive: { color: palette.onPrimary },
    hint: { color: themeColors.textMuted, fontSize: 12, marginBottom: 12 },
    errorText: { color: palette.danger, fontSize: 12, marginBottom: 10 },
    empty: { color: themeColors.textMuted, textAlign: "center", paddingVertical: 36, fontSize: 14 },
    card: { backgroundColor: themeColors.surfaceElevated, borderRadius: 16, padding: 14, marginBottom: 10 },
    cardHeader: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
    cardTitle: { color: themeColors.text, fontWeight: "700", fontSize: 14 },
    linkText: { color: themeColors.primaryHover, fontSize: 14, marginTop: 2 },
    meta: { color: themeColors.textMuted, fontSize: 12, marginTop: 2 },
    statusChip: { backgroundColor: palette.primaryTintBg, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
    statusText: { color: themeColors.primaryHover, fontWeight: "700", fontSize: 12 },
    coverNote: { color: themeColors.text, fontSize: 14, marginTop: 10, lineHeight: 20 },
    qaBox: { backgroundColor: themeColors.surface, borderRadius: 12, padding: 10, marginTop: 8 },
    qaQ: { color: themeColors.text, fontWeight: "700", fontSize: 12 },
    actionRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 12 },
    actionBtn: { minHeight: 44, justifyContent: "center", backgroundColor: themeColors.surface, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 },
    actionText: { color: themeColors.text, fontWeight: "700", fontSize: 12 },
    companyCard: { backgroundColor: themeColors.surfaceElevated, borderRadius: 20, padding: 16, marginBottom: 8 },
    companyHeader: { flexDirection: "row", alignItems: "center", gap: 12 },
    companyAvatar: { width: 64, height: 64, borderRadius: 18 },
    companyAvatarFallback: { width: 64, height: 64, borderRadius: 18, backgroundColor: themeColors.primary, alignItems: "center", justifyContent: "center" },
    companyAvatarText: { color: palette.onPrimary, fontWeight: "900", fontSize: 26 },
    companyName: { color: themeColors.text, fontWeight: "900", fontSize: 20 },
    verifiedNote: { color: themeColors.primaryText, fontWeight: "700", fontSize: 12, marginTop: 4 },
    contactBtn: { backgroundColor: themeColors.primary, borderRadius: 14, paddingVertical: 12, alignItems: "center", marginTop: 14 },
    contactBtnText: { color: palette.onPrimary, fontWeight: "700", fontSize: 14 },
    sectionTitle: { color: themeColors.text, fontWeight: "900", fontSize: 16, marginTop: 14, marginBottom: 10 },
    loadMoreBtn: { backgroundColor: themeColors.surfaceElevated, borderRadius: 14, paddingVertical: 12, alignItems: "center", marginTop: 4 },
    loadMoreText: { color: themeColors.text, fontWeight: "700", fontSize: 14 },
    jobRow: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: themeColors.surfaceElevated, borderRadius: 16, padding: 14, marginBottom: 8 },
});
