// Pure helpers for the admin CRM layer (command palette, segments,
// saved views, safe bulk actions, CSV export, period comparison).
// No network, no storage access here except through injected storage,
// so every rule is unit-testable. Safety invariants:
//  - Bulk actions NEVER include ban/delete: punishment stays an
//    individual, confirmed, audited decision (no auto-ban).
//  - CSV cells are formula-injection safe (=,+,-,@,tab,CR prefixed).
//  - Country isolation: a concrete country scope always wins over a
//    stale per-panel filter; "ALL" is the only cross-country scope.

export const ADMIN_COUNTRY_CODES = Object.freeze(["ALL", "SA", "AE", "KW", "QA", "BH", "OM", "EG"]);

// Malformed-input hardening (2026-12-23): admin rows/filters come from
// the network and storage, so every helper bounds its scan, never
// throws on a throwing getter/toString, and strips bidi/control text
// before it reaches the DOM, CSV, or storage. Healthy inputs unchanged.
const BAD_TEXT = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g;
function safeText(v, max) {
  try {
    if (typeof v === "string") return v.slice(0, max);
    if (typeof v === "number" && Number.isFinite(v)) return String(v).slice(0, max);
    return "";
  } catch { return ""; }
}
function clampMax(max, fallback, ceiling) {
  return Number.isSafeInteger(max) && max >= 0 ? Math.min(max, ceiling) : fallback;
}
function safeNum(v) {
  try {
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
    return Number.isFinite(n) ? n : 0;
  } catch { return 0; }
}
function boundedRows(rows, ceiling) {
  return Array.isArray(rows) ? rows.slice(0, ceiling) : [];
}

export function safeCountryScope(v) {
  const s = typeof v === "string" ? v.slice(0, 16).trim().toUpperCase() : "";
  return ADMIN_COUNTRY_CODES.includes(s) ? s : "ALL";
}

// Arabic-aware search normalization: strip diacritics/tatweel, unify
// alef/ya/ta-marbuta variants so "الإعلانات" matches "اعلانات". // i18n-data: label key, translated at render via tr()
export function normalizeAdminSearch(v) {
  return safeText(v, 500)
    .replace(/[ً-ٰٟـ]/g, "") // i18n-data: label key, translated at render via tr()
    .replace(/[إأآا]/g, "ا") // i18n-data: label key, translated at render via tr()
    .replace(/ى/g, "ي") // i18n-data: label key, translated at render via tr()
    .replace(/ة/g, "ه") // i18n-data: label key, translated at render via tr()
    .replace(/ؤ/g, "و") // i18n-data: label key, translated at render via tr()
    .replace(/ئ/g, "ي") // i18n-data: label key, translated at render via tr()
    .replace(/(^|\s)ال(?=\S{2,})/g, "$1") // i18n-data: definite-article strip so tab search matches with/without it
    .toLowerCase()
    .trim()
    .slice(0, 120);
}

export function filterAdminTabs(tabs, query) {
  const q = normalizeAdminSearch(query);
  const list = boundedRows(tabs, 200).filter((t) => {
    try { return t && typeof t.key === "string" && t.key.length <= 80; } catch { return false; }
  });
  if (!q) return list;
  return list.filter((t) => {
    try {
      return normalizeAdminSearch(t.label).includes(q) ||
        normalizeAdminSearch(t.key.replace(/_/g, " ")).includes(q) ||
        normalizeAdminSearch(t.keywords || "").includes(q);
    } catch { return false; }
  });
}

// Favorites + recents are key lists, bounded and de-duplicated.
const KEY_RE = /^[a-z0-9_]{1,40}$/;
export function toggleFavorite(favorites, key, max = 12) {
  const cap = clampMax(max, 12, 50);
  const list = boundedRows(favorites, 200).filter((k) => typeof k === "string" && KEY_RE.test(k));
  if (typeof key !== "string" || !KEY_RE.test(key)) return list.slice(0, cap);
  return (list.includes(key) ? list.filter((k) => k !== key) : [key, ...list]).slice(0, cap);
}

export function pushRecent(recents, key, max = 6) {
  const cap = clampMax(max, 6, 50);
  const list = boundedRows(recents, 200).filter((k) => typeof k === "string" && KEY_RE.test(k) && k !== key);
  return (typeof key === "string" && KEY_RE.test(key) ? [key, ...list] : list).slice(0, cap);
}

export function readKeyList(storage, name, max = 12) {
  try {
    const raw = storage && storage.getItem(name);
    if (typeof raw !== "string" || raw.length > 8192) return [];
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? [...new Set(parsed.slice(0, 200).filter((k) => typeof k === "string" && KEY_RE.test(k)))].slice(0, clampMax(max, 12, 50))
      : [];
  } catch { return []; }
}

export function writeKeyList(storage, name, list) {
  try {
    if (storage) storage.setItem(name, JSON.stringify(
      boundedRows(list, 200).filter((k) => typeof k === "string" && KEY_RE.test(k)).slice(0, 12)));
  } catch { /* private mode */ }
}

// CRM segments over the already-loaded (country-scoped) user rows.
// Segments are review queues only — selecting one never mutates anyone.
export const USER_SEGMENTS = Object.freeze([
  { key: "all", label: "الكل" }, // i18n-data: label key, translated at render via tr()
  { key: "verified", label: "موثّقون" }, // i18n-data: label key, translated at render via tr()
  { key: "unverified", label: "غير موثّقين" }, // i18n-data: label key, translated at render via tr()
  { key: "banned", label: "محظورون" }, // i18n-data: label key, translated at render via tr()
  { key: "active", label: "نشطون غير محظورين" }, // i18n-data: label key, translated at render via tr()
].map((s) => Object.freeze(s)));

export function applyUserSegment(users, segment) {
  const rows = boundedRows(users, 5000);
  switch (segment) {
    case "verified": return rows.filter((u) => u && u.verified && !u.banned);
    case "unverified": return rows.filter((u) => u && !u.verified && !u.banned);
    case "banned": return rows.filter((u) => u && u.banned);
    case "active": return rows.filter((u) => u && !u.banned);
    default: return rows;
  }
}

export function segmentCounts(users) {
  const out = {};
  for (const s of USER_SEGMENTS) out[s.key] = applyUserSegment(users, s.key).length;
  return out;
}

// Saved views: named filter snapshots, bounded, plain-data only.
export function sanitizeSavedViews(value, max = 10) {
  const cap = clampMax(max, 10, 50);
  if (!Array.isArray(value)) return [];
  const seen = new Set(); const out = [];
  for (const v of value.slice(0, 50)) {
    if (!v || typeof v !== "object" || Array.isArray(v)) continue;
    const name = safeText(v.name, 200).replace(BAD_TEXT, "").trim().slice(0, 60);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const f = v.filters && typeof v.filters === "object" && !Array.isArray(v.filters) ? v.filters : {};
    out.push({
      name,
      filters: {
        q: safeText(f.q, 100).replace(BAD_TEXT, ""),
        country_code: /^[A-Z]{2}$/.test(safeText(f.country_code, 8).toUpperCase()) ? safeText(f.country_code, 8).toUpperCase() : "",
        banned: ["true", "false"].includes(f.banned) ? f.banned : "",
        verified: ["true", "false"].includes(f.verified) ? f.verified : "",
        segment: USER_SEGMENTS.some((s) => s.key === f.segment) ? f.segment : "all",
      },
    });
    if (out.length >= cap) break;
  }
  return out;
}

// Safe bulk: only reversible, non-punitive actions, hard cap, and the
// caller must show a preview + explicit confirm before executing.
export const BULK_ACTIONS = Object.freeze(["verify", "unban"]);
export const BULK_MAX = 50;

export function planBulkAction(action, selectedIds, users) {
  if (!BULK_ACTIONS.includes(action)) return { ok: false, reason: "action_not_allowed_for_bulk", ids: [] };
  const byId = new Map(boundedRows(users, 5000)
    .filter((u) => { try { return u && typeof u.id === "string" && u.id.length <= 128; } catch { return false; } })
    .map((u) => [u.id, u]));
  const ids = [...new Set(boundedRows(selectedIds, 5000).filter((id) => typeof id === "string" && id.length <= 128 && byId.has(id)))]
    .filter((id) => {
      const u = byId.get(id);
      return action === "verify" ? !u.verified && !u.banned : u.banned;
    });
  if (!ids.length) return { ok: false, reason: "no_eligible_rows", ids: [] };
  if (ids.length > BULK_MAX) return { ok: false, reason: "over_cap", ids: ids.slice(0, BULK_MAX), cap: BULK_MAX };
  return { ok: true, reason: "", ids };
}

// Formula-injection-safe CSV.
export function csvCell(v) {
  let s = safeText(v, 500).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "");
  // Leading spaces do not neutralise a formula in Excel/Sheets.
  if (/^[ \t]*[=+\-@|%]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(headers, rows) {
  const head = boundedRows(headers, 64).map(csvCell).join(",");
  const body = boundedRows(rows, 5000)
    .map((r) => boundedRows(r, 64).map(csvCell).join(",")).join("\r\n");
  return `﻿${head}\r\n${body}${body ? "\r\n" : ""}`;
}

export function downloadCsv(filename, csv) {
  const name = String(filename || "admin-export.csv").replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 80);
  const blob = new Blob([String(csv || "")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name.endsWith(".csv") ? name : `${name}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Period comparison: current vs previous equal-length window.
export function compareValues(current, previous) {
  const c = safeNum(current);
  const p = safeNum(previous);
  const delta = c - p;
  const pct = p === 0 ? (c === 0 ? 0 : null) : Math.round((delta / Math.abs(p)) * 1000) / 10;
  return { current: c, previous: p, delta, pct, direction: delta > 0 ? "up" : delta < 0 ? "down" : "flat" };
}

// Split a daily series into previous/current halves for comparison.
export function compareDailySeries(daily) {
  const rows = boundedRows(daily, 366)
    .filter((d) => { try { return d && Number.isFinite(safeNum(d.events)) && safeText(d.events, 32) !== ""; } catch { return false; } })
    .map((d) => ({ date: safeText(d.date, 32), events: Math.max(0, safeNum(d.events)) }));
  if (rows.length < 2) return null;
  const half = Math.floor(rows.length / 2);
  const prev = rows.slice(0, half).reduce((s, d) => s + d.events, 0);
  const cur = rows.slice(rows.length - half).reduce((s, d) => s + d.events, 0);
  return { ...compareValues(cur, prev), days: half };
}

// Audit log filtering/summary (client-side over the loaded page).
export function filterAuditLogs(logs, query) {
  const q = normalizeAdminSearch(query);
  const rows = boundedRows(logs, 5000);
  if (!q) return rows;
  return rows.filter((l) => {
    try {
      return l && [l.action, l.admin_id, l.target_id]
        .some((f) => normalizeAdminSearch(f).includes(q));
    } catch { return false; }
  });
}

export function auditSummary(logs) {
  const counts = new Map();
  for (const l of boundedRows(logs, 5000)) {
    let a = "";
    try { a = l && typeof l.action === "string" ? l.action.replace(BAD_TEXT, "").slice(0, 120) : ""; } catch { a = ""; }
    if (a) counts.set(a, (counts.get(a) || 0) + 1);
  }
  return [...counts.entries()].map(([action, count]) => ({ action, count }))
    .sort((a, b) => b.count - a.count).slice(0, 12);
}

// Review flags for the CRM 360 drawer. Flags only queue human review;
// nothing here bans, hides, or penalizes automatically.
export function userReviewFlags(stats, user) {
  const s = stats && typeof stats === "object" ? stats : {};
  const flags = [];
  const reports = Math.max(0, safeNum(s.reports_against));
  if (reports >= 3) flags.push({ key: "reports", label: "بلاغات متعددة ضدّه — مراجعة بشرية", level: "high" }); // i18n-data: label key, translated at render via tr()
  else if (reports >= 1) flags.push({ key: "reports", label: "يوجد بلاغ ضدّه", level: "medium" }); // i18n-data: label key, translated at render via tr()
  if (user && user.banned) flags.push({ key: "banned", label: "الحساب محظور حاليًا", level: "high" }); // i18n-data: label key, translated at render via tr()
  if (user && !user.verified && Math.max(0, safeNum(s.listings_total)) >= 10) {
    flags.push({ key: "unverified_active", label: "نشط بإعلانات كثيرة دون توثيق", level: "medium" }); // i18n-data: label key, translated at render via tr()
  }
  if (Math.max(0, safeNum(s.listings_total)) === 0 && Math.max(0, safeNum(s.offers_sent)) === 0) {
    flags.push({ key: "dormant", label: "حساب خامل (لا إعلانات ولا عروض)", level: "low" }); // i18n-data: label key, translated at render via tr()
  }
  return flags;
}

// Current enforced permission model (S07 RBAC): admin = full console;
// moderator = listings/reports/listing-questions in their own country
// only (workers MODERATOR_PREFIXES + country pinning); user = none.
export const PERMISSION_MATRIX = Object.freeze([
  { capability: "لوحة الإدارة كاملة (كل الأقسام)", admin: true, moderator: false, user: false }, // i18n-data: label key, translated at render via tr()
  { capability: "إشراف الإعلانات والأسئلة والبلاغات في دولته فقط", admin: true, moderator: true, user: false }, // i18n-data: label key, translated at render via tr()
  { capability: "حظر/توثيق المستخدمين", admin: true, moderator: false, user: false }, // i18n-data: label key, translated at render via tr()
  { capability: "منح/إزالة صلاحية أدمن", admin: true, moderator: false, user: false }, // i18n-data: label key, translated at render via tr()
  { capability: "تحكمات الموقع وأعلام الميزات", admin: true, moderator: false, user: false }, // i18n-data: label key, translated at render via tr()
  { capability: "سجلات إجراءات الإدارة", admin: true, moderator: false, user: false }, // i18n-data: label key, translated at render via tr()
  { capability: "نشر إعلان والتواصل المباشر", admin: true, moderator: true, user: true }, // i18n-data: label key, translated at render via tr()
].map((r) => Object.freeze(r)));
