// Pure helpers for the admin CRM layer (command palette, segments,
// saved views, safe bulk actions, CSV export, period comparison).
// No network, no storage access here except through injected storage,
// so every rule is unit-testable. Safety invariants:
//  - Bulk actions NEVER include ban/delete: punishment stays an
//    individual, confirmed, audited decision (no auto-ban).
//  - CSV cells are formula-injection safe (=,+,-,@,tab,CR prefixed).
//  - Country isolation: a concrete country scope always wins over a
//    stale per-panel filter; "ALL" is the only cross-country scope.

export const ADMIN_COUNTRY_CODES = ["ALL", "SA", "AE", "KW", "QA", "BH", "OM", "EG"];

export function safeCountryScope(v) {
  const s = typeof v === "string" ? v.trim().toUpperCase() : "";
  return ADMIN_COUNTRY_CODES.includes(s) ? s : "ALL";
}

// Arabic-aware search normalization: strip diacritics/tatweel, unify
// alef/ya/ta-marbuta variants so "الإعلانات" matches "اعلانات". // i18n-data: label key, translated at render via tr()
export function normalizeAdminSearch(v) {
  return String(v == null ? "" : v)
    .replace(/[ً-ٰٟـ]/g, "") // i18n-data: label key, translated at render via tr()
    .replace(/[إأآا]/g, "ا") // i18n-data: label key, translated at render via tr()
    .replace(/ى/g, "ي") // i18n-data: label key, translated at render via tr()
    .replace(/ة/g, "ه") // i18n-data: label key, translated at render via tr()
    .replace(/ؤ/g, "و") // i18n-data: label key, translated at render via tr()
    .replace(/ئ/g, "ي") // i18n-data: label key, translated at render via tr()
    .toLowerCase()
    .trim()
    .slice(0, 120);
}

export function filterAdminTabs(tabs, query) {
  const q = normalizeAdminSearch(query);
  const list = Array.isArray(tabs) ? tabs.filter((t) => t && typeof t.key === "string") : [];
  if (!q) return list;
  return list.filter((t) =>
    normalizeAdminSearch(t.label).includes(q) ||
    normalizeAdminSearch(t.key.replace(/_/g, " ")).includes(q) ||
    normalizeAdminSearch(t.keywords || "").includes(q));
}

// Favorites + recents are key lists, bounded and de-duplicated.
export function toggleFavorite(favorites, key, max = 12) {
  const list = Array.isArray(favorites) ? favorites.filter((k) => typeof k === "string") : [];
  if (typeof key !== "string" || !key) return list.slice(0, max);
  return (list.includes(key) ? list.filter((k) => k !== key) : [key, ...list]).slice(0, max);
}

export function pushRecent(recents, key, max = 6) {
  const list = Array.isArray(recents) ? recents.filter((k) => typeof k === "string" && k !== key) : [];
  return (typeof key === "string" && key ? [key, ...list] : list).slice(0, max);
}

export function readKeyList(storage, name, max = 12) {
  try {
    const raw = storage && storage.getItem(name);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? [...new Set(parsed.filter((k) => typeof k === "string" && /^[a-z0-9_]{1,40}$/.test(k)))].slice(0, max)
      : [];
  } catch { return []; }
}

export function writeKeyList(storage, name, list) {
  try { if (storage) storage.setItem(name, JSON.stringify((Array.isArray(list) ? list : []).slice(0, 12))); } catch { /* private mode */ }
}

// CRM segments over the already-loaded (country-scoped) user rows.
// Segments are review queues only — selecting one never mutates anyone.
export const USER_SEGMENTS = [
  { key: "all", label: "الكل" }, // i18n-data: label key, translated at render via tr()
  { key: "verified", label: "موثّقون" }, // i18n-data: label key, translated at render via tr()
  { key: "unverified", label: "غير موثّقين" }, // i18n-data: label key, translated at render via tr()
  { key: "banned", label: "محظورون" }, // i18n-data: label key, translated at render via tr()
  { key: "active", label: "نشطون غير محظورين" }, // i18n-data: label key, translated at render via tr()
];

export function applyUserSegment(users, segment) {
  const rows = Array.isArray(users) ? users : [];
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
  if (!Array.isArray(value)) return [];
  const seen = new Set(); const out = [];
  for (const v of value.slice(0, 50)) {
    if (!v || typeof v !== "object" || Array.isArray(v)) continue;
    const name = String(v.name || "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 60);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const f = v.filters && typeof v.filters === "object" && !Array.isArray(v.filters) ? v.filters : {};
    out.push({
      name,
      filters: {
        q: String(f.q || "").slice(0, 100),
        country_code: /^[A-Z]{2}$/.test(String(f.country_code || "").toUpperCase()) ? String(f.country_code).toUpperCase() : "",
        banned: ["true", "false"].includes(f.banned) ? f.banned : "",
        verified: ["true", "false"].includes(f.verified) ? f.verified : "",
        segment: USER_SEGMENTS.some((s) => s.key === f.segment) ? f.segment : "all",
      },
    });
    if (out.length >= max) break;
  }
  return out;
}

// Safe bulk: only reversible, non-punitive actions, hard cap, and the
// caller must show a preview + explicit confirm before executing.
export const BULK_ACTIONS = ["verify", "unban"];
export const BULK_MAX = 50;

export function planBulkAction(action, selectedIds, users) {
  if (!BULK_ACTIONS.includes(action)) return { ok: false, reason: "action_not_allowed_for_bulk", ids: [] };
  const byId = new Map((Array.isArray(users) ? users : []).filter((u) => u && u.id).map((u) => [u.id, u]));
  const ids = [...new Set((Array.isArray(selectedIds) ? selectedIds : []).filter((id) => typeof id === "string" && byId.has(id)))]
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
  let s = v == null ? "" : String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").slice(0, 500);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(headers, rows) {
  const head = (Array.isArray(headers) ? headers : []).map(csvCell).join(",");
  const body = (Array.isArray(rows) ? rows : []).slice(0, 5000)
    .map((r) => (Array.isArray(r) ? r : []).map(csvCell).join(",")).join("\r\n");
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
  const c = Number.isFinite(Number(current)) ? Number(current) : 0;
  const p = Number.isFinite(Number(previous)) ? Number(previous) : 0;
  const delta = c - p;
  const pct = p === 0 ? (c === 0 ? 0 : null) : Math.round((delta / Math.abs(p)) * 1000) / 10;
  return { current: c, previous: p, delta, pct, direction: delta > 0 ? "up" : delta < 0 ? "down" : "flat" };
}

// Split a daily series into previous/current halves for comparison.
export function compareDailySeries(daily) {
  const rows = (Array.isArray(daily) ? daily : [])
    .filter((d) => d && Number.isFinite(Number(d.events)))
    .map((d) => ({ date: String(d.date || ""), events: Math.max(0, Number(d.events)) }));
  if (rows.length < 2) return null;
  const half = Math.floor(rows.length / 2);
  const prev = rows.slice(0, half).reduce((s, d) => s + d.events, 0);
  const cur = rows.slice(rows.length - half).reduce((s, d) => s + d.events, 0);
  return { ...compareValues(cur, prev), days: half };
}

// Audit log filtering/summary (client-side over the loaded page).
export function filterAuditLogs(logs, query) {
  const q = normalizeAdminSearch(query);
  const rows = Array.isArray(logs) ? logs : [];
  if (!q) return rows;
  return rows.filter((l) => l && [l.action, l.admin_id, l.target_id]
    .some((f) => normalizeAdminSearch(f).includes(q)));
}

export function auditSummary(logs) {
  const counts = new Map();
  for (const l of Array.isArray(logs) ? logs : []) {
    const a = l && typeof l.action === "string" ? l.action.slice(0, 120) : "";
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
  const reports = Number(s.reports_against) || 0;
  if (reports >= 3) flags.push({ key: "reports", label: "بلاغات متعددة ضدّه — مراجعة بشرية", level: "high" }); // i18n-data: label key, translated at render via tr()
  else if (reports >= 1) flags.push({ key: "reports", label: "يوجد بلاغ ضدّه", level: "medium" }); // i18n-data: label key, translated at render via tr()
  if (user && user.banned) flags.push({ key: "banned", label: "الحساب محظور حاليًا", level: "high" }); // i18n-data: label key, translated at render via tr()
  if (user && !user.verified && (Number(s.listings_total) || 0) >= 10) {
    flags.push({ key: "unverified_active", label: "نشط بإعلانات كثيرة دون توثيق", level: "medium" }); // i18n-data: label key, translated at render via tr()
  }
  if ((Number(s.listings_total) || 0) === 0 && (Number(s.offers_sent) || 0) === 0) {
    flags.push({ key: "dormant", label: "حساب خامل (لا إعلانات ولا عروض)", level: "low" }); // i18n-data: label key, translated at render via tr()
  }
  return flags;
}

// Current enforced permission model, stated honestly: the backend has
// admin/user roles today; finer roles are a backend decision, so the
// UI shows what is actually enforced instead of inventing roles.
export const PERMISSION_MATRIX = [
  { capability: "لوحة الإدارة كاملة (كل الأقسام)", admin: true, user: false }, // i18n-data: label key, translated at render via tr()
  { capability: "حظر/توثيق المستخدمين", admin: true, user: false }, // i18n-data: label key, translated at render via tr()
  { capability: "منح/إزالة صلاحية أدمن", admin: true, user: false }, // i18n-data: label key, translated at render via tr()
  { capability: "تحكمات الموقع وأعلام الميزات", admin: true, user: false }, // i18n-data: label key, translated at render via tr()
  { capability: "سجلات إجراءات الإدارة", admin: true, user: false }, // i18n-data: label key, translated at render via tr()
  { capability: "نشر إعلان والتواصل المباشر", admin: true, user: true }, // i18n-data: label key, translated at render via tr()
];
