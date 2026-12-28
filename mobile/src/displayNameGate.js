// Pure helpers for the new-user display-name onboarding gate and for
// seller-facing listing moderation labels. No imports: unit-testable
// in plain Node and reusable verbatim on mobile.
//
// Why: email-OTP signup creates the account with display_name = ''
// (workers/src/auth-routes.ts) and social signup does the same when
// the provider returns no name (workers/src/phase1-routes.ts,
// plan.profile.name ?? ''; Apple sends the name only on first auth).
// Nothing in web or mobile ever asked for the name afterwards, and
// there is no edit-name UI anywhere, so those users stay nameless
// forever: blank profile header, chat partner shown as "محادثة"/"U", // i18n-data: Arabic i18n key, translated via tr() at call site
// empty caller_name on voice/video calls, blank seller name on
// listings. PUT /auth/me { name } already exists server-side
// (handleUpdateProfile, 1..80 visible chars), so this is UI-only.

const INVISIBLE_RE = /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;

/** True when a logged-in user still has no usable display name. */
export function needsDisplayName(user) {
  if (!user || typeof user !== "object" || Array.isArray(user)) return false;
  const raw = typeof user.name === "string" && user.name.trim()
    ? user.name
    : (typeof user.display_name === "string" ? user.display_name : "");
  return raw.trim().length === 0;
}

/**
 * Validate a typed name the same way the server does
 * (visible text, <= 80 code points, no control/bidi characters).
 * Returns { ok: true, name } or { ok: false, error: <arabic key> }.
 */
export function validateDisplayName(input) {
  const name = typeof input === "string" ? input.trim().replace(/\s+/g, " ") : "";
  if (!name) return { ok: false, error: "أدخل اسمك كما سيظهر للبائعين والمشترين" }; // i18n-data: Arabic i18n key, translated via tr() at call site
  if ([...name].length > 80) return { ok: false, error: "الاسم طويل جدًا (80 حرفًا كحد أقصى)" }; // i18n-data: Arabic i18n key, translated via tr() at call site
  if (INVISIBLE_RE.test(name)) return { ok: false, error: "الاسم يحتوي على أحرف غير مسموحة" }; // i18n-data: Arabic i18n key, translated via tr() at call site
  return { ok: true, name };
}

// Seller-facing moderation/status labels. The listings API never
// sends status_label (only jobs sends status_label_ar), so the old
// `status_label || tr("قيد المراجعة")` fallback labelled rejected,
// hidden, draft, paused and expired listings as "under review" on
// both web (ProfilePage) and mobile (OtherScreens) — a rejected
// seller was told to keep waiting instead of fixing/appealing.
export const LISTING_STATUS_LABELS_AR = {
  draft: "مسودة", // i18n-data: Arabic i18n key, translated via tr() at call site
  pending_review: "قيد المراجعة", // i18n-data: Arabic i18n key, translated via tr() at call site
  active: "نشط", // i18n-data: Arabic i18n key, translated via tr() at call site
  paused: "متوقف مؤقتًا", // i18n-data: Arabic i18n key, translated via tr() at call site
  sold: "مباع", // i18n-data: Arabic i18n key, translated via tr() at call site
  expired: "منتهي", // i18n-data: Arabic i18n key, translated via tr() at call site
  hidden: "مخفي", // i18n-data: Arabic i18n key, translated via tr() at call site
  rejected: "مرفوض", // i18n-data: Arabic i18n key, translated via tr() at call site
};

export function listingStatusLabelAr(status, serverLabel) {
  if (typeof serverLabel === "string" && serverLabel.trim()) return serverLabel.trim();
  return LISTING_STATUS_LABELS_AR[status] || "قيد المراجعة"; // i18n-data: Arabic i18n key, translated via tr() at call site
}

/** Tone bucket for the status pill: positive / negative / neutral. */
export function listingStatusTone(status) {
  if (status === "active") return "positive";
  if (status === "rejected" || status === "hidden") return "negative";
  if (status === "sold") return "info";
  return "neutral";
}
