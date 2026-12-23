// Mobile admin parity index (audit gap: 8 stat cards on mobile vs
// 35 tabs on web). This mirrors the web AdminPage tab keys/labels so
// every section is at least discoverable on mobile. Sections with a
// real mobile surface carry `route` (or `inScreen` for panels already
// rendered in AdminDashboardScreen); the rest are honestly marked
// webOnly instead of pretending parity that does not exist yet.
// Keep keys in sync with frontend/src/pages/AdminPage.js tabs.

export const ADMIN_SECTIONS = Object.freeze([
  { key: "overview", label: "نظرة عامة", inScreen: "stats" },
  { key: "stats", label: "الإحصائيات", inScreen: "stats" },
  { key: "analytics", label: "تحليلات CRM", webOnly: true },
  { key: "visitors", label: "الزوار المباشرون", webOnly: true },
  { key: "referrals", label: "الإحالات والنمو", route: "ReferralLeaderboard" },
  { key: "economy", label: "الاقتصاد والترويج", webOnly: true },
  { key: "moderation", label: "مراجعة الإعلانات", webOnly: true },
  { key: "appeals", label: "استئنافات الرفض", webOnly: true },
  { key: "licences", label: "مراجعة توثيق التراخيص", webOnly: true },
  { key: "kyc", label: "مراجعة توثيق الهوية", webOnly: true },
  { key: "seriousness", label: "اعتراضات الجدية", webOnly: true },
  { key: "questions", label: "مراجعة الأسئلة والأجوبة", webOnly: true },
  { key: "banned_words", label: "الكلمات المحظورة", webOnly: true },
  { key: "listings", label: "جميع الإعلانات", webOnly: true },
  { key: "lifecycle", label: "عمر وتنظيف الإعلانات", webOnly: true },
  { key: "data_integrity", label: "سلامة البيانات", webOnly: true },
  { key: "users", label: "المستخدمون", webOnly: true },
  { key: "team", label: "الفريق والصلاحيات", webOnly: true },
  { key: "controls", label: "تحكمات الموقع", webOnly: true },
  { key: "reports", label: "البلاغات", route: "MyReports" },
  { key: "insights", label: "تقارير السوق", route: "MarketReport" },
  { key: "reports_center", label: "مركز التقارير", webOnly: true },
  { key: "finance", label: "المالية", webOnly: true },
  { key: "seo", label: "SEO", webOnly: true },
  { key: "monitoring", label: "المراقبة والتنبيهات", inScreen: "monitoring" },
  { key: "notifications", label: "الإشعارات", route: "Notifications" },
  { key: "fraud", label: "كشف الاحتيال", webOnly: true },
  { key: "ads", label: "الإعلانات", webOnly: true },
  { key: "geo", label: "المدن والأحياء", webOnly: true },
  { key: "logs", label: "سجلات الأدمن", webOnly: true },
  { key: "theme", label: "الهوية البصرية", webOnly: true },
  { key: "buy_requests", label: "طلبات الشراء", route: "BuyRequests" },
  { key: "support", label: "تذاكر الدعم", route: "Support" },
  { key: "ai", label: "مزودو الذكاء الاصطناعي", webOnly: true },
  { key: "ops", label: "أعلام الميزات وتنظيف الوسائط", webOnly: true },
]);

export function adminParitySummary(sections = ADMIN_SECTIONS) {
  const list = Array.isArray(sections) ? sections : [];
  const mobile = list.filter((s) => s && (s.route || s.inScreen)).length;
  return { total: list.length, mobile, webOnly: list.length - mobile };
}
