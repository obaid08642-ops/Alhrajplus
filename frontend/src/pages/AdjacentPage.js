import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Camera, Palmtree } from "lucide-react";
import { toast as rawToast } from "sonner";
import api, { formatApiError as rawFormatApiError } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { useCountry } from "@/contexts/CountryContext";
import { tr as rawTr } from "@/contexts/I18nContext";
import ListingCard from "@/components/listings/ListingCard";
import { Novel2Hub } from "@/components/Novel2Bits";
import { Novel3Hub } from "@/components/Novel3Bits";
import {
    BUNDLE_STATUS_LABELS, DEAL_STATUS_LABELS, MATCH_REASON_LABELS,
    RENTAL_STATUS_LABELS, RESERVATION_STATUS_LABELS, labelOf as rawLabelOf,
} from "@/lib/adjacent";
import { confirmDialog as rawConfirmDialog, promptDialog as rawPromptDialog } from "@/lib/appDialog";

const BIDI_RE = /[\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c\ufeff\u{e0000}-\u{e007f}]/gu;
function safeStr(v, max = 300) { try { if (typeof v !== "string") return ""; return v.replace(BIDI_RE, "").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "").slice(0, max); } catch (_) { return ""; } }
function safeNum(v, max = 1e15) { try { if (typeof v === "boolean" || v == null || typeof v === "object") return 0; const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0; } catch (_) { return 0; } }
function safeSigned(v, max = 1e15) { try { if (typeof v === "boolean" || v == null || typeof v === "object") return 0; const n = Number(v); return Number.isFinite(n) ? Math.max(-max, Math.min(n, max)) : 0; } catch (_) { return 0; } }
function safeInt(v, max = 1e9) { return Math.floor(safeNum(v, max)); }
function safeId(v) { try { const s = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v : ""; return /^[A-Za-z0-9_-]{1,64}$/.test(s) && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : null; } catch (_) { return null; } }
function safeKey(v) { try { const s = typeof v === "string" ? v : ""; return /^[A-Za-z0-9_-]{1,64}$/.test(s) && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : ""; } catch (_) { return ""; } }
function isObj(v) { try { return !!v && typeof v === "object" && !Array.isArray(v); } catch (_) { return false; } }
function safeUrl(v) { try { const s = safeStr(v, 2048).trim(); if (!s || /[\s\\]/.test(s)) return ""; if (s.startsWith("/") && !s.startsWith("//")) return s; const u = new URL(s); return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password ? u.href : ""; } catch (_) { return ""; } }
function safeDateTime(v) { try { const s = safeStr(v, 64).trim(); if (!s) return ""; const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s); const d = new Date(s); if (Number.isNaN(d.getTime())) return ""; if (m) { const chk = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); if (chk.getUTCFullYear() !== +m[1] || chk.getUTCMonth() !== +m[2] - 1 || chk.getUTCDate() !== +m[3]) return ""; } return d.toISOString(); } catch (_) { return ""; } }
function safeDateOnly(v) { try { const s = safeStr(v, 10).trim(); const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s); if (!m) return ""; const chk = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); return chk.getUTCFullYear() === +m[1] && chk.getUTCMonth() === +m[2] - 1 && chk.getUTCDate() === +m[3] ? s : ""; } catch (_) { return ""; } }
function safeCountry(v) { try { const s = typeof v === "string" ? v : ""; return /^[A-Za-z]{2}$/.test(s) ? s.toUpperCase() : undefined; } catch (_) { return undefined; } }
function safeCurrency(v) { try { const s = typeof v === "string" ? v.trim().toUpperCase() : ""; return /^[A-Z]{3}$/.test(s) ? s : ""; } catch (_) { return ""; } }
function safePrimitives(raw, maxStr = 500) { const out = {}; try { if (!isObj(raw)) return out; for (const k of Object.keys(raw).slice(0, 100)) { if (k === "__proto__" || k === "constructor" || k === "prototype") continue; try { const v = raw[k]; if (typeof v === "string") out[k] = safeStr(v, maxStr); else if (typeof v === "number" && Number.isFinite(v)) out[k] = Math.max(-1e15, Math.min(v, 1e15)); else if (typeof v === "boolean" || v === null) out[k] = v; } catch (_) {} } } catch (_) {} return out; }
function cleanList(raw, cleaner, cap = 100) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) { arr = []; } for (const it of arr.slice(0, cap)) { let c = null; try { c = cleaner(it); } catch (_) { c = null; } const key = c && (c.id || c.key || c.deal_id); if (c && key && !seen.has(key)) { seen.add(key); out.push(c); } } return out; }
function tr(v) { try { const r = rawTr(v); return typeof r === "string" ? safeStr(r, 2000) : safeStr(v, 2000); } catch (_) { return safeStr(v, 2000); } }
const toast = { success: (v) => { try { rawToast.success(safeStr(v, 500)); } catch (_) {} }, error: (v) => { try { rawToast.error(safeStr(v, 500)); } catch (_) {} } };

function formatApiError(v) { try { const r = rawFormatApiError(v); return typeof r === "string" ? safeStr(r, 500) : ""; } catch (_) { return ""; } }
function labelOf(labels, key) { try { const k = safeKey(key); if (!k) return ""; const r = rawLabelOf(labels, k); return typeof r === "string" ? safeStr(r, 200) : ""; } catch (_) { return ""; } }
async function promptDialog(v, initial) { try { const r = await rawPromptDialog(safeStr(v, 500), safeStr(initial, 100)); return typeof r === "string" ? safeStr(r, 1000) : null; } catch (_) { return null; } }
async function confirmDialog(v) { try { return (await rawConfirmDialog(safeStr(v, 500))) === true; } catch (_) { return false; } }
function errDetail(err) { try { const d = err?.response?.data?.detail; return typeof d === "string" ? safeStr(d, 500) : null; } catch (_) { return null; } }
function cleanBundle(raw) { try { if (!isObj(raw)) return null; const id = safeId(raw.id); if (!id) return null;
  const pct = (v) => v == null ? null : Math.max(0, Math.min(100, safeNum(v, 100)));
  const subItems = []; for (const it of (Array.isArray(raw.items) ? raw.items : []).slice(0, 20)) { try { if (isObj(it)) subItems.push({ title: safeStr(it.title, 300) }); } catch (_) {} }
  return { id, items: subItems, status: safeKey(raw.status), role: safeKey(raw.role),
    subtotal: safeNum(raw.subtotal), total: safeNum(raw.total),
    discount_percent: pct(raw.discount_percent), counter_discount_percent: pct(raw.counter_discount_percent),
    currency_code: safeCurrency(raw.currency_code), message: safeStr(raw.message, 1000) }; } catch (_) { return null; } }
function cleanReservation(raw) { try { if (!isObj(raw)) return null; const id = safeId(raw.id); const listing_id = safeId(raw.listing_id); if (!id || !listing_id) return null;
  return { id, listing_id, listing_title: safeStr(raw.listing_title, 500), status: safeKey(raw.status), role: safeKey(raw.role),
    hold_hours: safeInt(raw.hold_hours, 8760), expires_at: safeDateTime(raw.expires_at), message: safeStr(raw.message, 1000) }; } catch (_) { return null; } }
function cleanRental(raw) { try { if (!isObj(raw)) return null; const id = safeId(raw.id); const listing_id = safeId(raw.listing_id); if (!id || !listing_id) return null;
  const phase = (v) => { const o = isObj(v) ? v : {}; return { mine_confirmed: o.mine_confirmed === true, other_confirmed: o.other_confirmed === true }; };
  return { id, listing_id, listing_title: safeStr(raw.listing_title, 500), status: safeKey(raw.status), role: safeKey(raw.role),
    start_date: safeDateOnly(raw.start_date), end_date: safeDateOnly(raw.end_date), days: safeInt(raw.days, 3650),
    total_estimate: safeNum(raw.total_estimate), currency_code: safeCurrency(raw.currency_code),
    handover: phase(raw.handover), return: phase(raw.return) }; } catch (_) { return null; } }
function cleanDealItem(raw) { try { if (!isObj(raw)) return null; const id = safeId(raw.id); const listing_id = safeId(raw.listing_id); if (!id || !listing_id) return null;
  return { id, listing_id, listing_title: safeStr(raw.listing_title, 500), status: safeKey(raw.status),
    initiator_id: safeId(raw.initiator_id), final_price: safeNum(raw.final_price),
    currency_code: safeCurrency(raw.currency_code), public_display: raw.public_display === true }; } catch (_) { return null; } }
function cleanItemsFor(tab, raw) {
  const cleaner = tab === "bundles" ? cleanBundle : tab === "reservations" ? cleanReservation
    : tab === "rentals" ? cleanRental : tab === "deals" ? cleanDealItem : null;
  return cleaner ? cleanList(raw, cleaner) : [];
}
function cleanCategory(raw) { try { if (!isObj(raw)) return null; const key = safeKey(raw.key); if (!key || key === "all") return null;
  return { key, name_ar: safeStr(raw.name_ar, 200), name_en: safeStr(raw.name_en, 200) }; } catch (_) { return null; } }
function cleanCategories(raw) { let arr = []; try { arr = Array.isArray(raw) ? raw : (isObj(raw) && Array.isArray(raw.items) ? raw.items : []); } catch (_) { arr = []; } return cleanList(arr, cleanCategory, 200); }
function cleanVacation(raw) { try { if (!isObj(raw)) return null;
  return { active: raw.active === true, ends_at: safeDateTime(raw.ends_at),
    paused_listings: safeInt(raw.paused_listings), message: safeStr(raw.message, 200),
    pause_notifications: typeof raw.pause_notifications === "boolean" ? raw.pause_notifications : undefined }; } catch (_) { return null; } }
function cleanListingCard(raw) { try { if (!isObj(raw)) return null; const id = safeId(raw.id); if (!id) return null;
  const out = safePrimitives(raw, 500);
  const images = []; const seenImg = new Set();
  for (const im of (Array.isArray(raw.images) ? raw.images : []).slice(0, 20)) { const u = safeUrl(im); if (u && !seenImg.has(u)) { seenImg.add(u); images.push(u); } }
  const reasons = []; const seenReason = new Set();
  for (const r of (Array.isArray(raw.match_reasons) ? raw.match_reasons : []).slice(0, 10)) { const k = safeKey(r); if (k && !seenReason.has(k)) { seenReason.add(k); reasons.push(k); } }
  let seller = null;
  try { if (isObj(raw.seller)) { seller = safePrimitives(raw.seller, 300); seller.name = safeStr(raw.seller.name, 200); seller.avatar_url = safeUrl(raw.seller.avatar_url); seller.verified = raw.seller.verified === true; } } catch (_) { seller = null; }
  return { ...out, id, title: safeStr(raw.title, 500), price: safeNum(raw.price),
    currency_code: safeCurrency(raw.currency_code), currency: safeCurrency(raw.currency),
    city: safeStr(raw.city, 200), category: safeKey(raw.category), images,
    match_reasons: reasons, seller,
    custom_fields: isObj(raw.custom_fields) ? safePrimitives(raw.custom_fields, 300) : {} }; } catch (_) { return null; } }
function cleanHistory(raw) { try { if (!isObj(raw)) return null;
  const agg = isObj(raw.aggregate) ? raw.aggregate : null;
  if (raw.available !== true || !agg) return { available: false, aggregate: null };
  return { available: true, aggregate: { median: safeNum(agg.median), p25: safeNum(agg.p25),
    p75: safeNum(agg.p75), samples: safeInt(agg.samples) } }; } catch (_) { return null; } }

// Final sweep Phase A hub: bundle offers, reservations, rental
// requests (photo verification), sold-price confirmations + gated
// history, vacation mode, and barter browse/matches. No payments:
// every tab records agreements for offline deals only.

const TABS = [
    ["bundles", "عروض الحزم"], // i18n-data: tr() key
    ["reservations", "الحجوزات"], // i18n-data: tr() key
    ["rentals", "طلبات الإيجار"], // i18n-data: tr() key
    ["deals", "تأكيدات الأسعار"], // i18n-data: tr() key
    ["vacation", "وضع الإجازة"], // i18n-data: tr() key
    ["barter", "المقايضة"], // i18n-data: tr() key
    ["dealtools", "أدوات الصفقة الآمنة"], // i18n-data: tr() key
    ["novel3", "أدوات الجدية والثقة"], // i18n-data: tr() key
];

const btn = "rounded-xl border border-[var(--border)] px-3 py-2 text-sm font-bold text-[var(--text)] min-h-11 disabled:opacity-60";
const btnPrimary = "rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-2 text-sm font-bold min-h-11 disabled:opacity-60";
const inputCls = "w-full min-h-12 bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)]";

function Card({ title, status, children, actions }) {
    return (
        <article className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 font-arabic">
            <div className="flex flex-wrap items-center gap-2 mb-2">
                <h3 className="flex-1 min-w-0 font-bold text-sm text-[var(--text)] line-clamp-1">
                    {safeStr(title, 500)}</h3>
                {status && (
                    <span className="rounded-full bg-[var(--primary)]/10 text-[var(--primary-text)] px-2 py-0.5 text-[12px] font-bold">
                        {safeStr(status, 200)}</span>
                )}
            </div>
            <div className="text-sm text-[var(--text-muted)] space-y-1">
                {children}</div>
            {actions && (
                <div className="flex flex-wrap gap-2 mt-3">{actions}</div>
            )}
        </article>
    );
}

export default function AdjacentPage() {
    let user = null, loading = true, rawCountry = null, params = null, setParams = () => {};
    try { const auth = useAuth(); user = isObj(auth?.user) ? auth.user : null; loading = auth?.loading === true; } catch (_) {}
    rawCountry = useCountry()?.country;
    const activeCountry = safeCountry(rawCountry);
    const nav = useNavigate();
    [params, setParams] = useSearchParams();
    let rawTab = null, rawListingParam = null;
    try { rawTab = params?.get("tab"); rawListingParam = params?.get("listing"); } catch (_) {}
    const tab = TABS.some(([k]) => k === rawTab) ? rawTab : "bundles";
    const userId = safeId(user?.id);
    const [items, setItems] = useState(null);
    const [busyId, setBusyId] = useState("");
    const [vacation, setVacation] = useState(null);
    const [vacEnds, setVacEnds] = useState("");
    const [vacMessage, setVacMessage] = useState("");
    const [vacPauseNotifs, setVacPauseNotifs] = useState(true);
    const [barterItems, setBarterItems] = useState(null);
    const [matchItems, setMatchItems] = useState(null);
    const [categories, setCategories] = useState([]);
    const [haveCat, setHaveCat] = useState("");
    const [wantCat, setWantCat] = useState("");
    const [historyCat, setHistoryCat] = useState("");
    const [history, setHistory] = useState(null);
    const [photoUrls, setPhotoUrls] = useState({});
    const seqRef = useRef(0);
    const busyRef = useRef(new Set());

    useEffect(() => {
        if (!loading && !user) nav(`/login?returnTo=${encodeURIComponent("/adjacent")}`, { replace: true });
    }, [loading, user, nav]);

    const endpoint = {
        bundles: "/bundle-offers/mine",
        reservations: "/reservations/mine",
        rentals: "/rental-requests/mine",
        deals: "/deal-confirmations/mine",
    }[tab];

    const load = useCallback(() => {
        if (!user) return;
        const seq = ++seqRef.current;
        if (endpoint) {
            setItems(null);
            api.get(endpoint).then((res) => {
                if (seqRef.current === seq) {
                    let rows = [];
                    try { rows = cleanItemsFor(tab, isObj(res?.data) ? res.data.items : null); } catch (_) { rows = []; }
                    setItems(rows);
                }
            }).catch(() => {
                if (seqRef.current === seq) setItems([]);
            });
        }
        if (tab === "vacation") {
            api.get("/users/me/vacation").then((res) => {
                if (seqRef.current !== seq) return;
                let cleaned = null;
                try { cleaned = cleanVacation(res?.data); } catch (_) { cleaned = null; }
                setVacation(cleaned);
                setVacMessage(cleaned?.message || "");
                setVacPauseNotifs(cleaned?.pause_notifications !== false);
            }).catch(() => { if (seqRef.current === seq) setVacation(null); });
        }
        if (tab === "barter" || tab === "deals") {
            api.get("/meta/categories", { params: { view: "summary" } }).then((res) => {
                if (seqRef.current !== seq) return;
                let rows = [];
                try { rows = cleanCategories(Array.isArray(res?.data) ? res.data : res?.data?.items); } catch (_) { rows = []; }
                setCategories(rows);
            }).catch(() => { if (seqRef.current === seq) setCategories([]); });
        }
        if (tab === "barter") {
            api.get("/barter/listings", {
                params: { limit: 20, country_code: activeCountry || undefined },
            }).then((res) => {
                if (seqRef.current === seq) {
                    let rows = [];
                    try { rows = cleanList(isObj(res?.data) ? res.data.items : null, cleanListingCard); } catch (_) { rows = []; }
                    setBarterItems(rows);
                }
            }).catch(() => { if (seqRef.current === seq) setBarterItems([]); });
        }
    }, [user, tab, endpoint, activeCountry]);

    useEffect(() => { load(); }, [load]);

    const act = async (id, run) => {
        const safeBusyId = safeId(id);
        if (!safeBusyId || typeof run !== "function") return null;
        if (busyRef.current.has(safeBusyId)) return null;
        busyRef.current.add(safeBusyId);
        setBusyId(safeBusyId);
        try {
            const result = await run();
            toast.success(tr("تم التحديث"));
            load();
            return result;
        } catch (err) {
            toast.error(formatApiError(errDetail(err))
                || tr("تعذر التحديث"));
            return null;
        } finally { busyRef.current.delete(safeBusyId); setBusyId(""); }
    };

    const counterBundle = async (item) => {
        const itemId = safeId(isObj(item) ? item.id : null);
        if (!itemId || busyRef.current.has(itemId)) return null;
        const pct = await promptDialog(tr("نسبة الخصم المضادة ٪"), "5");
        const cleanPct = safeStr(pct, 10).trim();
        if (!/^\d{1,3}(\.\d{1,2})?$/.test(cleanPct)) return null;
        const value = Number(cleanPct);
        if (!(value > 0 && value < 100)) return null;
        return act(itemId, () => api.post(`/bundle-offers/${itemId}/respond`,
            { action: "counter", counter_discount_percent: value }));
    };

    const saveVacation = async (e) => {
        try { e?.preventDefault(); } catch (_) {}
        if (busyRef.current.has("vacation")) return null;
        const failText = tr("تعذر تفعيل وضع الإجازة");
        const endsAt = safeDateTime(safeStr(vacEnds, 32).trim());
        const now = Date.now();
        if (!endsAt || new Date(endsAt).getTime() <= now
            || new Date(endsAt).getTime() > now + 366 * 24 * 3600 * 1000) {
            toast.error(failText);
            return null;
        }
        busyRef.current.add("vacation");
        setBusyId("vacation");
        try {
            const res = await api.put("/users/me/vacation", {
                ends_at: endsAt,
                message: safeStr(vacMessage, 200),
                pause_notifications: vacPauseNotifs === true,
            });
            let cleaned = null;
            try { cleaned = cleanVacation(res?.data); } catch (_) { cleaned = null; }
            setVacation(cleaned);
            toast.success(tr("فُعّل وضع الإجازة"));
            return cleaned;
        } catch (err) {
            toast.error(formatApiError(errDetail(err)) || failText);
            return null;
        } finally { busyRef.current.delete("vacation"); setBusyId(""); }
    };

    const endVacation = async () => {
        if (busyRef.current.has("vacation")) return null;
        busyRef.current.add("vacation");
        setBusyId("vacation");
        try {
            const res = await api.delete("/users/me/vacation");
            let cleaned = null;
            try { cleaned = cleanVacation(res?.data); } catch (_) { cleaned = null; }
            setVacation(cleaned);
            toast.success(tr("انتهى وضع الإجازة وعادت إعلاناتك"));
            return cleaned;
        } catch (err) {
            toast.error(formatApiError(errDetail(err))
                || tr("تعذر إنهاء وضع الإجازة"));
            return null;
        } finally { busyRef.current.delete("vacation"); setBusyId(""); }
    };

    const loadMatches = async (e) => {
        try { e?.preventDefault(); } catch (_) {}
        const have = safeKey(haveCat);
        const want = safeKey(wantCat);
        if (!have || !want || busyRef.current.has("matches")) return null;
        busyRef.current.add("matches");
        try {
            const res = await api.get("/barter/matches", {
                params: { have_category: have,
                          want_category: want,
                          country_code: activeCountry || undefined },
            });
            let rows = [];
            try { rows = cleanList(isObj(res?.data) ? res.data.items : null, cleanListingCard); } catch (_) { rows = []; }
            setMatchItems(rows);
            return rows;
        } catch (err) {
            toast.error(formatApiError(errDetail(err))
                || tr("تعذر جلب المطابقات"));
            setMatchItems([]);
            return null;
        } finally { busyRef.current.delete("matches"); }
    };

    const loadHistory = async (e) => {
        try { e?.preventDefault(); } catch (_) {}
        const category = safeKey(historyCat);
        if (!category || busyRef.current.has("history")) return null;
        busyRef.current.add("history");
        try {
            const res = await api.get("/sold-prices/history", {
                params: { category, country_code: activeCountry || undefined },
            });
            let cleaned = null;
            try { cleaned = cleanHistory(res?.data); } catch (_) { cleaned = null; }
            setHistory(cleaned);
            return cleaned;
        } catch (err) {
            toast.error(formatApiError(errDetail(err))
                || tr("تعذر جلب سجل الأسعار"));
            setHistory(null);
            return null;
        } finally { busyRef.current.delete("history"); }
    };

    const photoStep = (item, step) => {
        const itemId = safeId(isObj(item) ? item.id : null);
        if (!itemId || (step !== "handover" && step !== "return")) return null;
        const rawText = isObj(photoUrls) ? safeStr(photoUrls[itemId], 4000) : "";
        const urls = [];
        const seenUrl = new Set();
        for (const part of rawText.split(/\s+/).slice(0, 20)) {
            const u = safeUrl(part.trim());
            if (u && u.startsWith("https://") && !seenUrl.has(u)) { seenUrl.add(u); urls.push(u); }
            if (urls.length >= 10) break;
        }
        if (urls.length === 0) return null;
        return act(itemId, () => api.post(
            step === "handover"
                ? `/rental-requests/${itemId}/handover`
                : `/rental-requests/${itemId}/return`,
            { photo_urls: urls }));
    };

    return (
        <main className="max-w-3xl mx-auto px-3 sm:px-6 py-5 pb-6 font-arabic">
            <h1 className="text-xl font-black text-[var(--text)] mb-1">
                {tr("الحزم والحجز والإيجار والمقايضة")}
            </h1>
            <p className="text-sm text-[var(--text-muted)] mb-4">
                {tr("اتفاقات تُسجَّل هنا والدفع دائمًا خارج المنصة بين الطرفين — لا مدفوعات ولا حجز أموال.")}
            </p>
            <div className="flex gap-2 overflow-x-auto pb-2 mb-4"
                role="tablist">
                {TABS.map(([key, label]) => (
                    <button key={key} type="button" role="tab"
                        aria-selected={tab === key}
                        onClick={() => setParams({ tab: key })}
                        className={`shrink-0 rounded-full px-4 py-2 text-sm font-bold min-h-11 ${tab === key ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "border border-[var(--border)] text-[var(--text)]"}`}>
                        {tr(label)}
                    </button>
                ))}
            </div>

            {tab === "dealtools" && (
                <Novel2Hub user={user} countryCode={activeCountry}
                    initialListingId={safeId(rawListingParam) || ""} />
            )}
            {tab === "novel3" && (
                <Novel3Hub user={user} countryCode={activeCountry} />
            )}

            {endpoint && (items === null ? (
                <p className="text-sm text-[var(--text-muted)]">
                    {tr("جارٍ التحميل...")}</p>
            ) : items.length === 0 ? (
                <p className="text-sm text-[var(--text-muted)]">
                    {tr("لا عناصر هنا بعد")}</p>
            ) : (
                <div className="space-y-3">
                    {tab === "bundles" && items.map((item) => (
                        <Card key={item.id}
                            title={(Array.isArray(item.items) ? item.items : []).map(
                                (i) => safeStr(i?.title, 300)).join(" + ")}
                            status={tr(labelOf(
                                BUNDLE_STATUS_LABELS, item.status) || "")}
                            actions={<>
                                {item.status === "pending"
                                    && item.role === "seller" && (<>
                                    <button type="button" className={btnPrimary}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/bundle-offers/${item.id}/respond`, { action: "accept" }))}>
                                        {tr("قبول الحزمة")}</button>
                                    <button type="button" className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => counterBundle(item)}>
                                        {tr("عرض مضاد")}</button>
                                    <button type="button" className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/bundle-offers/${item.id}/respond`, { action: "reject" }))}>
                                        {tr("رفض")}</button>
                                </>)}
                                {item.status === "countered"
                                    && item.role === "buyer" && (<>
                                    <button type="button" className={btnPrimary}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/bundle-offers/${item.id}/respond`, { action: "accept" }))}>
                                        {tr("قبول العرض المضاد")}</button>
                                    <button type="button" className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/bundle-offers/${item.id}/respond`, { action: "reject" }))}>
                                        {tr("رفض")}</button>
                                </>)}
                                {["pending", "countered"].includes(item.status)
                                    && item.role === "buyer" && (
                                    <button type="button" className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/bundle-offers/${item.id}/respond`, { action: "cancel" }))}>
                                        {tr("إلغاء العرض")}</button>
                                )}
                            </>}>
                            <p>{tr("المجموع قبل الخصم")}: {Number(item.subtotal).toLocaleString()}
                                {" · "}{tr("الخصم")}: {item.counter_discount_percent ?? item.discount_percent}٪
                                {" · "}{tr("الإجمالي المتفق عليه")}: <b className="text-[var(--text)]">
                                    {Number(item.total).toLocaleString()} {item.currency_code || ""}</b></p>
                            {item.message && <p>{item.message}</p>}
                        </Card>
                    ))}
                    {tab === "reservations" && items.map((item) => (
                        <Card key={item.id} title={item.listing_title}
                            status={tr(labelOf(
                                RESERVATION_STATUS_LABELS,
                                item.status) || "")}
                            actions={<>
                                <Link className={btn}
                                    to={`/listing/${item.listing_id}`}>
                                    {tr("عرض الإعلان")}</Link>
                                {item.status === "requested"
                                    && item.role === "seller" && (<>
                                    <button type="button" className={btnPrimary}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/reservations/${item.id}/respond`, { action: "accept" }))}>
                                        {tr("قبول الحجز")}</button>
                                    <button type="button" className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/reservations/${item.id}/respond`, { action: "reject" }))}>
                                        {tr("رفض")}</button>
                                </>)}
                                {item.status === "reserved"
                                    && item.role === "seller" && (<>
                                    <button type="button" className={btnPrimary}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/reservations/${item.id}/respond`, { action: "complete" }))}>
                                        {tr("اكتملت الصفقة")}</button>
                                    <button type="button" className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/reservations/${item.id}/respond`, { action: "release" }))}>
                                        {tr("تحرير الحجز")}</button>
                                </>)}
                                {["requested", "reserved"].includes(item.status)
                                    && item.role === "buyer" && (
                                    <button type="button" className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/reservations/${item.id}/respond`, { action: "cancel" }))}>
                                        {tr("إلغاء الحجز")}</button>
                                )}
                            </>}>
                            <p>{tr("مدة الحجز")}: {item.hold_hours} {tr("ساعة")}
                                {safeDateTime(item.expires_at)
                                    ? ` · ${tr("ينتهي")}: ${new Date(safeDateTime(item.expires_at)).toLocaleString()}`
                                    : ""}</p>
                            {item.message && <p>{item.message}</p>}
                        </Card>
                    ))}
                    {tab === "rentals" && items.map((item) => (
                        <Card key={item.id} title={item.listing_title}
                            status={tr(labelOf(
                                RENTAL_STATUS_LABELS, item.status) || "")}
                            actions={<>
                                <Link className={btn}
                                    to={`/listing/${item.listing_id}`}>
                                    {tr("عرض الإعلان")}</Link>
                                {item.status === "requested"
                                    && item.role === "owner" && (<>
                                    <button type="button" className={btnPrimary}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/rental-requests/${item.id}/respond`, { action: "accept" }))}>
                                        {tr("قبول الإيجار")}</button>
                                    <button type="button" className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/rental-requests/${item.id}/respond`, { action: "reject" }))}>
                                        {tr("رفض")}</button>
                                </>)}
                                {["requested", "accepted"].includes(item.status)
                                    && (item.role === "renter"
                                        || item.status === "accepted") && (
                                    <button type="button" className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/rental-requests/${item.id}/respond`, { action: "cancel" }))}>
                                        {tr("إلغاء")}</button>
                                )}
                            </>}>
                            <p>{item.start_date} ← {item.end_date}
                                {" · "}{item.days} {tr("يوم")}
                                {" · "}{tr("الإجمالي التقديري")}: <b className="text-[var(--text)]">
                                    {Number(item.total_estimate).toLocaleString()} {item.currency_code || ""}</b></p>
                            <p>{tr("التسليم بالصور")}: {item.handover?.mine_confirmed ? tr("أكّدت") : tr("لم تؤكد بعد")}
                                {" / "}{item.handover?.other_confirmed ? tr("أكّد الطرف الآخر") : tr("بانتظار الطرف الآخر")}
                                {" · "}{tr("الإرجاع بالصور")}: {item.return?.mine_confirmed ? tr("أكّدت") : tr("لم تؤكد بعد")}
                                {" / "}{item.return?.other_confirmed ? tr("أكّد الطرف الآخر") : tr("بانتظار الطرف الآخر")}</p>
                            {["accepted", "handover_pending", "active",
                              "return_pending"].includes(item.status) && (
                                <div className="pt-2">
                                    <label className="flex items-center gap-1 text-sm font-bold text-[var(--text)] mb-1">
                                        <Camera className="w-4 h-4" />
                                        {tr("روابط صور الحالة (رابط في كل سطر)")}
                                    </label>
                                    <textarea aria-label={tr("روابط صور الحالة (رابط في كل سطر)")} rows={2}
                                        value={safeStr(photoUrls[item.id], 4000)}
                                        onChange={(e) => setPhotoUrls(
                                            (prev) => ({
                                                ...(isObj(prev) ? prev : {}),
                                                [item.id]: safeStr(e.target.value, 4000) }))}
                                        className={inputCls} dir="ltr"
                                        placeholder="https://…" />
                                    <div className="flex gap-2 mt-2">
                                        {["accepted", "handover_pending"]
                                            .includes(item.status)
                                            && !item.handover?.mine_confirmed && (
                                            <button type="button" className={btnPrimary}
                                                disabled={busyId === item.id}
                                                onClick={() => photoStep(item, "handover")}>
                                                {tr("تأكيد التسليم بالصور")}</button>
                                        )}
                                        {["active", "return_pending"]
                                            .includes(item.status)
                                            && !item.return?.mine_confirmed && (
                                            <button type="button" className={btnPrimary}
                                                disabled={busyId === item.id}
                                                onClick={() => photoStep(item, "return")}>
                                                {tr("تأكيد الإرجاع بالصور")}</button>
                                        )}
                                    </div>
                                </div>
                            )}
                        </Card>
                    ))}
                    {tab === "deals" && items.map((item) => (
                        <Card key={item.id} title={item.listing_title}
                            status={tr(labelOf(
                                DEAL_STATUS_LABELS, item.status) || "")}
                            actions={<>
                                <Link className={btn}
                                    to={`/listing/${item.listing_id}`}>
                                    {tr("عرض الإعلان")}</Link>
                                {item.status === "pending"
                                    && item.initiator_id !== userId && (<>
                                    <button type="button" className={btnPrimary}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/deal-confirmations/${item.id}/respond`, { action: "confirm",
                                              final_price: item.final_price,
                                              consent_public: true }))}>
                                        {tr("تأكيد نفس السعر")}</button>
                                    <button type="button" className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/deal-confirmations/${item.id}/respond`, { action: "reject" }))}>
                                        {tr("رفض")}</button>
                                </>)}
                                {item.status === "pending"
                                    && item.initiator_id === userId && (
                                    <button type="button" className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/deal-confirmations/${item.id}/respond`, { action: "cancel" }))}>
                                        {tr("إلغاء التأكيد")}</button>
                                )}
                            </>}>
                            <p>{tr("السعر النهائي")}: <b className="text-[var(--text)]">
                                {Number(item.final_price).toLocaleString()} {item.currency_code || ""}</b>
                                {item.public_display
                                    ? ` · ${tr("معروض علنًا بموافقة الطرفين")}` : ""}</p>
                        </Card>
                    ))}
                </div>
            ))}

            {tab === "deals" && (
                <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 mt-4 font-arabic">
                    <h2 className="font-black text-[var(--text)] mb-1">
                        {tr("سجل أسعار البيع المؤكدة")}</h2>
                    <p className="text-sm text-[var(--text-muted)] mb-3">
                        {tr("يظهر الوسيط فقط عند توفر صفقات مؤكدة من الطرفين بما يكفي في دولتك — دون أسماء أو أسعار فردية.")}
                    </p>
                    <form onSubmit={loadHistory} className="flex gap-2">
                        <select required value={historyCat}
                            onChange={(e) => setHistoryCat(safeKey(e.target.value))}
                            className={inputCls}
                            aria-label={tr("الفئة")}>
                            <option value="">{tr("اختر الفئة")}</option>
                            {categories.map((c) => (
                                <option key={c.key} value={c.key}>
                                    {c.name_ar || c.name_en || c.key}</option>
                            ))}
                        </select>
                        <button type="submit" className={btnPrimary}>{tr("عرض")}</button>
                    </form>
                    {history && (history.available ? (
                        <p className="text-sm text-[var(--text-muted)] mt-3">
                            {tr("الوسيط")}: <b className="text-[var(--text)]">
                                {Number(history.aggregate.median).toLocaleString()}</b>
                            {" · "}{tr("النطاق الأوسط")}: {Number(history.aggregate.p25).toLocaleString()}
                            –{Number(history.aggregate.p75).toLocaleString()}
                            {" · "}{history.aggregate.samples} {tr("صفقة مؤكدة")}
                        </p>
                    ) : (
                        <p className="text-sm text-[var(--text-muted)] mt-3">
                            {tr("لا توجد صفقات مؤكدة كافية بعد لعرض سجل موثوق لهذه الفئة في دولتك.")}
                        </p>
                    ))}
                </section>
            )}

            {tab === "vacation" && (
                <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 font-arabic">
                    <h2 className="flex items-center gap-2 font-black text-[var(--text)] mb-1">
                        <Palmtree className="w-5 h-5 text-[var(--primary-text)]" />
                        {tr("وضع الإجازة")}
                    </h2>
                    <p className="text-sm text-[var(--text-muted)] mb-3">
                        {tr("يوقف إعلاناتك النشطة في دولتك الحالية (عدا المزادات المباشرة) ويصمت الإشعارات غير الأساسية حتى موعد عودتك، ثم تعود تلقائيًا.")}
                    </p>
                    {vacation?.active ? (
                        <div className="space-y-3">
                            <p className="text-sm text-[var(--text)]">
                                {tr("مفعّل حتى")}: {safeDateTime(vacation.ends_at) ? new Date(safeDateTime(vacation.ends_at)).toLocaleString() : ""}
                                {" · "}{tr("إعلانات موقوفة")}: {vacation.paused_listings}
                            </p>
                            {vacation.message && (
                                <p className="text-sm text-[var(--text-muted)]">
                                    {vacation.message}</p>
                            )}
                            <button type="button" className={btnPrimary}
                                disabled={busyId === "vacation"}
                                onClick={endVacation}>
                                {tr("إنهاء الإجازة الآن واستئناف الإعلانات")}
                            </button>
                        </div>
                    ) : (
                        <form onSubmit={saveVacation} className="space-y-3">
                            <label className="block text-sm font-bold text-[var(--text)]">
                                {tr("موعد العودة")}
                                <input required type="datetime-local"
                                    value={safeStr(vacEnds, 32)}
                                    onChange={(e) => setVacEnds(safeStr(e.target.value, 32))}
                                    className={inputCls} />
                            </label>
                            <label className="block text-sm font-bold text-[var(--text)]">
                                {tr("رسالة للزوار (اختياري)")}
                                <input aria-label={tr("في إجازة — أرد عند العودة")} value={safeStr(vacMessage, 200)} maxLength={200}
                                    onChange={(e) => setVacMessage(safeStr(e.target.value, 200))}
                                    className={inputCls}
                                    placeholder={tr("في إجازة — أرد عند العودة")} />
                            </label>
                            <label className="flex items-center gap-2 text-sm text-[var(--text)]">
                                <input type="checkbox"
                                    checked={vacPauseNotifs === true}
                                    onChange={(e) => setVacPauseNotifs(e.target.checked === true)}
                                    className="w-5 h-5" />
                                {tr("إيقاف الإشعارات غير الأساسية أثناء الإجازة")}
                            </label>
                            <button type="submit" className={btnPrimary}
                                disabled={busyId === "vacation"}>
                                {tr("تفعيل وضع الإجازة")}
                            </button>
                        </form>
                    )}
                </section>
            )}

            {tab === "barter" && (
                <div className="space-y-4">
                    <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 font-arabic">
                        <h2 className="font-black text-[var(--text)] mb-1">
                            {tr("مطابقات المقايضة")}</h2>
                        <p className="text-sm text-[var(--text-muted)] mb-3">
                            {tr("من عنده ما تريد ويريد ما عندك — في دولتك فقط.")}
                        </p>
                        <form onSubmit={loadMatches}
                            className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                            <select required value={haveCat}
                                onChange={(e) => setHaveCat(safeKey(e.target.value))}
                                className={inputCls}
                                aria-label={tr("عندي")}>
                                <option value="">{tr("عندي — الفئة")}</option>
                                {categories.map((c) => (
                                    <option key={c.key} value={c.key}>
                                        {c.name_ar || c.name_en || c.key}</option>
                                ))}
                            </select>
                            <select required value={wantCat}
                                onChange={(e) => setWantCat(safeKey(e.target.value))}
                                className={inputCls}
                                aria-label={tr("أريد بدلًا")}>
                                <option value="">{tr("أريد بدلًا — الفئة")}</option>
                                {categories.map((c) => (
                                    <option key={c.key} value={c.key}>
                                        {c.name_ar || c.name_en || c.key}</option>
                                ))}
                            </select>
                            <button type="submit" className={btnPrimary}>
                                {tr("ابحث عن مطابقات")}</button>
                        </form>
                        {matchItems && (matchItems.length === 0 ? (
                            <p className="text-sm text-[var(--text-muted)] mt-3">
                                {tr("لا مطابقات بعد — انشر إعلان مقايضة ليجدك الآخرون.")}
                            </p>
                        ) : (
                            <div className="grid grid-cols-2 gap-3 mt-3">
                                {matchItems.map((item) => (
                                    <div key={item.id}>
                                        <ListingCard listing={item} />
                                        <p className="text-[12px] text-[var(--text-muted)] mt-1">
                                            {(item.match_reasons || [])
                                                .map((r) => tr(labelOf(
                                                    MATCH_REASON_LABELS, r) || ""))
                                                .filter(Boolean).join(" · ")}
                                        </p>
                                    </div>
                                ))}
                            </div>
                        ))}
                    </section>
                    <section>
                        <h2 className="font-black text-[var(--text)] mb-2 font-arabic">
                            {tr("أحدث إعلانات المقايضة")}</h2>
                        {barterItems === null ? (
                            <p className="text-sm text-[var(--text-muted)]">
                                {tr("جارٍ التحميل...")}</p>
                        ) : barterItems.length === 0 ? (
                            <p className="text-sm text-[var(--text-muted)]">
                                {tr("لا إعلانات مقايضة بعد في دولتك")}</p>
                        ) : (
                            <div className="grid grid-cols-2 gap-3">
                                {barterItems.map((item) => (
                                    <ListingCard key={item.id}
                                        listing={item} />
                                ))}
                            </div>
                        )}
                    </section>
                </div>
            )}
        </main>
    );
}
