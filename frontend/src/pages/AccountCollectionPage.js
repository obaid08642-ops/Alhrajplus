import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Bookmark, Heart, List, RefreshCw, Search, Tag, Users, BellRing, Trash2, Check, X, RotateCcw, ExternalLink, Eye, EyeOff } from "lucide-react";
import api from "@/lib/api";
import { useI18n } from "@/contexts/I18nContext";
import { useAuth } from "@/contexts/AuthContext";
import { loginUrlFor } from "@/lib/guestGate";
import ListingCard from "@/components/listings/ListingCard";
import TrustBadge, { TrustMeaning, TRUST_TIER_LABELS, TRUST_CRITERION_LABELS } from "@/components/listings/TrustBadge";
import { AppealBlock, QualitySummary, ReconfirmPrompt } from "@/components/seller/SellerOpsBits";
import { confirmDialog, promptDialog } from "@/lib/appDialog";
import { demandPrefillQuery } from "@/lib/searchRecovery";
import CollectionTabs from "@/components/account/CollectionTabs";
import { Skeleton } from "@/components/ui";
import { featuredState } from "@/lib/earnedCoins";
import { barePathOf } from "@/lib/barePath";
import { setFavoriteCached } from "@/lib/favoriteBatcher";
// Earned-coins upgrade moved here from the duplicate profile tab so
// /my-listings is the one canonical place to manage a listing.
const EarnedCoinsUpgradeDialog = lazy(() => import("@/components/EarnedCoinsUpgradeDialog"));


const BIDI_RE = /[\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c\ufeff\u{e0000}-\u{e007f}]/gu;
function safeStr(v, max = 300) { try { if (typeof v !== "string") return ""; return v.replace(BIDI_RE, "").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "").slice(0, max); } catch (_) { return ""; } }
function safeNum(v, max = 1e15) { try { if (typeof v === "boolean" || v == null || typeof v === "object") return 0; const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0; } catch (_) { return 0; } }
function safeSigned(v, max = 1e15) { try { if (typeof v === "boolean" || v == null || typeof v === "object") return 0; const n = Number(v); return Number.isFinite(n) ? Math.max(-max, Math.min(n, max)) : 0; } catch (_) { return 0; } }
function safeId(v) { try { const s = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v : ""; return /^[A-Za-z0-9_-]{1,64}$/.test(s) && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : null; } catch (_) { return null; } }
function isObj(v) { try { return !!v && typeof v === "object" && !Array.isArray(v); } catch (_) { return false; } }
function safeUrl(v) { try { const s = safeStr(v, 2048).trim(); if (!s || /[\s\\]/.test(s)) return ""; if (s.startsWith("/") && !s.startsWith("//")) return s; const u = new URL(s); return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password ? u.href : ""; } catch (_) { return ""; } }
function safeDateTime(v) { try { const s = safeStr(v, 64).trim(); if (!s) return ""; const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s); const d = new Date(s); if (Number.isNaN(d.getTime())) return ""; if (m) { const chk = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); if (chk.getUTCFullYear() !== +m[1] || chk.getUTCMonth() !== +m[2] - 1 || chk.getUTCDate() !== +m[3]) return ""; } return d.toISOString(); } catch (_) { return ""; } }
function safeCountry(v) { try { const s = typeof v === "string" ? v : ""; return /^[A-Za-z]{2}$/.test(s) ? s.toUpperCase() : undefined; } catch (_) { return undefined; } }
function safeErrDetail(err, fallback) { try { const d = err?.response?.data?.detail; const s = safeStr(typeof d === "string" ? d : "", 500).trim(); return s || fallback; } catch (_) { return fallback; } }
function safePrimitives(raw, maxStr = 1000) { const out = {}; try { if (!isObj(raw)) return out; for (const k of Object.keys(raw).slice(0, 100)) { if (k === "__proto__" || k === "constructor" || k === "prototype") continue; try { const v = raw[k]; if (typeof v === "string") out[k] = safeStr(v, maxStr); else if (typeof v === "number" && Number.isFinite(v)) out[k] = Math.max(-1e15, Math.min(v, 1e15)); else if (typeof v === "boolean" || v === null) out[k] = v; } catch (_) {} } } catch (_) {} return out; }

function cleanListing(raw) { try { if (!isObj(raw)) return null; const out = safePrimitives(raw, 2000);
  const id = safeId(raw.id); if (id) out.id = id; else delete out.id;
  out.title = safeStr(raw.title, 500); out.city = safeStr(raw.city, 200);
  out.status = safeStr(raw.status, 50); out.moderation = safeStr(raw.moderation, 50);
  out.quality_score = raw.quality_score == null || typeof raw.quality_score === "boolean" || !Number.isFinite(Number(raw.quality_score)) ? null : Math.max(0, Math.min(100, Number(raw.quality_score)));
  out.quality_grade = safeStr(raw.quality_grade, 50);
  out.quality_tips = (Array.isArray(raw.quality_tips) ? raw.quality_tips : []).slice(0, 50).map((v) => safeStr(v, 500)).filter(Boolean);
  out.days_left = raw.days_left == null || typeof raw.days_left === "boolean" || !Number.isFinite(Number(raw.days_left)) ? null : Math.max(-3650, Math.min(3650, Math.floor(Number(raw.days_left))));
  out.price = safeNum(raw.price);
  const images = [], seenImg = new Set();
  for (const im of (Array.isArray(raw.images) ? raw.images : []).slice(0, 20)) { const u = safeUrl(im); if (u && !seenImg.has(u)) { seenImg.add(u); images.push(u); } }
  out.images = images;
  for (const k of ["image", "image_url", "thumbnail", "cover_url", "avatar_url"]) { if (k in out) out[k] = safeUrl(raw[k]); }
  return out; } catch (_) { return null; } }
function cleanRow(raw, kind) { try { if (!isObj(raw)) return null; const out = safePrimitives(raw, 1000);
  const listing = isObj(raw.listing) ? cleanListing(raw.listing) : null;
  if (listing) out.listing = listing;
  const listingId = safeId(raw.listing_id) || (listing && listing.id) || null;
  if (listingId) out.listing_id = listingId; else delete out.listing_id;
  let id = safeId(raw.id);
  if (["favorites", "watches", "mine", "hidden"].includes(kind)) { const base = listing || cleanListing(raw); if (!base || !(base.id || listingId)) return null; Object.assign(out, base); id = base.id || listingId; out.id = id; if (listing) out.listing = listing; }
  else { if (!id) return null; out.id = id; }
  out.q = safeStr(raw.q, 500); out.category = safeStr(raw.category, 100); out.city = safeStr(raw.city, 200);
  out.subcategory = safeStr(raw.subcategory, 100);
  out.filter_summary = isObj(raw.filters) ? Object.entries(raw.filters).filter(([, v]) => v !== false && v != null && v !== "").map(([k, v]) => `${safeStr(k, 40)}: ${safeStr(String(v), 60)}`).join(" · ").slice(0, 300) : "";
  out.target_price = safeNum(raw.target_price) || null;
  out.min_price = raw.min_price == null ? null : safeNum(raw.min_price);
  out.max_price = raw.max_price == null ? null : safeNum(raw.max_price);
  out.alerts_enabled = raw.alerts_enabled === false ? false : true;
  out.amount = safeNum(raw.amount); out.currency = safeStr(raw.currency, 10);
  out.status = safeStr(raw.status, 50); out.is_seller = raw.is_seller === true;
  out.conversation_id = safeId(raw.conversation_id);
  out.counter_rounds = Math.max(0, Math.min(100, Math.floor(safeNum(raw.counter_rounds))));
  out.max_counter_rounds = Math.max(0, Math.min(100, Math.floor(safeNum(raw.max_counter_rounds))));
  out.reserve_until = safeNum(raw.reserve_until) || null;
  out.expires_at = safeDateTime(raw.expires_at);
  return out; } catch (_) { return null; } }
function cleanRows(raw, kind) { const out = [], seen = new Set(); const arr = Array.isArray(raw) ? raw : (isObj(raw) && Array.isArray(raw.items) ? raw.items : []); for (const r of arr.slice(0, 500)) { const c = cleanRow(r, kind); if (c && c.id && !seen.has(c.id)) { seen.add(c.id); out.push(c); } } return out; }
function cleanFollowing(raw) { const categories = [], sellers = [], locations = [], seenC = new Set(), seenS = new Set(), seenL = new Set();
  try { for (const r of (isObj(raw) && Array.isArray(raw.locations) ? raw.locations : []).slice(0, 500)) { try { if (!isObj(r)) continue; const lid = safeId(r.location_id); if (!lid || seenL.has(lid)) continue; seenL.add(lid); locations.push({ location_id: lid, name_ar: safeStr(r.name_ar, 200), slug: safeStr(r.slug, 100), level: safeStr(r.level, 32) }); } catch (_) {} } } catch (_) {}
  try { for (const r of (isObj(raw) && Array.isArray(raw.categories) ? raw.categories : []).slice(0, 500)) { try { if (!isObj(r)) continue; const cat = safeStr(r.category, 100); if (!cat || cat.includes("/") || cat.includes("\\") || seenC.has(cat)) continue; seenC.add(cat); categories.push({ category: cat }); } catch (_) {} }
  for (const r of (isObj(raw) && Array.isArray(raw.sellers) ? raw.sellers : []).slice(0, 500)) { try { if (!isObj(r)) continue; const sid = safeId(r.seller_id); if (!sid || seenS.has(sid)) continue; seenS.add(sid); const sel = isObj(r.seller) ? r.seller : {}; const trust = isObj(sel.seller_trust) ? sel.seller_trust : {};
    sellers.push({ seller_id: sid, seller: { name: safeStr(sel.name, 200), avatar_url: safeUrl(sel.avatar_url), verified: sel.verified === true, seller_trust: { score: trust.score == null ? null : Math.max(0, Math.min(100, safeNum(trust.score, 100))) } } }); } catch (_) {} } } catch (_) {}
  const totals = isObj(raw) && isObj(raw.totals) ? raw.totals : {};
  return { categories, sellers, locations,
    totals: { categories: safeNum(totals.categories, 1e9), sellers: safeNum(totals.sellers, 1e9), locations: safeNum(totals.locations, 1e9) } }; }
function cleanCategories(raw) { const out = [], seen = new Set(); for (const c of (Array.isArray(raw) ? raw : []).slice(0, 500)) { try { if (!isObj(c)) continue; const key = safeStr(c.key, 100); if (!key || key === "all" || key.includes("/") || key.includes("\\") || seen.has(key)) continue; seen.add(key); out.push({ key, name_ar: safeStr(c.name_ar, 200) }); } catch (_) {} } return out; }
function cleanTrust(raw) { try { if (!isObj(raw)) return null; const out = safePrimitives(raw, 500);
  out.score = Math.max(0, Math.min(100, safeNum(raw.score, 100))); out.badge = raw.badge === true; // S09: boolean only, never a string
  const criteria = [], seen = new Set();
  for (const c of (Array.isArray(raw.criteria) ? raw.criteria : []).slice(0, 100)) { try { if (!isObj(c)) continue; const key = safeStr(c.key, 100); if (!key || seen.has(key)) continue; seen.add(key);
    criteria.push({ key, earned: c.earned === true, points: safeNum(c.points, 10000), max_points: safeNum(c.max_points, 10000), value: typeof c.value === "number" && Number.isFinite(c.value) ? Math.max(-1e15, Math.min(c.value, 1e15)) : safeStr(c.value, 200) || null }); } catch (_) {} }
  out.criteria = criteria; return out; } catch (_) { return null; } }

const views = {
  "/favorites": { key: "favorites", title: "المفضلة", icon: Heart },
  "/watchlist": { key: "watches", title: "قائمة المتابعة", icon: BellRing },
  "/my-listings": { key: "mine", title: "إعلاناتي", icon: List },
  "/offers": { key: "offers", title: "العروض والمفاوضات", icon: Tag },
  "/following": { key: "following", title: "متابعاتي", icon: Users },
  "/saved-searches": { key: "saved", title: "الأبحاث المحفوظة", icon: Bookmark },
  "/hidden-listings": { key: "hidden", title: "الإعلانات المخفية", icon: EyeOff }, // i18n-data: title is a translation key, rendered via t(config.title)
};
const randomKey = () => { try { return globalThis.crypto?.randomUUID?.() || `web-${Date.now()}-${Math.random().toString(36).slice(2)}`; } catch (_) { return `web-${Date.now()}-${Math.random().toString(36).slice(2)}`; } };
const rowsOf = (payload, kind) => cleanRows(payload, kind);

export default function AccountCollectionPage() {
  const { t: rawT } = useI18n();
  const t = useCallback((v) => { try { const r = rawT(v); return typeof r === "string" ? safeStr(r, 2000) : v; } catch (_) { return v; } }, [rawT]);
  const { user, loading: authLoading } = useAuth();
  // Account collections (favorites/watchlist/my-listings/offers/
  // following/saved/hidden) are scoped by the ACCOUNT country
  // server-side. The browsing country must never ride these calls:
  // browsing another market used to 409 the whole page. Display and
  // body fields therefore use the account country; the api
  // interceptor additionally strips any stray query country.
  const country = safeCountry(user?.country_code);
  const location = useLocation();
  // /{cc}/favorites is the same screen as /favorites: match the
  // view/tabs on the bare path or the country form silently fell
  // back to the favorites view with no active tab.
  const pathname = barePathOf(safeStr(location?.pathname, 200) || "/favorites");
  const config = (Object.prototype.hasOwnProperty.call(views, pathname) ? views[pathname] : null) || views["/favorites"];
  const Icon = config.icon;
  const [rows, setRows] = useState([]);
  const [following, setFollowing] = useState({ categories: [], sellers: [], locations: [], totals: {} });
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [actionBusy, setActionBusy] = useState("");
  const [runResult, setRunResult] = useState(null);
  const [mutedSearches, setMutedSearches] = useState(new Set());
  const [reconfirmDue, setReconfirmDue] = useState({});
  const performingRef = useRef(new Set());
  const loadSeqRef = useRef(0);
  const loadMoreBusyRef = useRef(false);
  // Post-737 audit: paging contract differs per kind and the page
  // must speak each one -- mine is cursor-based (next_cursor, no
  // total, offset ignored server-side), watches/offers are
  // limit/offset arrays with no total (full page = maybe more),
  // favorites/hidden carry total+offset, saved returns all.
  // Previously every kind read data.total, so mine/watches past
  // the first 24 rows were unreachable.
  const [pageInfo, setPageInfo] = useState({ total: 0, offset: 0, nextCursor: null, fullPage: false });
  // S17 lifecycle views for my listings: live / archived / deleted
  // (deleted = inside the 30-day restore window).
  const [mineView, setMineView] = useState("live");
  const [upgradeListing, setUpgradeListing] = useState(null);
  const PAGE_SIZE = 24;

  const endpoint = useMemo(() => ({ favorites: "/favorites", watches: "/watches", mine: "/listings/me/mine", offers: "/offers/mine", following: "/following", saved: "/search/saved", hidden: "/hidden-listings" }[config.key]), [config.key]);
  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    if (authLoading || !user) { setBusy(false); return; }
    setBusy(true); setError(""); setRunResult(null);
    try {
      const res = await api.get(endpoint, { params: { country_code: country, limit: PAGE_SIZE, offset: 0, ...(config.key === "mine" && mineView !== "live" ? { status: mineView } : {}) } });
      const data = res?.data;
      if (config.key === "saved") {
        // Slice A: one mutes fetch drives every row's mute toggle.
        try {
          const mutesRes = await api.get("/notification-mutes", { params: { country_code: country } });
          const muteRows = Array.isArray(mutesRes?.data) ? mutesRes.data : (isObj(mutesRes?.data) && Array.isArray(mutesRes.data.items) ? mutesRes.data.items : []);
          const muted = new Set();
          for (const m of muteRows.slice(0, 500)) { try { if (isObj(m) && m.scope === "search") { const tid = safeId(m.target_id); if (tid) muted.add(tid); } } catch (_) {} }
          setMutedSearches(muted);
        } catch (_) { setMutedSearches(new Set()); }
      }
      if (config.key === "mine") {
        // Batch 3: still-available prompts keyed by listing id.
        try {
          const dueRes = await api.get("/listings/reconfirm-due", { params: { country_code: country } });
          const dueItems = isObj(dueRes?.data) && Array.isArray(dueRes.data.items) ? dueRes.data.items : (Array.isArray(dueRes?.data) ? dueRes.data : []);
          const dueMap = {};
          for (const d of dueItems.slice(0, 500)) { try { if (!isObj(d)) continue; const did = safeId(d.id); if (did && !(did in dueMap)) dueMap[did] = { ...safePrimitives(d, 1000), id: did }; } catch (_) {} }
          setReconfirmDue(dueMap);
        } catch (_) { setReconfirmDue({}); }
      }
      if (seq !== loadSeqRef.current) return; // tab/country switched mid-flight
      if (config.key === "following") setFollowing(cleanFollowing(data));
      else setRows(rowsOf(data, config.key));
      const firstRows = config.key === "following" ? [] : rowsOf(data, config.key);
      setPageInfo({
        total: safeNum(data?.total, 1e9), offset: 0,
        nextCursor: typeof data?.next_cursor === "string" && data.next_cursor ? data.next_cursor : null,
        fullPage: firstRows.length >= PAGE_SIZE,
      });
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setRows([]); setFollowing({ categories: [], sellers: [], locations: [], totals: {} }); setError(safeErrDetail(err, t("تعذر تحميل البيانات")));
    } finally { if (seq === loadSeqRef.current) setBusy(false); }
  }, [endpoint, country, config.key, t, user, authLoading, mineView]);
  useEffect(() => { load(); }, [load]);
  const loadMore = async () => {
    if (loadMoreBusyRef.current) return;
    loadMoreBusyRef.current = true;
    const seq = loadSeqRef.current;
    const nextOffset = pageInfo.offset + PAGE_SIZE;
    try {
      const res = await api.get(endpoint, { params: { country_code: country, limit: PAGE_SIZE, offset: nextOffset, ...(config.key === "mine" && pageInfo.nextCursor ? { cursor: pageInfo.nextCursor } : {}), ...(config.key === "mine" && mineView !== "live" ? { status: mineView } : {}) } });
      if (seq !== loadSeqRef.current) return;
      const data = res?.data;
      if (config.key === "following") {
        const more = cleanFollowing(data);
        setFollowing((prev) => ({
          categories: [...prev.categories, ...more.categories.filter((c) => !prev.categories.some((x) => x.category === c.category))],
          sellers: [...prev.sellers, ...more.sellers.filter((x) => !prev.sellers.some((y) => y.seller_id === x.seller_id))],
          locations: [...(prev.locations || []), ...more.locations.filter((x) => !(prev.locations || []).some((y) => y.location_id === x.location_id))],
          totals: more.totals,
        }));
      } else {
        const more = rowsOf(data, config.key);
        setRows((prev) => [...prev, ...more.filter((r) => !prev.some((x) => x.id === r.id))]);
      }
      const moreRows = config.key === "following" ? [] : rowsOf(data, config.key);
      setPageInfo({
        total: safeNum(data?.total, 1e9) || pageInfo.total, offset: nextOffset,
        nextCursor: typeof data?.next_cursor === "string" && data.next_cursor ? data.next_cursor : null,
        fullPage: moreRows.length >= PAGE_SIZE,
      });
    } catch (err) {
      if (seq === loadSeqRef.current) setError(safeErrDetail(err, t("تعذر تحميل البيانات")));
    } finally { loadMoreBusyRef.current = false; }
  };
  const hasMore = config.key === "following"
    ? (following.totals?.categories > following.categories.length
      || following.totals?.sellers > following.sellers.length
      || following.totals?.locations > (following.locations || []).length)
    : config.key === "mine"
      ? Boolean(pageInfo.nextCursor)
      : ["watches", "offers"].includes(config.key)
        ? pageInfo.fullPage === true
        : pageInfo.total > rows.length;

  const perform = async (id, task, after) => {
    const actionId = safeStr(typeof id === "string" ? id : String(id ?? ""), 200);
    if (!actionId || performingRef.current.has(actionId)) return;
    performingRef.current.add(actionId);
    setActionBusy(actionId);
    try { await task(); after?.(); }
    catch (e) { setError(safeErrDetail(e, t("تعذر تنفيذ الإجراء"))); }
    finally { performingRef.current.delete(actionId); setActionBusy(""); }
  };
  const decide = (offer, action) => { const offerId = safeId(offer?.id); if (!offerId || !["accept", "reject", "counter", "withdraw"].includes(action)) return undefined;
    return perform(`${offerId}-${action}`, async () => {
    let counter_amount;
    if (action === "counter") {
      const proposed = await promptDialog(t("أدخل قيمة العرض المضاد"), String(safeNum(offer.amount) || ""));
      const proposedStr = safeStr(typeof proposed === "string" ? proposed : (typeof proposed === "number" ? String(proposed) : ""), 32).trim();
      counter_amount = /^\d+(\.\d+)?$/.test(proposedStr) ? Number(proposedStr) : NaN;
      if (!Number.isFinite(counter_amount) || counter_amount <= 0 || counter_amount > 1e15) throw new Error(t("قيمة العرض غير صالحة"));
    }
    const asking = safeNum(offer?.listing?.price);
    const confirmFlags = {};
    if (action === "counter" && asking > 0 && counter_amount > asking) {
      if (!await confirmDialog(t("عرضك أعلى من سعر الطلب. هل تريد إرساله رغم ذلك؟"))) return;
      confirmFlags.confirm_above_asking = true;
    } else if (action === "counter" && asking > 0 && counter_amount * 4 < asking) {
      if (!await confirmDialog(t("عرضك أقل بكثير من سعر الطلب وقد يرفضه البائع. هل تريد إرساله؟"))) return;
      confirmFlags.confirm_far_below_asking = true;
    }
    // P4: accepting an offer reserves the listing and opens a
    // chat — confirm the amount first, never one-tap.
    if (action === "accept") {
      const amountText = safeNum(offer.amount).toLocaleString();
      const summaryText = `${t("قبول هذا العرض؟")}\n`
        + `${safeStr(offer?.listing?.title, 200)}\n`
        + `${amountText} ${safeStr(offer.currency, 10)}\n`
        + `${t("سيُحجز الإعلان مؤقتًا وتُفتح محادثة مع الطرف الآخر — الدفع خارج المنصة")}`;
      if (!await confirmDialog(summaryText)) return;
    }
    await api.patch(`/listing-offers/${offerId}`, { action, counter_amount, client_action_id: randomKey(), ...confirmFlags });
  }, load); };
  // Zero-result demand capture: /saved-searches?q=... offers a
  // one-tap alert for exactly those words (country-scoped).
  const prefillQ = config.key === "saved" ? demandPrefillQuery(location?.search) : "";
  // listing_removed/rejected notification: /my-listings?appeal=<id>
  // lands on that listing with its appeal form open. A removed
  // listing lives in the deleted view, a rejected one in live — if
  // the live page has no such row, switch views once.
  const appealId = config.key === "mine"
    ? safeId(new URLSearchParams(safeStr(location?.search, 500)).get("appeal")) : null;
  const appealViewTriedRef = useRef(false);
  useEffect(() => {
    if (!appealId || busy || appealViewTriedRef.current) return;
    if (rows.some((r) => r.id === appealId)) {
      try {
        document.querySelector(`[data-testid="appeal-block-${appealId}"]`)
          ?.scrollIntoView({ behavior: "smooth", block: "center" });
      } catch (_) {}
      return;
    }
    if (mineView === "live" && !pageInfo.nextCursor) {
      appealViewTriedRef.current = true;
      setMineView("deleted");
    }
  }, [appealId, busy, rows, mineView, pageInfo.nextCursor]);
  const savePrefillAlert = () => {
    if (!prefillQ) return undefined;
    return perform("save-prefill-alert", async () => {
      await api.post("/search/save", { q: prefillQ }); // account surface: no browsing country
    }, load);
  };
  const runSearch = (row) => { const rowId = safeId(row?.id); if (!rowId) return undefined;
    return perform(`run-${rowId}`, async () => {
    const res = await api.get(`/search/saved/${rowId}/run`);
    const data = isObj(res?.data) ? res.data : {};
    setRunResult({ label: safeStr(row.q, 500), items: cleanRows(data.items, "mine"), total: Math.floor(safeNum(data.total, 1e9)) });
  }); };

  const empty = <div className="py-20 text-center rounded-3xl border border-dashed border-[var(--border)] bg-[var(--surface)]"><Search className="w-10 h-10 mx-auto mb-3 text-[var(--text-muted)]" /><p className="font-arabic font-bold text-[var(--text)]">{t("لا توجد بيانات بعد")}</p><Link to="/" className="inline-flex mt-4 px-4 py-2 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm">{t("استكشف الإعلانات")}</Link></div>;
  const Action = ({ id, onClick, children, danger = false }) => <button type="button" disabled={actionBusy === id} onClick={onClick} className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-arabic font-bold disabled:opacity-50 ${danger ? "bg-[var(--danger-bg)] text-[var(--danger)]" : "bg-[var(--primary)]/10 text-[var(--primary-text)]"}`}>{children}</button>;

  if (authLoading) return <main className="max-w-6xl mx-auto px-3 sm:px-6 py-6" role="status" aria-live="polite" aria-label={t("جاري التحميل...")} data-testid="collection-skeleton"><Skeleton variant="list" lines={5} /></main>;
  if (!user) return <main className="max-w-6xl mx-auto px-3 sm:px-6 py-20 text-center" data-testid="collection-guest"><div className="mx-auto w-11 h-11 rounded-2xl bg-[var(--primary)]/12 text-[var(--primary-text)] flex items-center justify-center mb-4"><Icon className="w-5 h-5" /></div><h1 className="font-arabic font-bold text-xl text-[var(--text)] mb-5">{t(config.title)}</h1><Link to={loginUrlFor(pathname || "/favorites")} data-testid="collection-guest-login-btn" className="inline-block bg-[var(--primary)] text-[var(--primary-fg)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm">{t("تسجيل الدخول")}</Link></main>;
  return <main className="max-w-6xl mx-auto px-3 sm:px-6 py-5 pb-6">
    <div className="flex items-center justify-between gap-3 mb-5"><div className="flex items-center gap-3 min-w-0"><div className="w-11 h-11 rounded-2xl bg-[var(--primary)]/12 text-[var(--primary-text)] flex items-center justify-center shrink-0"><Icon className="w-5 h-5" /></div><div className="min-w-0"><h1 className="font-arabic font-bold text-xl sm:text-2xl text-[var(--text)] truncate">{t(config.title)}</h1><p className="text-xs text-[var(--text-muted)] font-arabic-body">{t("البيانات مرتبطة بدولة حسابك")}: {country}</p></div></div><button type="button" onClick={load} disabled={busy} className="p-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] disabled:opacity-50" aria-label={t("تحديث")}><RefreshCw className={`w-4 h-4 ${busy ? "animate-spin" : ""}`} /></button></div>
    <CollectionTabs active={pathname} />
    {upgradeListing && (
      <Suspense fallback={null}>
        <EarnedCoinsUpgradeDialog listing={upgradeListing} onClose={() => setUpgradeListing(null)} onDone={load} />
      </Suspense>
    )}
    {error && <div className="mb-4 rounded-2xl border border-[var(--danger)]/50 bg-[var(--danger-bg)] text-[var(--danger)] p-4 text-sm font-arabic-body flex justify-between gap-3"><span>{error}</span><button type="button" onClick={load} className="underline font-bold shrink-0">{t("إعادة المحاولة")}</button></div>}
    {config.key === "mine" && <MyTrustPanel t={t} />}
    {config.key === "mine" && (
      <div data-testid="mine-lifecycle-tabs" className="flex gap-2 mb-4">
        {[["live", "إعلاناتي"], ["archived", "الأرشيف"], ["deleted", "المحذوفة"]].map /* i18n-data: label keys, translated at render via t() */(([key, label]) => (
          <button type="button" key={key} data-testid={`mine-tab-${key}`} onClick={() => setMineView(key)}
            className={`rounded-full px-4 py-2 text-xs font-arabic font-bold ${mineView === key ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "bg-[var(--surface)] border border-[var(--border)] text-[var(--text)]"}`}>
            {t(label)}
          </button>
        ))}
      </div>
    )}
    {config.key === "mine" && mineView === "deleted" && (
      <p className="mb-4 text-xs font-arabic-body text-[var(--text-muted)]">{t("الإعلانات المحذوفة قابلة للاستعادة خلال 30 يوماً من الحذف، ثم تُحذف نهائياً مع وسائطها.")}</p>
    )}
    {prefillQ && !rows.some((r) => safeStr(r.q, 500).trim().toLowerCase() === prefillQ.toLowerCase()) && <div data-testid="saved-prefill-alert" className="mb-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 flex flex-wrap items-center justify-between gap-3"><p className="font-arabic font-bold text-sm text-[var(--text)]">{t("نبّهني عند توفر إعلان مطابق")}: {prefillQ}</p><button type="button" disabled={actionBusy === "save-prefill-alert"} onClick={savePrefillAlert} className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-arabic font-bold bg-[var(--primary)] text-[var(--primary-fg)] disabled:opacity-50"><BellRing className="w-4 h-4" />{t("حفظ البحث")}</button></div>}
    {busy ? <div className="py-20 text-center text-[var(--text-muted)] font-arabic-body">{t("جاري التحميل...")}</div> : config.key === "following" ? <Following data={following} country={country} Action={Action} perform={perform} t={t} reload={load} /> : rows.length === 0 ? empty : <CollectionRows kind={config.key} rows={rows} Action={Action} perform={perform} decide={decide} runSearch={runSearch} country={country} t={t} reload={load} mutedSearches={mutedSearches} reconfirmDue={reconfirmDue} mineView={mineView} onUpgrade={setUpgradeListing} appealId={appealId} userId={user?.id} />}
    {!busy && hasMore && (
      <div className="mt-6 text-center">
        <button type="button" onClick={loadMore} data-testid="collection-load-more"
          className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-5 py-2.5 font-arabic font-bold text-sm text-[var(--text)]">
          {t("عرض المزيد")}
        </button>
      </div>
    )}
    {config.key === "favorites" && user && (
      <FavoriteFolders t={t} country={country} rows={rows} perform={perform} Action={Action} />
    )}
    {runResult && <section className="mt-7"><div className="flex items-center justify-between mb-3"><h2 className="font-arabic font-bold text-lg text-[var(--text)]">{t("نتائج البحث المحفوظ")}: {runResult.label}</h2><span className="text-xs text-[var(--text-muted)]">{runResult.total}</span></div>{runResult.items.length ? <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">{runResult.items.map((item) => <ListingCard key={item.id} listing={item} />)}</div> : empty}</section>}
  </main>;
}

function CollectionRows({ kind, rows: rawRows, Action, perform, decide, runSearch, country, t, reload, mutedSearches, reconfirmDue, mineView, onUpgrade, appealId, userId }) {
  const rows = cleanRows(rawRows, kind);
  if (["favorites", "watches", "mine", "hidden"].includes(kind)) {
    return <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">{rows.map((row) => { const listing = row.listing || row; const id = listing.id || row.listing_id; return <div key={id} className="shaary-card-enter rounded-3xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden"><ListingCard listing={listing} showHide={kind !== "hidden"} staggerEnter={false} />{kind === "favorites" && <div className="p-3 pt-0"><Action id={`fav-${id}`} danger onClick={() => perform(`fav-${id}`, async () => { await api.delete(`/favorites/${id}`); setFavoriteCached(id, false, userId); }, reload)}><Heart className="w-4 h-4" />{t("إزالة من المفضلة")}</Action></div>}{kind === "hidden" && <div className="p-3 pt-0"><Action id={`unhide-${id}`} onClick={() => perform(`unhide-${id}`, () => api.delete(`/hidden-listings/${id}`), reload)}><Eye className="w-4 h-4" />{t("إظهار الإعلان")}</Action></div>}{kind === "watches" && <div className="p-3 pt-0 flex items-center justify-between gap-2"><span className="text-xs text-[var(--text-muted)] font-arabic-body">{row.target_price ? `${t("تنبيه عند")} ${safeNum(row.target_price).toLocaleString()}` : t("متابعة الإعلان")}</span><Action id={`watch-${id}`} danger onClick={() => perform(`watch-${id}`, () => api.delete(`/watches/${id}`), reload)}><Trash2 className="w-4 h-4" />{t("إلغاء المتابعة")}</Action></div>}{kind === "mine" && (listing.quality_score != null || listing.moderation === "rejected" || listing.status === "rejected" || listing.status === "deleted" || id === appealId || reconfirmDue?.[id]) && <div className="p-3 pt-0 space-y-2"><QualitySummary score={listing.quality_score} grade={listing.quality_grade} tips={listing.quality_tips} /><AppealBlock listing={listing} onDone={reload} autoOpen={id === appealId} />{reconfirmDue?.[id] && <ReconfirmPrompt item={reconfirmDue[id]} onDone={reload} />}</div>}{kind === "mine" && <div className="p-3 pt-0 flex flex-wrap items-center gap-2">
        {mineView === "archived" || listing.status === "archived"
          ? <Action id={`restore-${id}`} onClick={() => perform(`restore-${id}`, () => api.post(`/listings/${id}/restore`), reload)}>{t("استعادة من الأرشيف")}</Action>
          : mineView === "deleted"
            ? <Action id={`restore-${id}`} onClick={() => perform(`restore-${id}`, () => api.post(`/listings/${id}/restore`), reload)}>{t("استعادة الإعلان")}</Action>
            : <Action id={`archive-${id}`} onClick={() => perform(`archive-${id}`, () => api.post(`/listings/${id}/archive`), reload)}>{t("أرشفة")}</Action>}
        {mineView !== "deleted" && <Action id={`copy-${id}`} onClick={() => perform(`copy-${id}`, () => api.post(`/listings/${id}/copy`), reload)}>{t("نسخ الإعلان")}</Action>}
        {mineView !== "deleted" && <Link to={`/post?edit=${encodeURIComponent(id)}`} data-testid={`edit-listing-${id}`} className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-arabic font-bold bg-[var(--primary)]/10 text-[var(--primary-text)]">{t("تعديل")}</Link>}
        {mineView !== "deleted" && listing.status === "active" && <button type="button" data-testid={`upgrade-listing-${id}`} onClick={() => onUpgrade?.(listing)} className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-arabic font-bold bg-[var(--warning)] text-[var(--on-warning)]">{featuredState(listing).featured ? t("إعلان مميز بالعملات المكتسبة") : t("ترقية الإعلان بالعملات المكتسبة")}</button>}
        {mineView !== "deleted" && <Action id={`del-${id}`} danger onClick={() => perform(`del-${id}`, async () => { if (!await confirmDialog(t("متأكد من حذف الإعلان؟"))) return; await api.delete(`/listings/${id}`); }, reload)}>{t("حذف الإعلان")}</Action>}
        {mineView === "deleted" && listing.restore_until ? <span className="text-xs font-arabic-body text-[var(--text-muted)]">{t("قابل للاستعادة حتى")} {new Date(listing.restore_until).toLocaleDateString()}</span> : null}
      </div>}{kind === "mine" && ["active", "expired"].includes(listing.status) && <div className="p-3 pt-0 flex flex-wrap items-center gap-2">{listing.status === "active" && !reconfirmDue?.[id] && <Action id={`avail-${id}`} onClick={() => perform(`avail-${id}`, () => api.post(`/listings/${id}/confirm-availability`), reload)}><Check className="w-4 h-4" />{t("تأكيد التوفر")}</Action>}<Action id={`renew-${id}`} onClick={() => perform(`renew-${id}`, () => api.post(`/listings/${id}/renew`, {}), reload)}><RotateCcw className="w-4 h-4" />{t("تجديد الإعلان")}</Action>{listing.days_left != null && listing.status === "active" && <span data-testid={`expiry-${id}`} className={`text-xs font-arabic-body ${listing.days_left <= 3 ? "text-[var(--warning)] font-bold" : "text-[var(--text-muted)]"}`}>{t("ينتهي خلال")} {listing.days_left} {t("يوم")}</span>}{listing.status === "expired" && <span className="text-xs font-arabic-body text-[var(--danger)] font-bold">{t("انتهى — جدّده ليظهر مجددًا")}</span>}</div>}</div>; })}</div>;
  }
  if (kind === "offers") return <div className="space-y-3">{rows.map((offer) => <OfferRow key={offer.id} offer={offer} Action={Action} decide={decide} t={t} />)}</div>;
  return <div className="space-y-3">{rows.map((row) => <div key={row.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 flex flex-wrap items-center justify-between gap-3"><div className="min-w-0"><p className="font-arabic font-bold text-[var(--text)] truncate">{row.q}</p><p className="text-xs text-[var(--text-muted)] font-arabic-body">{[row.category, row.subcategory, row.city, row.min_price != null || row.max_price != null ? `${row.min_price != null ? safeNum(row.min_price) : "0"}–${row.max_price != null ? safeNum(row.max_price) : "∞"}` : null, row.filter_summary].filter(Boolean).join(" · ") || country}</p><p className="text-xs text-[var(--text-muted)] mt-1">{(row.alerts_enabled === false || mutedSearches?.has?.(row.id)) ? t("التنبيهات متوقفة") : t("تنبيهات مفعلة")}</p></div><div className="flex gap-2 flex-wrap"><Action id={`mute-search-${row.id}`} onClick={() => perform(`mute-search-${row.id}`, () => api.patch(`/search/saved/${row.id}`, { alerts_enabled: (row.alerts_enabled === false || mutedSearches?.has?.(row.id)) }), reload)}>{(row.alerts_enabled === false || mutedSearches?.has?.(row.id)) ? t("إلغاء كتم إشعارات هذا البحث") : t("كتم إشعارات هذا البحث")}</Action><Action id={`run-${row.id}`} onClick={() => runSearch(row)}><Eye className="w-4 h-4" />{t("تشغيل")}</Action><Action id={`saved-${row.id}`} danger onClick={() => perform(`saved-${row.id}`, () => api.delete(`/search/saved/${row.id}`), reload)}><Trash2 className="w-4 h-4" />{t("حذف")}</Action></div></div>)}</div>;
}

function OfferRow({ offer: rawOffer, Action, decide, t }) {
  const offer = cleanRow(rawOffer, "offers") || { id: "", listing_id: null, amount: 0, currency: "", status: "", is_seller: false, expires_at: "", listing: null };
  const sellerPending = offer.is_seller && offer.status === "pending";
  const buyerCountered = !offer.is_seller && offer.status === "countered";
  const buyerOpen = !offer.is_seller && ["pending", "countered"].includes(offer.status);
  const label = offer.status === "accepted" ? t("مقبول") : offer.status === "rejected" ? t("مرفوض") : offer.status === "expired" ? t("منتهي") : offer.status === "countered" ? t("عرض مضاد") : offer.status === "withdrawn" ? t("مسحوب") : offer.status === "superseded" ? t("أُغلق لقبول عرض آخر") : t("قيد المراجعة");
  return <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4"><div className="flex items-center justify-between gap-3"><Link to={offer.listing_id ? `/listing/${offer.listing_id}` : "#"} className="min-w-0 flex items-center gap-3"><div className="w-10 h-10 rounded-xl bg-[var(--primary)]/10 text-[var(--primary-text)] flex items-center justify-center"><Tag className="w-5 h-5" /></div><div className="min-w-0"><p className="font-arabic font-bold text-[var(--text)] truncate">{safeStr(offer.listing?.title, 500) || t("إعلان غير متاح")}</p><p className="text-xs text-[var(--text-muted)]">{offer.is_seller ? t("عرض وارد") : t("عرضي")} · {safeNum(offer.amount).toLocaleString()} {safeStr(offer.currency, 10)}{offer.counter_rounds > 0 ? ` · ${t("جولات التفاوض")}: ${offer.counter_rounds}/${offer.max_counter_rounds || offer.counter_rounds}` : ""}</p></div></Link><span className="text-xs rounded-full px-2 py-1 bg-[var(--surface-elevated)] text-[var(--text-muted)] font-arabic font-bold">{label}</span></div>{offer.expires_at && ["pending", "countered"].includes(offer.status) && <p className="mt-2 text-xs text-[var(--warning)] font-arabic-body">{t("ينتهي")}: {new Date(safeDateTime(offer.expires_at)).toLocaleString()}</p>}{offer.status === "accepted" && offer.reserve_until && <p className="mt-2 text-xs text-[var(--success)] font-arabic-body">{t("محجوز مؤقتًا حتى")}: {new Date(offer.reserve_until).toLocaleString()}</p>}{(sellerPending || buyerCountered || buyerOpen || (offer.status === "accepted" && offer.conversation_id)) && <div className="mt-3 flex flex-wrap gap-2">{(sellerPending || buyerCountered) && <Action id={`${offer.id}-counter`} onClick={() => decide(offer, "counter")}><RotateCcw className="w-4 h-4" />{t("عرض مضاد")}</Action>}{(sellerPending || buyerCountered) && <Action id={`${offer.id}-accept`} onClick={() => decide(offer, "accept")}><Check className="w-4 h-4" />{t("قبول")}</Action>}{(sellerPending || buyerCountered) && <Action id={`${offer.id}-reject`} danger onClick={() => decide(offer, "reject")}><X className="w-4 h-4" />{t("رفض")}</Action>}{buyerOpen && <Action id={`${offer.id}-withdraw`} danger onClick={() => decide(offer, "withdraw")}><X className="w-4 h-4" />{t("سحب العرض")}</Action>}{offer.status === "accepted" && offer.conversation_id && <Link to={`/chat?convo=${encodeURIComponent(offer.conversation_id)}`} className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-arabic font-bold bg-[var(--primary)]/10 text-[var(--primary-text)]">{t("فتح المحادثة")}</Link>}</div>}</div>;
}

function Following({ data, country: rawCountry, Action, perform, t, reload }) {
  const country = safeCountry(rawCountry);
  const cleanedFollowing = cleanFollowing(data);
  const cats = cleanedFollowing.categories, sellers = cleanedFollowing.sellers, locations = cleanedFollowing.locations || [];
  const [allCats, setAllCats] = useState([]);
  useEffect(() => {
    let alive = true;
    api.get("/meta/categories", { params: { country_code: country, view: "summary" } }).then((res) => {
      if (alive) { try { setAllCats(cleanCategories(Array.isArray(res?.data) ? res.data : res?.data?.items)); } catch (_) { setAllCats([]); } }
    }).catch(() => {});
    return () => { alive = false; };
  }, [country]);
  const followed = new Set(cats.map((c) => c.category));
  const picker = allCats.length ? <section data-testid="category-follow-picker"><h2 className="font-arabic font-black text-base text-[var(--text)] mb-3">{t("متابعة تصنيف")}</h2><div className="flex flex-wrap gap-2">{allCats.map((c) => followed.has(c.key)
    ? <span key={c.key} className="inline-flex items-center gap-1.5 rounded-full px-3 py-2 min-h-11 text-xs font-arabic font-bold bg-[var(--primary)] text-[var(--primary-fg)]">{c.name_ar || c.key}</span>
    : <button type="button" key={c.key} data-testid={`follow-category-${c.key}`} onClick={() => perform(`follow-cat-${c.key}`, () => api.post(`/follow/category/${encodeURIComponent(c.key)}`, null, { params: { country_code: country } }), reload)} className="inline-flex items-center gap-1.5 rounded-full px-3 py-2 min-h-11 text-xs font-arabic font-bold border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]">{c.name_ar || c.key} · {t("متابعة")}</button>)}</div></section> : null;
  if (!cats.length && !sellers.length && !locations.length) return <div className="space-y-6">{picker}<div className="py-20 text-center rounded-3xl border border-dashed border-[var(--border)] bg-[var(--surface)]"><Users className="w-10 h-10 mx-auto mb-3 text-[var(--text-muted)]" /><p className="font-arabic font-bold text-[var(--text)]">{t("لا توجد متابعات بعد")}</p></div></div>;
  return <div className="space-y-6">{picker}<section><h2 className="font-arabic font-bold text-base text-[var(--text)] mb-3">{t("التصنيفات")}</h2><div className="space-y-2">{cats.map((row) => <div key={row.category} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 flex items-center justify-between gap-3"><Link to={`/category/${encodeURIComponent(row.category)}`} className="font-arabic font-bold text-[var(--text)]">{row.category}</Link><Action id={`cat-${row.category}`} danger onClick={() => perform(`cat-${row.category}`, () => api.delete(`/follow/category/${encodeURIComponent(row.category)}`, { params: { country_code: country } }), reload)}><Trash2 className="w-4 h-4" />{t("إلغاء المتابعة")}</Action></div>)}</div></section><section><h2 className="font-arabic font-bold text-base text-[var(--text)] mb-3">{t("البائعون")}</h2><div className="space-y-2">{sellers.map((row) => <div key={row.seller_id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 flex items-center justify-between gap-3"><Link to={`/seller/${row.seller_id}`} className="flex items-center gap-3 min-w-0"><div className="w-11 h-11 rounded-full bg-[var(--primary)]/10 overflow-hidden flex items-center justify-center text-[var(--primary-text)] font-bold">{safeUrl(row.seller?.avatar_url) ? <img src={safeUrl(row.seller.avatar_url)} alt={safeStr(row.seller?.name, 200)} loading="lazy" decoding="async" width={40} height={40} className="w-full h-full object-cover" /> : String(safeStr(row.seller?.name, 200) || t("بائع")).slice(0, 1)}</div><div className="min-w-0"><p className="font-arabic font-bold text-[var(--text)] truncate">{safeStr(row.seller?.name, 200) || t("بائع")}</p><p className="text-xs text-[var(--text-muted)]">{row.seller?.verified ? t("موثّق") : t("بائع")}{row.seller?.seller_trust?.score != null ? ` · ${t("درجة الموثوقية")} ${safeNum(row.seller.seller_trust.score, 100)}` : ""}</p></div></Link><Action id={`seller-${row.seller_id}`} danger onClick={() => perform(`seller-${row.seller_id}`, () => api.delete(`/sellers/${row.seller_id}/follow`, { params: { country_code: country } }), reload)}><Trash2 className="w-4 h-4" />{t("إلغاء المتابعة")}</Action></div>)}</div></section><section><h2 className="font-arabic font-bold text-base text-[var(--text)] mb-3">{t("المناطق والمدن")}</h2><div className="space-y-2">{locations.map((row) => <div key={row.location_id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 flex items-center justify-between gap-3"><span className="font-arabic font-bold text-[var(--text)]">{row.name_ar || row.slug || row.location_id}</span><Action id={`loc-${row.location_id}`} danger onClick={() => perform(`loc-${row.location_id}`, () => api.delete(`/follow/location/${encodeURIComponent(row.location_id)}`, { params: { country_code: country } }), reload)}><Trash2 className="w-4 h-4" />{t("إلغاء المتابعة")}</Action></div>)}{locations.length === 0 && <p className="text-xs text-[var(--text-muted)] font-arabic-body">{t("تابع مدينة أو منطقة من صفحة التصنيف ليصلك جديدها")}</p>}</div></section></div>;
}

function MyTrustPanel({ t }) {
  const [trust, setTrust] = useState(null);
  const [masked, setMasked] = useState(null);
  useEffect(() => {
    let active = true;
    api.get("/users/me/trust").then((res) => { if (active) { try { setTrust(cleanTrust(res?.data)); } catch (_) { setTrust(null); } } }).catch(() => {});
    api.get("/meta/lifecycle").then((res) => { if (active) { try { const m = isObj(res?.data) && isObj(res.data.masked_numbers) ? res.data.masked_numbers : null; setMasked(m ? { available: m.available === true } : null); } catch (_) { setMasked(null); } } }).catch(() => {});
    return () => { active = false; };
  }, []);
  if (!trust) return null;
  return (
    <section data-testid="my-trust-panel" className="mb-5 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-2 mb-1">
        <h2 className="font-arabic font-black text-base text-[var(--text)]">{t("مستوى ثقتك كبائع")}</h2>
        <TrustBadge trust={trust} />
        {!trust.badge && <span className="text-xs font-arabic-body text-[var(--text-muted)]">{t(TRUST_TIER_LABELS.new)} — {t("لا شارة بعد")}</span>}
        <span className="text-xs font-latin text-[var(--text-muted)]">{trust.score}/100</span>
      </div>
      <TrustMeaning trust={trust} />
      <p className="text-xs text-[var(--text-muted)] font-arabic-body mb-3">{t("كيف ترفع مستواك؟ المستوى يُحسب من إشارات حقيقية فقط، ولا يُشترى بالنقاط. التوثيق لا يعني ضمانًا للمشتري.")}</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {(trust.criteria || []).map((c) => (
          <div key={c.key} className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-2">
            <span className={`text-xs font-arabic font-bold ${c.earned ? "text-[var(--success)]" : "text-[var(--text-muted)]"}`}>{c.earned ? <Check className="w-4 h-4 inline-block align-[-2px] me-0.5" /> : null}{t((isObj(TRUST_CRITERION_LABELS) && Object.prototype.hasOwnProperty.call(TRUST_CRITERION_LABELS, c.key) ? TRUST_CRITERION_LABELS[c.key] : null) || c.key)}{c.value != null ? ` (${c.value})` : ""}</span>
            <span className="text-xs font-latin text-[var(--text-muted)]">{c.points}/{c.max_points}</span>
          </div>
        ))}
      </div>
      {masked && !masked.available && (
        <p data-testid="masked-number-note" className="mt-3 text-xs text-[var(--text-muted)] font-arabic-body">
          {t("الرقم المقنّع (إخفاء رقمك عن المشترين) قيد التجهيز ولم يُفعَّل بعد — تواصل حاليًا عبر الشات داخل المنصة لحماية رقمك.")}
        </p>
      )}
    </section>
  );
}


// S15 private favorite folders: owner-only organization of the
// favorites list. Create/rename/delete folders, add current
// favorites, view folder items paginated by the API.
function FavoriteFolders({ t, country, rows, perform, Action }) {
  const [folders, setFolders] = useState([]);
  const [openId, setOpenId] = useState(null);
  const [items, setItems] = useState([]);
  const [name, setName] = useState("");
  const loadFolders = useCallback(async () => {
    try {
      const res = await api.get("/favorites/folders", { params: { country_code: country, limit: 50 } });
      const list = Array.isArray(res?.data?.items) ? res.data.items : [];
      setFolders(list.slice(0, 50).map((f) => ({
        id: safeId(f?.id), name: safeStr(f?.name, 100),
        item_count: safeNum(f?.item_count, 1e9),
      })).filter((f) => f.id));
    } catch (_) { setFolders([]); }
  }, [country]);
  useEffect(() => { loadFolders(); }, [loadFolders]);
  const openFolder = async (folder) => {
    if (openId === folder.id) { setOpenId(null); setItems([]); return; }
    setOpenId(folder.id);
    try {
      const res = await api.get(`/favorites/folders/${folder.id}/items`,
        { params: { country_code: country, limit: 60 } });
      setItems(cleanRows(res?.data?.items, "favorites"));
    } catch (_) { setItems([]); }
  };
  const create = () => perform("folder-create", async () => {
    if (!name.trim()) return;
    await api.post("/favorites/folders", { name: name.trim(), country_code: country });
    setName("");
  }, loadFolders);
  return (
    <section data-testid="favorite-folders" className="mt-8">
      <h2 className="font-arabic font-black text-base text-[var(--text)] mb-1">
        {t("مجلداتي الخاصة")}
      </h2>
      <p className="text-xs text-[var(--text-muted)] font-arabic-body mb-3">
        {t("مجلدات خاصة بك وحدك لتنظيم مفضلتك — لا يراها أحد غيرك")}
      </p>
      <div className="flex gap-2 mb-4">
        <input value={name} onChange={(e) => setName(e.target.value.slice(0, 80))}
          placeholder={t("اسم المجلد")} aria-label={t("اسم المجلد")}
          className="field flex-1" />
        <button type="button" onClick={create} disabled={!name.trim()}
          className="rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 font-arabic font-bold text-sm disabled:opacity-50">
          {t("إنشاء مجلد")}
        </button>
      </div>
      <div className="space-y-2">
        {folders.map((folder) => (
          <div key={folder.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <button type="button" onClick={() => openFolder(folder)}
                className="font-arabic font-bold text-[var(--text)]">
                {folder.name} ({folder.item_count})
              </button>
              <div className="flex gap-2 flex-wrap">
                <Action id={`folder-add-${folder.id}`}
                  onClick={() => perform(`folder-add-${folder.id}`, async () => {
                    for (const row of rows.slice(0, 60)) {
                      const listingId = safeId(row?.id);
                      if (listingId) {
                        await api.post(`/favorites/folders/${folder.id}/items/${listingId}`, null,
                          { params: { country_code: country } });
                      }
                    }
                  }, loadFolders)}>
                  {t("أضف مفضلتي الحالية")}
                </Action>
                <Action id={`folder-rename-${folder.id}`}
                  onClick={() => perform(`folder-rename-${folder.id}`, async () => {
                    if (!name.trim()) return;
                    await api.put(`/favorites/folders/${folder.id}`,
                      { name: name.trim(), country_code: country });
                    setName("");
                  }, loadFolders)}>
                  {t("إعادة تسمية")}
                </Action>
                <Action id={`folder-del-${folder.id}`} danger
                  onClick={() => perform(`folder-del-${folder.id}`,
                    () => api.delete(`/favorites/folders/${folder.id}`, { params: { country_code: country } }),
                    loadFolders)}>
                  <Trash2 className="w-4 h-4" />{t("حذف المجلد")}
                </Action>
              </div>
            </div>
            {openId === folder.id && (
              items.length ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mt-4">
                  {items.map((item) => (
                    <div key={item.id}>
                      <ListingCard listing={item} />
                      <div className="p-2">
                        <Action id={`folder-remove-${folder.id}-${item.id}`} danger
                          onClick={() => perform(`folder-remove-${folder.id}-${item.id}`,
                            () => api.delete(`/favorites/folders/${folder.id}/items/${item.id}`,
                              { params: { country_code: country } }),
                            () => { openFolder(folder); loadFolders(); })}>
                          {t("إزالة من المجلد")}
                        </Action>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-[var(--text-muted)] font-arabic-body mt-3">
                  {t("المجلد فارغ بعد")}
                </p>
              )
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
