// Mobile admin parity index (audit gap: 8 stat cards on mobile vs
// 35 tabs on web). This mirrors the web AdminPage tab keys/labels so
// every section is at least discoverable on mobile. Sections with a
// real mobile surface carry `route` (or `inScreen` for panels already
// rendered in AdminDashboardScreen); the rest are honestly marked
// webOnly instead of pretending parity that does not exist yet.
// Keep keys in sync with frontend/src/pages/AdminPage.js tabs.

export const ADMIN_SECTIONS = Object.freeze([
  { key: "overview", label: "نظرة عامة", inScreen: "stats" }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "stats", label: "الإحصائيات", inScreen: "stats" }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "analytics", label: "تحليلات CRM", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "visitors", label: "الزوار المباشرون", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "referrals", label: "الإحالات والنمو", route: "ReferralLeaderboard" }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "economy", label: "الاقتصاد والترويج", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "moderation", label: "مراجعة الإعلانات", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "appeals", label: "استئنافات الرفض", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "licences", label: "مراجعة توثيق التراخيص", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "kyc", label: "مراجعة توثيق الهوية", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "seriousness", label: "اعتراضات الجدية", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "questions", label: "مراجعة الأسئلة والأجوبة", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "banned_words", label: "الكلمات المحظورة", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "listings", label: "جميع الإعلانات", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "lifecycle", label: "عمر وتنظيف الإعلانات", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "data_integrity", label: "سلامة البيانات", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "users", label: "المستخدمون", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "team", label: "الفريق والصلاحيات", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "controls", label: "تحكمات الموقع", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "reports", label: "البلاغات", route: "MyReports" }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "insights", label: "تقارير السوق", route: "MarketReport" }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "reports_center", label: "مركز التقارير", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "finance", label: "المالية", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "seo", label: "SEO", webOnly: true },
  { key: "monitoring", label: "المراقبة والتنبيهات", inScreen: "monitoring" }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "notifications", label: "الإشعارات", route: "Notifications" }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "fraud", label: "كشف الاحتيال", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "ads", label: "الإعلانات", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "geo", label: "المدن والأحياء", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "logs", label: "سجلات الأدمن", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "theme", label: "الهوية البصرية", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "buy_requests", label: "طلبات الشراء", route: "BuyRequests" }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "support", label: "تذاكر الدعم", route: "Support" }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "ai", label: "مزودو الذكاء الاصطناعي", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
  { key: "ops", label: "أعلام الميزات وتنظيف الوسائط", webOnly: true }, // i18n-data: t() key, translated at render (AdminDashboardScreen t(sec.label))
]);

// The array was frozen but its rows were not: one caller mutating a
// row (route/label/webOnly) rewrote the parity index for every screen.
ADMIN_SECTIONS.forEach((section) => Object.freeze(section));

const MAX_SECTIONS_SCAN = 10000;
const fieldOf = (obj, key) => {
  try { return obj !== null && typeof obj === "object" ? obj[key] : undefined; }
  catch (_) { return undefined; }
};
// A route/panel name is a short string; a truthy bool/object/number
// (or a throwing getter) is not a mobile surface and must not inflate
// the parity count.
const surfaceOf = (section) => {
  for (const key of ["route", "inScreen"]) {
    const value = fieldOf(section, key);
    if (typeof value === "string" && value.length > 0 && value.length <= 128) {
      return value;
    }
  }
  return null;
};
const rowsOf = (sections) => (Array.isArray(sections)
  ? sections.slice(0, MAX_SECTIONS_SCAN) : []);

export function adminSectionOf(key) {
  if (typeof key !== "string" || key.length === 0 || key.length > 64) return null;
  return ADMIN_SECTIONS.find((section) => fieldOf(section, "key") === key) || null;
}

export const ADMIN_SECTION_KEYS = Object.freeze(
  ADMIN_SECTIONS.map((section) => section.key),
);

export function adminParitySummary(sections = ADMIN_SECTIONS) {
  const list = rowsOf(sections);
  let mobile = 0;
  for (const section of list) {
    if (section !== null && typeof section === "object" && !Array.isArray(section)
        && surfaceOf(section) !== null) {
      mobile += 1;
    }
  }
  return Object.freeze({ total: list.length, mobile, webOnly: list.length - mobile });
}
