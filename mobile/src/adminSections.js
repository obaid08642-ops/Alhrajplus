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
// A route/panel name is a short identifier string; a truthy
// bool/object/number, a padded/whitespace/control-bearing string
// (or a throwing getter) is not a mobile surface and must not
// inflate the parity count. A row explicitly marked webOnly has
// no mobile surface even if a stale route field rides along.
const surfaceOf = (section) => {
  if (fieldOf(section, "webOnly") === true) return null;
  for (const key of ["route", "inScreen"]) {
    const value = fieldOf(section, key);
    if (typeof value === "string" && value.length > 0 && value.length <= 128
        && !/[\s\u0000-\u001f\u007f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(value)) {
      return value;
    }
  }
  return null;
};
// Array.isArray itself throws on a revoked proxy, and slice() on a
// getter-bombed array can throw too: malformed input is no rows,
// never a crash in the admin dashboard.
const rowsOf = (sections) => {
  try {
    return Array.isArray(sections) ? sections.slice(0, MAX_SECTIONS_SCAN) : [];
  } catch (_) { return []; }
};
const isRow = (section) => {
  try {
    return section !== null && typeof section === "object"
      && !Array.isArray(section);
  } catch (_) { return false; }
};

export function adminSectionOf(key) {
  if (typeof key !== "string" || key.length === 0 || key.length > 64) return null;
  return ADMIN_SECTIONS.find((section) => fieldOf(section, "key") === key) || null;
}

export const ADMIN_SECTION_KEYS = Object.freeze(
  ADMIN_SECTIONS.map((section) => section.key),
);

export function adminParitySummary(sections = ADMIN_SECTIONS) {
  // Only real, uniquely-keyed section rows count: junk rows used to
  // inflate `total`/`webOnly`, and a duplicated key counted twice,
  // so the parity numbers could claim surfaces that do not exist.
  const seen = new Set();
  let total = 0;
  let mobile = 0;
  for (const section of rowsOf(sections)) {
    if (!isRow(section)) continue;
    const key = fieldOf(section, "key");
    if (typeof key !== "string" || key.length === 0 || key.length > 64
        || /[\s\u0000-\u001f\u007f]/.test(key) || seen.has(key)) continue;
    seen.add(key);
    total += 1;
    if (surfaceOf(section) !== null) mobile += 1;
  }
  return Object.freeze({ total, mobile, webOnly: total - mobile });
}
