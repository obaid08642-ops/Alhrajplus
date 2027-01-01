import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Icon } from "../components/ui";
import { toast as rawToast } from "sonner";
import api, { formatApiError as rawFormatApiError } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { useCountry } from "@/contexts/CountryContext";
import { tr as rawTr } from "@/contexts/I18nContext";
import {
    BLIND_RATING_STATUS_LABELS, LICENCE_TYPE_LABELS,
    SELLER_OFFER_STATUS_LABELS, SERIOUSNESS_EVENT_LABELS,
    SERIOUSNESS_LEVEL_LABELS, TRANSPARENCY_METRIC_LABELS,
    VERIFICATION_LEVEL_LABELS, VERIFICATION_STATUS_LABELS,
    VERIFICATION_TIER_LABELS, labelOf as rawLabelOf,
} from "@/lib/trustSweep";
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
function cleanLabelEntries(raw) { const out = []; try { if (!isObj(raw)) return out; for (const k of Object.keys(raw).slice(0, 50)) { const key = safeKey(k); if (!key) continue; try { const v = raw[k]; if (typeof v === "string") out.push([key, safeStr(v, 200)]); } catch (_) {} } } catch (_) {} return out; }
const LICENCE_TYPES = cleanLabelEntries(typeof LICENCE_TYPE_LABELS !== "undefined" ? LICENCE_TYPE_LABELS : null);
function cleanDeal(raw) { try { if (!isObj(raw)) return null; const id = safeId(raw.id); if (!id) return null; const d = isObj(raw.delivery) ? raw.delivery : {};
  return { id, listing_title: safeStr(raw.listing_title, 500), status: safeKey(raw.status),
    delivery: { state: safeKey(d.state), blind_rating_open: d.blind_rating_open === true, blind_rating_closes_at: safeDateTime(d.blind_rating_closes_at) } }; } catch (_) { return null; } }
function cleanAwaiting(raw) { try { if (!isObj(raw)) return null; const deal_id = safeId(raw.deal_id); if (!deal_id) return null;
  return { deal_id, listing_title: safeStr(raw.listing_title, 500) }; } catch (_) { return null; } }
function cleanRatingItem(raw) { try { if (!isObj(raw)) return null; const id = safeId(raw.id); if (!id) return null;
  const stars = typeof raw.stars === "number" && Number.isInteger(raw.stars) && raw.stars >= 1 && raw.stars <= 5 ? raw.stars : null;
  const created = typeof raw.created_at === "number" && Number.isFinite(raw.created_at) ? new Date(raw.created_at).toISOString() : safeDateTime(raw.created_at);
  return { id, listing_title: safeStr(raw.listing_title, 500), status: safeKey(raw.status), mine: raw.mine === true, stars, comment: safeStr(raw.comment, 1000), created_at: created, edited: raw.edited === true }; } catch (_) { return null; } }
function cleanEvent(raw) { try { if (!isObj(raw)) return null; const key = safeId(raw.key); if (!key) return null;
  return { key, kind: safeKey(raw.kind), weight: safeSigned(raw.weight, 1000), listing_title: safeStr(raw.listing_title, 500),
    at: safeDateTime(raw.at), excluded_by_appeal: raw.excluded_by_appeal === true, appeal_status: safeKey(raw.appeal_status) }; } catch (_) { return null; } }
function cleanLevel(raw) { try { if (!isObj(raw)) return null; const key = safeKey(raw.key); if (!key) return null;
  return { key, status: safeKey(raw.status), number_masked: safeStr(raw.number_masked, 60), expires_at: safeDateTime(raw.expires_at) }; } catch (_) { return null; } }
function cleanSellerOffer(raw) { try { if (!isObj(raw)) return null; const id = safeId(raw.id); const listing_id = safeId(raw.listing_id); if (!id || !listing_id) return null;
  return { id, listing_id, listing_title: safeStr(raw.listing_title, 500), status: safeKey(raw.status), role: safeKey(raw.role),
    amount: safeNum(raw.amount), asking_price: safeNum(raw.asking_price),
    discount_percent: Math.max(0, Math.min(100, safeNum(raw.discount_percent, 100))),
    currency_code: safeCurrency(raw.currency_code), message: safeStr(raw.message, 1000), expires_at: safeDateTime(raw.expires_at) }; } catch (_) { return null; } }
function cleanMetric(raw) { try { if (!isObj(raw)) return null; const key = safeKey(raw.key); if (!key) return null;
  const isRate = key.endsWith("_rate") || key.endsWith("_share");
  return { key, available: raw.available === true, value: isRate ? Math.max(0, Math.min(1, safeNum(raw.value, 1))) : safeNum(raw.value, 1e9),
    sample: safeInt(raw.sample), gate_min_sample: safeInt(raw.gate_min_sample) }; } catch (_) { return null; } }
const COUNT_KEYS = ["active_listings", "active_sellers", "confirmed_deals", "delivered_deals", "revealed_blind_ratings", "auto_rejected_offers", "fresh_possession_badges", "closed_reports"];
function cleanCounts(raw) { const out = {}; if (!isObj(raw)) return out; for (const k of COUNT_KEYS) { try { if (raw[k] != null) out[k] = safeInt(raw[k]); } catch (_) {} } return out; }
function emptyTrustData(tab) {
  if (tab === "seriousness") return { available: false, level: "", score: 0, positive_events: 0, negative_events: 0, events: [] };
  if (tab === "verification") return { tier: "", levels: [] };
  if (tab === "seller-offers") return { items: [] };
  if (tab === "transparency") return { counts: {}, metrics: [] };
  return { awaiting_my_rating: [], items: [] };
}
function cleanTrustData(tab, raw) { try { if (!isObj(raw)) return null;
  if (tab === "seriousness") return { available: raw.available === true, level: safeKey(raw.level),
    score: Math.max(0, Math.min(100, safeNum(raw.score, 100))), positive_events: safeInt(raw.positive_events),
    negative_events: safeInt(raw.negative_events), events: cleanList(raw.events, cleanEvent) };
  if (tab === "verification") return { tier: safeKey(raw.tier), levels: cleanList(raw.levels, cleanLevel) };
  if (tab === "seller-offers") return { items: cleanList(raw.items, cleanSellerOffer) };
  if (tab === "transparency") return { counts: cleanCounts(raw.counts), metrics: cleanList(raw.metrics, cleanMetric) };
  return { awaiting_my_rating: cleanList(raw.awaiting_my_rating, cleanAwaiting), items: cleanList(raw.items, cleanRatingItem) };
} catch (_) { return null; } }

// Final sweep Phase B hub: blind ratings after delivery PIN,
// seriousness record + appeal, tiered verification levels,
// seller offers to interested users, and per-country trust
// transparency. No payments: agreements only, money stays offline.

const TABS = [
    ["ratings", "التقييم الأعمى"], // i18n-data: tr() key
    ["seriousness", "سجل الجدية"], // i18n-data: tr() key
    ["verification", "مستويات التوثيق"], // i18n-data: tr() key
    ["seller-offers", "عروض البائعين"], // i18n-data: tr() key
    ["transparency", "شفافية الثقة"], // i18n-data: tr() key
];

const btn = "rounded-xl border border-[var(--border)] px-3 py-2 text-sm font-bold text-[var(--text)] min-h-11 disabled:opacity-60";
const btnPrimary = "rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-2 text-sm font-bold min-h-11 disabled:opacity-60";
const inputCls = "w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)]";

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

const fmtDate = (iso) => {
    const clean = safeDateTime(iso);
    if (!clean) return "";
    try { return new Date(clean).toLocaleString(); } catch (_) { return ""; }
};

export default function TrustPage({ initialTab } = {}) {
    let user = null, loading = true, rawCountry = null, params = null, setParams = () => {};
    try { const auth = useAuth(); user = isObj(auth?.user) ? auth.user : null; loading = auth?.loading === true; } catch (_) {}
    rawCountry = useCountry()?.country;
    const activeCountry = safeCountry(rawCountry);
    const nav = useNavigate();
    [params, setParams] = useSearchParams();
    let rawTab = null;
    try { rawTab = params?.get("tab"); } catch (_) { rawTab = null; }
    // /trust-transparency alias passes initialTab so it opens the
    // public transparency tab instead of duplicating /trust and
    // bouncing guests to login (defect-hunt 2026-12-31).
    const tab = TABS.some(([k]) => k === rawTab) ? rawTab
        : TABS.some(([k]) => k === initialTab) ? initialTab : "ratings";
    const [data, setData] = useState(null);
    const [loadError, setLoadError] = useState(false);
    const [myBadges, setMyBadges] = useState(null);
    const [deals, setDeals] = useState([]);
    const [busyId, setBusyId] = useState("");
    const [pinShown, setPinShown] = useState({});
    const [pinInputs, setPinInputs] = useState({});
    const [ratingForms, setRatingForms] = useState({});
    const [licenceForm, setLicenceForm] = useState({
        licence_type: "commercial", licence_number: "",
        expires_at: "",
    });
    const seqRef = useRef(0);
    const busyRef = useRef(new Set());

    useEffect(() => {
        if (!loading && !user && tab !== "transparency") {
            nav(`/login?returnTo=${encodeURIComponent(`/trust?tab=${tab}`)}`, { replace: true });
        }
    }, [loading, user, tab, nav]);

    const load = useCallback(() => {
        const seq = ++seqRef.current;
        setData(null);
        setLoadError(false);
        const done = (value) => {
            if (seqRef.current === seq) setData(value);
        };
        if (tab === "transparency") {
            api.get("/trust/transparency", {
                params: { country_code: activeCountry || undefined },
            }).then((res) => { let cleaned = null; try { cleaned = cleanTrustData(tab, res?.data); } catch (_) {} done(cleaned || emptyTrustData(tab)); })
                .catch(() => { if (seqRef.current === seq) setLoadError(true); done(emptyTrustData(tab)); });
            return;
        }
        if (!user) { done(emptyTrustData(tab)); return; }
        const endpoint = {
            ratings: "/deal-ratings/mine",
            seriousness: "/users/me/seriousness",
            verification: "/users/me/verification",
            "seller-offers": "/seller-offers/mine",
        }[tab];
        api.get(endpoint).then((res) => { let cleaned = null; try { cleaned = cleanTrustData(tab, res?.data); } catch (_) {} done(cleaned || emptyTrustData(tab)); })
            .catch(() => { if (seqRef.current === seq) setLoadError(true); done(emptyTrustData(tab)); });
        if (tab === "verification") {
            api.get("/trust/badges/me")
                .then((res) => {
                    if (seqRef.current !== seq) return;
                    const rows = Array.isArray(res?.data?.badges) ? res.data.badges : [];
                    setMyBadges({
                        tier: safeKey(res?.data?.tier),
                        score: Math.max(0, Math.min(100, safeNum(res?.data?.score, 100))),
                        privacy: safeStr(res?.data?.privacy_ar, 1000),
                        badges: rows.slice(0, 20).map((b) => ({
                            key: safeKey(b?.key),
                            label: safeStr(b?.label_ar, 200),
                            meaning: safeStr(b?.meaning_ar, 1000),
                            earned: b?.earned === true,
                            expires_at: safeDateTime(b?.expires_at),
                        })).filter((b) => b.key),
                    });
                })
                .catch(() => { if (seqRef.current === seq) setMyBadges(null); });
        }
        if (tab === "ratings") {
            api.get("/deal-confirmations/mine")
                .then((res) => {
                    if (seqRef.current === seq) {
                        let rows = [];
                        try { rows = cleanList(isObj(res?.data) ? res.data.items : null, cleanDeal); } catch (_) { rows = []; }
                        setDeals(rows.filter((x) => x.status === "confirmed"));
                    }
                }).catch(() => { if (seqRef.current === seq) setDeals([]); });
        }
    }, [user, tab, activeCountry]);

    useEffect(() => { load(); }, [load]);

    const act = async (id, run, successKey) => {
        const safeBusyId = safeId(id);
        if (!safeBusyId || typeof run !== "function") return null;
        if (busyRef.current.has(safeBusyId)) return null;
        busyRef.current.add(safeBusyId);
        setBusyId(safeBusyId);
        try {
            const result = await run();
            toast.success(tr(safeStr(successKey, 500) || "تم التحديث"));
            load();
            return result;
        } catch (err) {
            toast.error(formatApiError(errDetail(err))
                || tr("تعذر التحديث"));
            return null;
        } finally { busyRef.current.delete(safeBusyId); setBusyId(""); }
    };

    const mintPin = async (deal) => {
        const dealId = safeId(isObj(deal) ? deal.id : null);
        if (!dealId) return null;
        const result = await act(dealId, async () => {
            const res = await api.post(
                `/deal-confirmations/${dealId}/delivery-pin`, {});
            const rawPin = isObj(res?.data) ? res.data.pin : null;
            const pin = typeof rawPin === "number" && Number.isInteger(rawPin) ? String(rawPin)
                : typeof rawPin === "string" ? rawPin.trim() : "";
            if (/^\d{4,8}$/.test(pin)) {
                setPinShown((prev) => ({ ...(isObj(prev) ? prev : {}), [dealId]: pin }));
            }
            return res?.data;
        }, "أُنشئ رمز التسليم — شاركه عند التسليم فقط");
        return result;
    };

    const confirmDelivery = (deal) => {
        const dealId = safeId(isObj(deal) ? deal.id : null);
        if (!dealId) return null;
        const pin = safeStr(isObj(pinInputs) ? pinInputs[dealId] : "", 6).trim();
        if (!/^\d{6}$/.test(pin)) return null;
        return act(dealId, () => api.post(
            `/deal-confirmations/${dealId}/delivery-confirm`, { pin }),
            "تأكد التسليم — قيّم الآن تقييمًا أعمى"); // i18n-data: tr() key (act successKey)
    };

    const submitRating = (awaiting) => {
        const dealId = safeId(isObj(awaiting) ? awaiting.deal_id : null);
        if (!dealId) return null;
        const form = isObj(ratingForms) && isObj(ratingForms[dealId]) ? ratingForms[dealId] : {};
        const stars = typeof form.stars === "number" && Number.isInteger(form.stars)
            && form.stars >= 1 && form.stars <= 5 ? form.stars : 0;
        if (!stars) return null; // P12: never a default 5-star rating
        return act(dealId, () => api.post(
            `/deal-confirmations/${dealId}/blind-rating`, {
                stars,
                comment: safeStr(form.comment, 500),
                would_deal_again: typeof form.would_deal_again === "boolean" ? form.would_deal_again : null,
            }), "أُرسل تقييمك مخفيًا");
    };

    // P12 U-021: author edits/deletes own blind rating (hidden or
    // revealed); the backend syncs the public copy and aggregate.
    const editOwnRating = (item, stars) => {
        const ratingId = safeId(isObj(item) ? item.id : null);
        if (!ratingId || !Number.isInteger(stars) || stars < 1 || stars > 5) return null;
        return act(ratingId, () => api.patch(`/deal-ratings/${ratingId}`, {
            stars, comment: safeStr(item.comment, 500),
        }), tr("عُدّل تقييمك"));
    };
    const deleteOwnRating = async (item) => {
        const ratingId = safeId(isObj(item) ? item.id : null);
        if (!ratingId) return null;
        if (!(await confirmDialog(tr("حذف تقييمك نهائيًا؟")))) return null;
        return act(ratingId, () => api.delete(`/deal-ratings/${ratingId}`),
            tr("حُذف تقييمك"));
    };

    const appealEvent = async (event) => {
        const eventKey = safeId(isObj(event) ? event.key : null);
        if (!eventKey || busyRef.current.has(eventKey)) return null;
        const reason = await promptDialog(tr("سبب الاعتراض على هذا الحدث"));
        const cleanReason = safeStr(reason, 1000).trim();
        if (!cleanReason) return null;
        return act(eventKey, () => api.post(
            "/users/me/seriousness/appeals",
            { event_key: eventKey, reason: cleanReason }),
            "أُرسل الاعتراض للمراجعة"); // i18n-data: tr() key (act successKey)
    };

    const submitLicence = (e) => {
        try { e?.preventDefault(); } catch (_) {}
        const form = isObj(licenceForm) ? licenceForm : {};
        const licenceType = safeKey(form.licence_type);
        const licenceNumber = safeStr(form.licence_number, 60).trim();
        const expires = safeDateOnly(form.expires_at);
        if (!LICENCE_TYPES.some(([k]) => k === licenceType) || !licenceNumber) return null;
        if (form.expires_at && !expires) return null;
        return act("licence", () => api.post(
            "/users/me/licence-declaration", {
                licence_type: licenceType,
                licence_number: licenceNumber,
                expires_at: expires ? `${expires}T00:00:00.000Z` : null,
            }), "سُجّل الترخيص كمُعلن — بانتظار التحقق"); // i18n-data: tr() key (act successKey)
    };

    const deleteLicence = () => act("licence", () => api.delete(
        "/users/me/licence-declaration"), "حُذف إعلان الترخيص"); // i18n-data: tr() key (act successKey)

    return (
        <main className="max-w-3xl mx-auto px-3 sm:px-6 py-5 pb-6 font-arabic">
            <h1 className="flex items-center gap-2 text-xl font-black text-[var(--text)] mb-1">
                <Icon name="shield" className="w-6 h-6 text-[var(--primary-text)]" />
                {tr("مركز الثقة")}
            </h1>
            <p className="text-sm text-[var(--text-muted)] mb-4">
                {tr("تقييم أعمى بعد تأكيد التسليم، وسجل جدية مفسَّر، ومستويات توثيق صادقة — والدفع دائمًا خارج المنصة بين الطرفين.")}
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

            {loadError && (
                <div role="alert" data-testid="trust-error"
                    className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl border border-[var(--danger)]/40 bg-[var(--surface)] p-4">
                    <p className="flex-1 text-sm text-[var(--danger)]">{tr("تعذر تحميل البيانات")}</p>
                    <button type="button" onClick={load} data-testid="trust-retry"
                        className="rounded-xl px-4 py-2 text-sm font-bold bg-[var(--primary)] text-[var(--primary-fg)]">
                        {tr("إعادة المحاولة")}
                    </button>
                </div>
            )}

            {data === null && tab !== "ratings" ? (
                <p className="text-sm text-[var(--text-muted)]">
                    {tr("جارٍ التحميل...")}</p>
            ) : null}

            {tab === "ratings" && (
                <div className="space-y-4">
                    <section>
                        <h2 className="font-black text-[var(--text)] mb-2">
                            {tr("صفقات مؤكدة — التسليم والتقييم")}</h2>
                        {deals.length === 0 ? (
                            <p className="text-sm text-[var(--text-muted)]">
                                {tr("لا صفقات مؤكدة من الطرفين بعد. أكّد سعر البيع مع الطرف الآخر أولًا من صفحة الحزم والحجز.")}
                            </p>
                        ) : (
                            <div className="space-y-3">
                                {deals.map((deal) => (
                                    <Card key={deal.id}
                                        title={deal.listing_title}
                                        status={deal.delivery?.state === "delivered"
                                            ? tr("التسليم مؤكد")
                                            : tr("بانتظار تأكيد التسليم")}
                                        actions={<>
                                            {deal.delivery?.state !== "delivered" && (<>
                                                <button type="button" className={btnPrimary}
                                                    disabled={busyId === deal.id}
                                                    onClick={() => mintPin(deal)}>
                                                    {tr("إنشاء رمز تسليم")}</button>
                                                <span className="flex gap-2">
                                                    <input inputMode="numeric"
                                                        dir="ltr" maxLength={6}
                                                        value={safeStr(pinInputs[deal.id], 6)}
                                                        onChange={(e) => setPinInputs(
                                                            (p) => ({ ...(isObj(p) ? p : {}), [deal.id]: e.target.value.replace(/\D/g, "").slice(0, 6) }))}
                                                        placeholder="000000"
                                                        aria-label={tr("رمز التسليم")}
                                                        className="w-28 bg-[var(--surface-elevated)] rounded-xl px-3 py-2 border border-[var(--border)] text-[var(--text)]" />
                                                    <button type="button" className={btn}
                                                        disabled={busyId === deal.id
                                                            || !/^\d{6}$/.test(safeStr(pinInputs[deal.id], 6).trim())}
                                                        onClick={() => confirmDelivery(deal)}>
                                                        {tr("تأكيد التسليم بالرمز")}</button>
                                                </span>
                                            </>)}
                                        </>}>
                                        {pinShown[deal.id] && (
                                            <p>{tr("رمز التسليم (يظهر مرة واحدة — شاركه عند التسليم فقط)")}:
                                                {" "}<b dir="ltr" className="text-[var(--text)] text-lg">
                                                    {pinShown[deal.id]}</b></p>
                                        )}
                                        <p>{tr("من ينشئ الرمز يسلّمه للطرف الآخر عند المقابلة، والطرف الآخر يدخله لتأكيد التسليم. الرمز إيصال تسليم فقط — المنصة لا تحتفظ بأي مبلغ.")}</p>
                                        {deal.delivery?.blind_rating_open && (
                                            <p>{tr("نافذة التقييم الأعمى مفتوحة حتى")}:
                                                {" "}{fmtDate(deal.delivery.blind_rating_closes_at)}</p>
                                        )}
                                    </Card>
                                ))}
                            </div>
                        )}
                    </section>
                    {(data?.awaiting_my_rating || []).length > 0 && (
                        <section>
                            <h2 className="font-black text-[var(--text)] mb-2">
                                {tr("بانتظار تقييمك الأعمى")}</h2>
                            <div className="space-y-3">
                                {data.awaiting_my_rating.map((item) => {
                                    const form = ratingForms[item.deal_id] || {};
                                    return (
                                        <Card key={item.deal_id}
                                            title={item.listing_title}
                                            actions={
                                                <button type="button" className={btnPrimary}
                                                    disabled={busyId === item.deal_id || !form.stars}
                                                    onClick={() => submitRating(item)}>
                                                    {tr("إرسال التقييم المخفي")}</button>
                                            }>
                                            <p>{tr("تقييمك مخفي حتى يقيّم الطرف الآخر أو تنتهي النافذة، ويمكنك تعديله أو حذفه ما دام تقييمك.")}</p>
                                            <div className="flex gap-1 py-1"
                                                role="radiogroup"
                                                aria-label={tr("النجوم")}>
                                                {[1, 2, 3, 4, 5].map((n) => (
                                                    <button key={n} type="button"
                                                        aria-label={`${n}`}
                                                        onClick={() => setRatingForms(
                                                            (p) => ({ ...(isObj(p) ? p : {}), [item.deal_id]: { ...form, stars: n } }))}
                                                        className="min-w-11 min-h-11 flex items-center justify-center">
                                                        <Icon name="star" className={`w-6 h-6 ${n <= (form.stars || 0) ? "text-[var(--warning)] fill-[var(--warning)]" : "text-[var(--text-muted)]"}`} />
                                                    </button>
                                                ))}
                                            </div>
                                            <textarea aria-label={tr("تعليقك (اختياري — دون بيانات تواصل)")} rows={2} maxLength={500}
                                                value={safeStr(form.comment, 500)}
                                                onChange={(e) => setRatingForms(
                                                    (p) => ({ ...(isObj(p) ? p : {}), [item.deal_id]: { ...form, comment: safeStr(e.target.value, 500) } }))}
                                                placeholder={tr("تعليقك (اختياري — دون بيانات تواصل)")}
                                                className={inputCls} />
                                            <label className="flex items-center gap-2 text-sm text-[var(--text)]">
                                                <input type="checkbox" className="w-5 h-5"
                                                    checked={Boolean(form.would_deal_again)}
                                                    onChange={(e) => setRatingForms(
                                                        (p) => ({ ...(isObj(p) ? p : {}), [item.deal_id]: { ...form, would_deal_again: e.target.checked === true } }))} />
                                                {tr("أتعامل معه مجددًا")}
                                            </label>
                                        </Card>
                                    );
                                })}
                            </div>
                        </section>
                    )}
                    <section>
                        <h2 className="font-black text-[var(--text)] mb-2">
                            {tr("تقييماتي الأعمى")}</h2>
                        {(data?.items || []).length === 0 ? (
                            <p className="text-sm text-[var(--text-muted)]">
                                {tr("لا تقييمات أعمى بعد")}</p>
                        ) : (
                            <div className="space-y-3">
                                {data.items.map((item) => (
                                    <Card key={item.id}
                                        title={item.listing_title}
                                        status={tr(labelOf(
                                            BLIND_RATING_STATUS_LABELS,
                                            item.status) || "")}>
                                        <p>{item.mine
                                            ? tr("تقييمك للطرف الآخر")
                                            : tr("تقييم الطرف الآخر لك")}
                                            {item.stars != null
                                                ? <>{" · "}{item.stars}{" "}<Icon name="star" aria-hidden="true" className="inline w-4 h-4 align-[-2px] fill-[var(--warning)] text-[var(--warning)]" /></> : ""}</p>
                                        {item.comment && <p>{item.comment}</p>}
                                        {item.created_at && (
                                            <p className="font-latin text-xs">
                                                {fmtDate(item.created_at)}
                                                {item.edited ? ` · ${tr("معدّل")}` : ""}
                                            </p>
                                        )}
                                        {item.mine && (
                                            <div className="flex flex-wrap items-center gap-1 pt-1">
                                                {[1, 2, 3, 4, 5].map((n) => (
                                                    <button key={n} type="button"
                                                        aria-label={`${tr("تعديل التقييم")} ${n}/5`}
                                                        disabled={busyId === item.id}
                                                        onClick={() => editOwnRating(item, n)}
                                                        className="min-w-11 min-h-11 flex items-center justify-center">
                                                        <Icon name="star" className={`w-5 h-5 ${item.stars != null && n <= item.stars ? "text-[var(--warning)] fill-[var(--warning)]" : "text-[var(--text-muted)]"}`} />
                                                    </button>
                                                ))}
                                                <button type="button" className={btn}
                                                    disabled={busyId === item.id}
                                                    onClick={() => deleteOwnRating(item)}>
                                                    {tr("حذف تقييمي")}
                                                </button>
                                            </div>
                                        )}
                                    </Card>
                                ))}
                            </div>
                        )}
                    </section>
                </div>
            )}

            {tab === "seriousness" && data && (
                <div className="space-y-4">
                    <Card title={tr("نتيجة الجدية")}
                        status={data.available
                            ? tr(labelOf(SERIOUSNESS_LEVEL_LABELS,
                                data.level) || "")
                            : tr("بيانات غير كافية بعد")}>
                        {data.available ? (
                            <p><b className="text-[var(--text)] text-2xl">
                                {data.score}</b> / 100
                                {" · "}{data.positive_events}{" "}
                                {tr("حدث إيجابي")}{" · "}
                                {data.negative_events}{" "}
                                {tr("حدث سلبي")}</p>
                        ) : (
                            <p>{tr("تظهر النتيجة بعد تسجيل نتائج كافية (معاينات وعروض وحجوزات وصفقات) — لا نخترع رقمًا قبل ذلك.")}</p>
                        )}
                        <p>{tr("تُحسب من نتائج مسجلة فقط خلال آخر سنة، والأوزان ظاهرة في كل حدث أدناه.")}</p>
                    </Card>
                    <div className="space-y-3">
                        {(data.events || []).map((event) => (
                            <Card key={event.key}
                                title={tr(labelOf(
                                    SERIOUSNESS_EVENT_LABELS,
                                    event.kind) || event.kind)}
                                status={`${event.weight > 0 ? "+" : ""}${event.weight}`}
                                actions={!event.excluded_by_appeal
                                    && event.appeal_status !== "pending"
                                    && event.weight < 0 ? (
                                    <button type="button" className={btn}
                                        disabled={busyId === event.key}
                                        onClick={() => appealEvent(event)}>
                                        {tr("اعتراض على هذا الحدث")}</button>
                                ) : null}>
                                {event.listing_title
                                    && <p>{event.listing_title}</p>}
                                <p>{fmtDate(event.at)}
                                    {event.excluded_by_appeal
                                        ? ` · ${tr("مستبعد باعتراض مقبول")}`
                                        : ""}
                                    {event.appeal_status === "pending"
                                        ? ` · ${tr("الاعتراض قيد المراجعة")}`
                                        : ""}</p>
                            </Card>
                        ))}
                        {(data.events || []).length === 0 && (
                            <p className="text-sm text-[var(--text-muted)]">
                                {tr("لا أحداث مسجلة بعد")}</p>
                        )}
                    </div>
                </div>
            )}

            {tab === "verification" && data && (
                <div className="space-y-4">
                    <Card title={tr("مستوى التوثيق الحالي")}
                        status={tr(labelOf(VERIFICATION_TIER_LABELS,
                            data.tier) || "")}>
                        <p>{tr("كل مستوى يظهر بحالته الحقيقية: الموثّق فُحص فعلًا، والمُعلن كتبه البائع ولم يُفحص بعد — لا نعرض المُعلن كأنه موثّق أبدًا.")}</p>
                    </Card>
                    {myBadges && (
                        <div className="space-y-3" data-testid="my-trust-badges">
                            {myBadges.badges.map((badge) => (
                                <Card key={badge.key} title={badge.label || badge.key}
                                    status={badge.earned ? tr("موثّق") : tr("بيانات غير كافية بعد")}>
                                    {badge.meaning && <p>{badge.meaning}</p>}
                                    {badge.expires_at && <p>{tr("ينتهي")}: {fmtDate(badge.expires_at)}</p>}
                                </Card>
                            ))}
                            {myBadges.privacy && (
                                <p className="text-xs text-[var(--text-muted)]">{myBadges.privacy}</p>
                            )}
                        </div>
                    )}
                    <div className="space-y-3">
                        {(data.levels || []).map((level) => (
                            <Card key={level.key}
                                title={tr(labelOf(
                                    VERIFICATION_LEVEL_LABELS,
                                    level.key) || level.key)}
                                status={tr(labelOf(
                                    VERIFICATION_STATUS_LABELS,
                                    level.status) || level.status)}>
                                {level.key === "licence"
                                    && level.number_masked && (
                                    <p dir="ltr">{level.number_masked}</p>
                                )}
                                {level.expires_at && (
                                    <p>{tr("ينتهي")}:{" "}
                                        {fmtDate(level.expires_at)}</p>
                                )}
                            </Card>
                        ))}
                    </div>
                    <form className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3"
                        onSubmit={submitLicence}>
                        <h2 className="font-black text-[var(--text)]">
                            {tr("إعلان ترخيص تجاري/مهني")}</h2>
                        <p className="text-sm text-[var(--text-muted)]">
                            {tr("يُحفظ الرقم مقنّعًا فقط ويظهر كمُعلن حتى تتحقق منه الإدارة من جهة الإصدار.")}</p>
                        <select value={safeKey(licenceForm.licence_type)}
                            onChange={(e) => setLicenceForm(
                                (f) => ({ ...(isObj(f) ? f : {}), licence_type: safeKey(e.target.value) }))}
                            className={inputCls}
                            aria-label={tr("نوع الترخيص")}>
                            {LICENCE_TYPES
                                .map(([key, label]) => (
                                    <option key={key} value={key}>
                                        {tr(label)}</option>
                                ))}
                        </select>
                        <input aria-label={tr("رقم الترخيص")} required dir="ltr" maxLength={60}
                            value={safeStr(licenceForm.licence_number, 60)}
                            onChange={(e) => setLicenceForm(
                                (f) => ({ ...(isObj(f) ? f : {}), licence_number: safeStr(e.target.value, 60) }))}
                            placeholder={tr("رقم الترخيص")}
                            className={inputCls} />
                        <label className="block text-sm font-bold text-[var(--text)]">
                            {tr("تاريخ انتهاء الترخيص (اختياري)")}
                            <input type="date"
                                value={safeDateOnly(licenceForm.expires_at)}
                                onChange={(e) => setLicenceForm(
                                    (f) => ({ ...(isObj(f) ? f : {}), expires_at: safeDateOnly(e.target.value) }))}
                                className={inputCls} />
                        </label>
                        <button type="submit" className={btnPrimary}
                            disabled={busyId === "licence"}>
                            {tr("تسجيل الترخيص كمُعلن")}</button>
                        <button type="button" disabled={busyId === "licence"}
                            onClick={deleteLicence}
                            className={btn}>
                            {tr("حذف إعلان الترخيص")}</button>
                    </form>
                </div>
            )}

            {tab === "seller-offers" && data && (
                <div className="space-y-3">
                    {(data.items || []).length === 0 && !loadError ? (
                        <div className="space-y-3" data-testid="trust-offers-empty">
                            <p className="text-sm text-[var(--text-muted)]">
                                {tr("لا عروض خاصة من بائعين بعد — تصلك عندما يرسل بائع عرضًا للمهتمين بإعلانه")}</p>
                            <Link to="/search" data-testid="trust-offers-empty-cta"
                                className="inline-block rounded-xl px-4 py-2 text-sm font-bold bg-[var(--primary)] text-[var(--primary-fg)]">
                                {tr("استكشف الإعلانات")}
                            </Link>
                        </div>
                    ) : data.items.map((item) => (
                        <Card key={item.id} title={item.listing_title}
                            status={tr(labelOf(
                                SELLER_OFFER_STATUS_LABELS,
                                item.status) || "")}
                            actions={<>
                                <Link className={btn}
                                    to={`/listing/${item.listing_id}`}>
                                    {tr("عرض الإعلان")}</Link>
                                {item.status === "pending"
                                    && item.role === "buyer" && (<>
                                    <button type="button" className={btnPrimary}
                                        disabled={busyId === item.id}
                                        onClick={async () => {
                                            // P4: confirm before accepting.
                                            const summaryText = `${tr("قبول هذا العرض؟")}\n`
                                                + `${item.listing_title || ""}\n`
                                                + `${Number(item.amount).toLocaleString()} ${item.currency_code || ""}\n`
                                                + `${tr("سيُحجز الإعلان مؤقتًا وتُفتح محادثة مع الطرف الآخر — الدفع خارج المنصة")}`;
                                            if (!await confirmDialog(summaryText)) return;
                                            act(item.id, () => api.post(
                                                `/seller-offers/${item.id}/respond`,
                                                { action: "accept" }),
                                                "قُبل العرض — اتفقا على التسليم والدفع خارج المنصة");
                                        }}>
                                        {tr("قبول العرض")}</button>
                                    <button type="button" className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(
                                            `/seller-offers/${item.id}/respond`,
                                            { action: "reject" }))}>
                                        {tr("رفض")}</button>
                                </>)}
                                {item.status === "pending"
                                    && item.role === "seller" && (
                                    <button type="button" className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(
                                            `/seller-offers/${item.id}/respond`,
                                            { action: "cancel" }))}>
                                        {tr("إلغاء العرض")}</button>
                                )}
                            </>}>
                            <p>{tr("سعر العرض الخاص")}:{" "}
                                <b className="text-[var(--text)]">
                                    {Number(item.amount).toLocaleString()}
                                    {" "}{item.currency_code || ""}</b>
                                {" · "}{tr("بدلًا من")}{" "}
                                {Number(item.asking_price).toLocaleString()}
                                {" "}({item.discount_percent}٪ {tr("خصم")})</p>
                            {item.message && <p>{item.message}</p>}
                            <p>{tr("ينتهي")}: {fmtDate(item.expires_at)}
                                {" · "}{tr("الدفع خارج المنصة بين الطرفين")}</p>
                        </Card>
                    ))}
                </div>
            )}

            {tab === "transparency" && data && (
                <div className="space-y-4">
                    <p className="text-sm text-[var(--text-muted)]">
                        {tr("أرقام حقيقية من نتائج مسجلة في دولتك خلال آخر ٩٠ يومًا. المعدلات التي لا تملك عينة كافية تظهر كغير متاحة — لا نقدّرها ولا نكملها من دولة أخرى.")}
                    </p>
                    <div className="grid grid-cols-2 gap-3">
                        {Object.entries(data.counts || {})
                            .map(([key, value]) => (
                                <Card key={key}
                                    title={tr(COUNT_LABELS[key] || key)}>
                                    <p><b className="text-[var(--text)] text-xl">
                                        {Number(value).toLocaleString()}</b></p>
                                </Card>
                            ))}
                    </div>
                    <div className="space-y-3">
                        {(data.metrics || []).map((metric) => (
                            <Card key={metric.key}
                                title={tr(labelOf(
                                    TRANSPARENCY_METRIC_LABELS,
                                    metric.key) || metric.key)}
                                status={metric.available
                                    ? tr("متاح")
                                    : tr("عينة غير كافية بعد")}>
                                {metric.available ? (
                                    <p><b className="text-[var(--text)]">
                                        {metric.key.endsWith("_rate")
                                            || metric.key.endsWith("_share")
                                            ? `${Math.round(metric.value * 1000) / 10}٪`
                                            : metric.value}</b>
                                        {" · "}{tr("العينة")}: {metric.sample}</p>
                                ) : (
                                    <p>{tr("يظهر عند بلوغ العينة الحد الأدنى")}:
                                        {" "}{metric.gate_min_sample}</p>
                                )}
                            </Card>
                        ))}
                    </div>
                </div>
            )}
        </main>
    );
}

const COUNT_LABELS = {
    active_listings: "إعلانات نشطة", // i18n-data: tr() key
    active_sellers: "بائعون نشطون", // i18n-data: tr() key
    confirmed_deals: "صفقات مؤكدة من الطرفين", // i18n-data: tr() key
    delivered_deals: "صفقات تأكد تسليمها بالرمز", // i18n-data: tr() key
    revealed_blind_ratings: "تقييمات أعمى ظهرت", // i18n-data: tr() key
    auto_rejected_offers: "عروض رُفضت تلقائيًا تحت الحد الأدنى", // i18n-data: tr() key
    fresh_possession_badges: "شارات حيازة حديثة", // i18n-data: tr() key
    closed_reports: "بلاغات أُغلقت", // i18n-data: tr() key
};
