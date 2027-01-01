import { currencyLabelFor, majorToMinor, minorToMajor } from "../lib/currency";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import api, { formatApiError as rawFormatApiError } from "@/lib/api";
import { Gavel, Clock, TrendingUp, Users, X, Sparkles, Wifi, WifiOff, Plus, BadgeCheck } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { loginUrlFor } from "@/lib/guestGate";
import { tr as rawTr } from "@/contexts/I18nContext";
import { useCountry } from "@/contexts/CountryContext";
import { useAuctionLive } from "@/hooks/useAuctionLive";
import useFocusTrap from "@/hooks/useFocusTrap";
import { optimizeImage, buildSrcSet } from "@/lib/imageOptimizer";
import { PageSEO } from "@/components/SEO";
import { confirmDialog } from "@/lib/appDialog";
import { bidSummary } from "@/lib/bidGuard";
import AnimatedNumber from "@/components/ui/AnimatedNumber";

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

function tr(v) { try { const r = rawTr(v); return typeof r === "string" ? safeStr(r, 2000) : v; } catch (_) { return v; } }
function formatApiError(v) { try { const r = rawFormatApiError(v); return typeof r === "string" ? safeStr(r, 500) : ""; } catch (_) { return ""; } }
// S17 ISO minor units: KWD/BHD/OMR scale x1000, others x100.
// amount (major) wins when present; bids carry no bidder_id.
function minorMajor(v, currency) { const n = safeNum(v, 1e17); return n > 0 ? (minorToMajor(n, currency) ?? n / 100) : 0; }
function majorMinor(v, currency) { const n = safeNum(v, 1e15); return n > 0 ? (majorToMinor(n, currency) ?? Math.round(n * 100)) : undefined; }
function endsAtIso(raw, state) { for (const src of [raw, state]) { if (!isObj(src)) continue; const iso = safeDateTime(src.auction_end_at); if (iso) return iso; const ms = typeof src.ends_at === "number" && Number.isFinite(src.ends_at) ? src.ends_at : 0; if (ms > 946684800000 && ms < 4102444800000) return new Date(ms).toISOString(); } return ""; }
function cleanBid(raw, currency) { try { if (!isObj(raw)) return null; const seq = Math.floor(safeNum(raw.seq, 1e12)); const id = safeId(raw.id) || (seq > 0 ? `seq-${seq}` : ""); return { id, seq: seq || undefined, amount: safeNum(raw.amount) || minorMajor(raw.amount_minor, currency), amount_minor: Math.floor(safeNum(raw.amount_minor, 1e17)) || undefined, bidder_name: safeStr(raw.bidder_name, 200), verified: raw.verified === true, kind: safeStr(raw.kind, 32), created_at: safeDateTime(raw.created_at) || undefined }; } catch (_) { return null; } }
function cleanBidList(raw, currency) { const out = [], seen = new Set(); const arr = Array.isArray(raw) ? raw : (isObj(raw) && Array.isArray(raw.bids) ? raw.bids : (isObj(raw) && Array.isArray(raw.items) ? raw.items : [])); for (const b of arr.slice(0, 200)) { const c = cleanBid(b, currency); if (c && c.id && !seen.has(c.id)) { seen.add(c.id); out.push(c); } } return out; }
function cleanAuction(raw) { try { if (!isObj(raw)) return null; const id = safeId(raw.id) || safeId(raw.listing_id); if (!id) return null;
  const cf = isObj(raw.custom_fields) ? raw.custom_fields : {}, am = isObj(raw.auction_meta) ? raw.auction_meta : {};
  const state = isObj(raw.auction_state) ? raw.auction_state : {};
  const images = []; const seenImg = new Set();
  for (const im of (Array.isArray(raw.images) ? raw.images : []).slice(0, 20)) { const u = safeUrl(im); if (u && !seenImg.has(u)) { seenImg.add(u); images.push(u); } }
  const bidCount = Math.floor(safeNum(raw.bid_count, 1e9)) || Math.floor(safeNum(state.bid_count, 1e9));
  const currencyCode = safeStr(raw.currency_code, 10) || safeStr(state.currency_code, 10) || safeStr(raw.currency, 10) || safeCountry(raw.country_code);
  const startMajor = minorMajor(raw.start_price_minor, currencyCode) || minorMajor(state.start_price_minor, currencyCode) || safeNum(state.starting_bid) || safeNum(cf.starting_bid);
  const currentMajor = minorMajor(raw.current_price_minor, currencyCode) || minorMajor(state.current_price_minor, currencyCode) || safeNum(state.current_bid) || safeNum(raw.price);
  const inc = minorMajor(raw.min_increment_minor, currencyCode) || minorMajor(state.min_increment_minor, currencyCode) || safeNum(state.min_increment) || safeNum(cf.bid_increment) || safeNum(cf.min_increment) || safeNum(am.min_increment) || safeNum(am.bid_increment) || safeNum(raw.bid_increment) || safeNum(raw.min_increment);
  const buyNowMajor = minorMajor(raw.buy_now_price_minor, currencyCode) || minorMajor(state.buy_now_price_minor, currencyCode) || safeNum(state.buy_now_price);
  const topBid = (isObj(raw.top_bid) ? cleanBid(raw.top_bid, currencyCode) : null)
    || (bidCount > 0 && currentMajor > 0 ? { id: "", amount: currentMajor, bidder_name: "", verified: false, kind: "" } : null);
  const endIso = endsAtIso(raw, state) || safeDateTime(cf.end_time);
  return { id, listing_id: id, auction_id: safeId(raw.auction_id) || undefined,
    title: safeStr(raw.title, 500), city: safeStr(raw.city, 200),
    // price is the starting price (major); current/top rides in top_bid.
    price: startMajor || currentMajor,
    current_price_minor: Math.floor(safeNum(raw.current_price_minor, 1e17)) || Math.floor(safeNum(state.current_price_minor, 1e17)) || majorMinor(currentMajor, currencyCode),
    start_price_minor: Math.floor(safeNum(raw.start_price_minor, 1e17)) || Math.floor(safeNum(state.start_price_minor, 1e17)) || majorMinor(startMajor, currencyCode),
    min_increment_minor: Math.floor(safeNum(raw.min_increment_minor, 1e17)) || Math.floor(safeNum(state.min_increment_minor, 1e17)) || majorMinor(inc, currencyCode),
    buy_now_price_minor: Math.floor(safeNum(raw.buy_now_price_minor, 1e17)) || Math.floor(safeNum(state.buy_now_price_minor, 1e17)) || majorMinor(buyNowMajor, currencyCode),
    bid_count: bidCount, images, top_bid: topBid,
    status: safeStr(raw.status, 32) || safeStr(state.status, 32),
    auction_end_at: endIso,
    custom_fields: { end_time: endIso || safeDateTime(cf.end_time), bid_increment: inc || undefined },
    auction_meta: { min_increment: inc || undefined },
    bid_increment: inc || undefined, country_code: safeCountry(raw.country_code),
    currency: currencyCode, currency_code: currencyCode || undefined };
} catch (_) { return null; } }
function cleanAuctionList(raw) { const out = [], seen = new Set(); const arr = Array.isArray(raw) ? raw : (isObj(raw) && Array.isArray(raw.items) ? raw.items : null); if (!arr) return null; for (const it of arr.slice(0, 100)) { const c = cleanAuction(it); if (c && !seen.has(c.id)) { seen.add(c.id); out.push(c); } } return out; }
function safeImage(v, opts) { try { const u = safeUrl(v); return u ? safeUrl(optimizeImage(u, opts)) : ""; } catch (_) { return ""; } }
function safeSrcSet(v, widths) { try { const u = safeUrl(v); if (!u) return undefined; const r = buildSrcSet(u, widths); return typeof r === "string" && !/javascript:|data:/i.test(r) ? safeStr(r, 4096) : undefined; } catch (_) { return undefined; } }
function safeCurrencyLabel(listing) { try { const r = currencyLabelFor(listing); return typeof r === "string" ? safeStr(r, 20) : ""; } catch (_) { return ""; } }

export default function AuctionsPage() {
    const navigate = useNavigate();
    const { country: rawCountry } = useCountry();
    const country = safeCountry(rawCountry);
    const [searchParams] = useSearchParams();
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState("");
    const [active, setActive] = useState(null); // listing being bid on
    const [refreshKey, setRefreshKey] = useState(0);
    // Post-737 audit: auctions past the first page were
    // unreachable (fixed limit=30, no load-more).
    const [hasMore, setHasMore] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    // Deep-link: ?openBidFor=ID from the listing detail "مزايدة الآن" CTA.
    const openBidFor = safeId(searchParams.get("openBidFor"));

    useEffect(() => {
        let cancelled = false;
        const params = { limit: 30 };
        if (country) params.country_code = country;
        setLoadError("");
        const failText = tr("تعذر تحميل المزادات. حاول مرة أخرى.");
        api.get("/auctions/active", { params })
            .then((res) => { if (cancelled) return; let cleaned = null; try { cleaned = cleanAuctionList(res?.data); } catch (_) { cleaned = null; }
                if (!cleaned) { setItems([]); setLoadError(failText); return; } setItems(cleaned); setHasMore(cleaned.length >= 30); })
            .catch(() => { if (!cancelled) { setItems([]); setLoadError(failText); } })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [country, refreshKey]);

    // Auto-open bid dialog if requested via query param. Consumed
    // ONCE: closing the dialog then loading more / refreshing used
    // to reopen it because openBidFor stays in the URL. An auction
    // past the first page is fetched by id instead of silently
    // opening nothing.
    const openBidConsumedRef = useRef(null);
    useEffect(() => {
        if (!openBidFor || loading) return;
        if (openBidConsumedRef.current === openBidFor) return;
        const match = (Array.isArray(items) ? items : []).find(it => it && it.id === openBidFor);
        if (match) {
            openBidConsumedRef.current = openBidFor;
            if (match.status !== "scheduled") setActive(match);
            return;
        }
        if (items.length === 0 && loadError) return;
        openBidConsumedRef.current = openBidFor;
        let cancelled = false;
        const params = { listing_id: openBidFor, limit: 1 };
        if (country) params.country_code = country;
        api.get("/auctions/active", { params })
            .then((res) => {
                if (cancelled) return;
                const rows = cleanAuctionList(res?.data) || [];
                const row = rows.find(it => it && it.id === openBidFor);
                if (row && row.status !== "scheduled") setActive(row);
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [openBidFor, items, loading, loadError, country]);

    return (
        <div className="max-w-7xl mx-auto px-3 sm:px-6 py-4 pb-6">
            <PageSEO title={tr("المزادات الحية")} description={tr("مزادات حية على شاري: سيارات وعقارات ومقتنيات، ومزايدة فورية بين البائع والمشتري مباشرة")} path="/auctions" />
            {/* Hero */}
            <div className="bg-[var(--primary-tint-bg)] rounded-3xl p-5 sm:p-8 border border-[var(--accent)]/30 mb-5 relative overflow-hidden">
                <div className="absolute top-0 right-0 w-48 h-48 bg-[var(--accent)]/20 rounded-full blur-3xl"></div>
                <div className="absolute bottom-0 left-0 w-64 h-64 bg-[var(--primary)]/15 rounded-full blur-3xl"></div>
                <div className="relative flex items-center gap-4">
                    <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl bg-[var(--accent)] flex items-center justify-center shrink-0 shadow-lg">
                        <Gavel className="w-7 h-7 sm:w-8 sm:h-8 text-[var(--secondary)]" />
                    </div>
                    <div className="flex-1">
                        <h1 className="font-arabic font-black text-xl sm:text-3xl text-[var(--text)]">{tr("المزادات الحية")}</h1>
                        <p className="text-xs sm:text-sm text-[var(--text-muted)] font-arabic-body">{tr("سيارات نادرة • عقارات مميزة • مقتنيات تراثية")}</p>
                    </div>
                </div>
                <div className="relative mt-4 flex flex-wrap gap-2">
                    <span className="inline-flex items-center gap-1.5 bg-[var(--surface)] rounded-full px-3 py-1.5 border border-[var(--accent)]/40 text-xs font-arabic font-bold text-[var(--text)]">
                        <Sparkles className="w-4 h-4 text-[var(--accent-text)]" /> {tr("مزايدة فورية")}
                    </span>
                    <span className="inline-flex items-center gap-1.5 bg-[var(--surface)] rounded-full px-3 py-1.5 border border-[var(--primary)]/40 text-xs font-arabic font-bold text-[var(--text)]">
                        <Users className="w-4 h-4 text-[var(--primary-text)]" /> {tr("مشاركة من الدولة المختارة")}
                    </span>
                </div>
            </div>

            <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                    <TrendingUp className="w-4 h-4 text-[var(--primary-text)]" />
                    <h2 className="font-arabic font-bold text-base text-[var(--text)]">{tr("المزادات النشطة ")}<span className="text-[var(--text-muted)] text-xs">({items.length >= 30 ? "30+" : items.length})</span></h2>
                </div>
                <Link to="/post" data-testid="auction-create-btn" className="inline-flex min-h-[44px] items-center gap-1.5 bg-[var(--primary)] text-[var(--primary-fg)] hover:bg-[var(--primary-hover)] rounded-full px-5 text-xs font-bold font-arabic">
                    <Plus className="w-4 h-4" /> {tr("أنشئ مزاد")}
                </Link>
            </div>

            {loading ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {Array.from({ length: 6 }).map((_, i) => <div key={i} className="h-64 rounded-2xl bg-[var(--surface-elevated)] animate-pulse"></div>)}
                </div>
            ) : loadError ? (
                <div className="bg-[var(--surface)] rounded-2xl p-10 text-center border border-[var(--danger)]/20">
                    <WifiOff className="w-12 h-12 text-[var(--danger)] mx-auto mb-3" />
                    <p className="text-[var(--text)] font-arabic-body mb-4">{loadError}</p>
                    <button type="button" onClick={() => setRefreshKey((k) => k + 1)} className="inline-flex min-h-[44px] items-center bg-[var(--primary)] text-[var(--primary-fg)] px-5 rounded-full font-arabic font-bold text-sm">{tr("إعادة المحاولة")}</button>
                </div>
            ) : items.length === 0 ? (
                <div className="bg-[var(--surface)] rounded-2xl p-10 text-center border border-[var(--border)]">
                    <Gavel className="w-12 h-12 text-[var(--text-muted)] mx-auto mb-3" />
                    <p className="text-[var(--text-muted)] font-arabic-body mb-3">{tr("لا توجد مزادات نشطة الآن")}</p>
                    <Link to="/post" className="inline-flex min-h-[44px] items-center bg-[var(--primary)] text-[var(--primary-fg)] px-5 rounded-full font-arabic font-bold text-sm">{tr("أنشئ أول مزاد")}</Link>
                </div>
            ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {items.map((l) => <AuctionCard key={l.id} listing={l} onBid={() => setActive(l)} />)}
                </div>
            )}

            {hasMore && !loading && !loadError && (
                <div className="text-center mt-5">
                    <button type="button" data-testid="auctions-load-more" disabled={loadingMore}
                        onClick={async () => {
                            if (loadingMore) return;
                            setLoadingMore(true);
                            try {
                                const params = { limit: 30, offset: items.length };
                                if (country) params.country_code = country;
                                const res = await api.get("/auctions/active", { params });
                                const cleaned = cleanAuctionList(res?.data) || [];
                                setItems((prev) => [...prev, ...cleaned.filter((n) => !prev.some((x) => x.id === n.id))]);
                                setHasMore(cleaned.length >= 30);
                            } catch (_) { setLoadError(tr("تعذر تحميل المزادات. حاول مرة أخرى.")); }
                            finally { setLoadingMore(false); }
                        }}
                        className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--border)] bg-[var(--surface)] px-6 text-sm font-arabic font-bold text-[var(--text)] disabled:opacity-50">
                        {loadingMore ? tr("جاري التحميل...") : tr("عرض المزيد")}
                    </button>
                </div>
            )}

            {active && <BidDialog listing={active} onClose={() => setActive(null)} onPlaced={() => { setActive(null); setRefreshKey((k) => k + 1); }} />}
        </div>
    );
}

function AuctionCard({ listing: rawListing, onBid }) {
    const listing = cleanAuction(rawListing) || { id: "", title: "", city: "", price: 0, bid_count: 0, images: [], top_bid: null, auction_end_at: "", custom_fields: {} };
    const top = listing.top_bid;
    const endIso = listing.auction_end_at || listing.custom_fields?.end_time;
    const [ended, setEnded] = useState(() => Boolean(endIso) && new Date(endIso).getTime() <= Date.now());
    // Scheduled (not yet started) auctions ride the active list;
    // they must not render as live with an enabled bid button that
    // only earns a 422 auction_not_live.
    const scheduled = listing.status === "scheduled";
    useEffect(() => {
        if (!endIso) return undefined;
        const ms = new Date(endIso).getTime() - Date.now();
        if (ms <= 0) { setEnded(true); return undefined; }
        const t = window.setTimeout(() => setEnded(true), Math.min(ms, 2147483647));
        return () => window.clearTimeout(t);
    }, [endIso]);
    const startPrice = listing.price;
    const currentPrice = top?.amount || startPrice;
    return (
        <div data-testid={`auction-card-${listing.id}`} className="shaary-card-enter bg-[var(--surface)] rounded-2xl overflow-hidden border border-[var(--border)] hover:border-[var(--accent)] hover:shadow-lg transition-all flex flex-col">
            <Link to={`/listing/${listing.id}`} className="block aspect-[5/3] bg-[var(--surface-elevated)] overflow-hidden relative">
                {listing.images?.[0] ? (
                    <img src={safeImage(listing.images[0], { w: 480 })} srcSet={safeSrcSet(listing.images[0], [240, 320, 480, 640])} sizes="(max-width: 640px) 50vw, 320px" alt={listing.title} loading="lazy" decoding="async" width={480} height={288} className="w-full h-full object-cover" />
                ) : (
                    <div className="w-full h-full flex items-center justify-center text-[var(--text-muted)] font-arabic">{tr("لا توجد صورة")}</div>
                )}
                <span className="absolute top-2 start-2 bg-[var(--danger)] text-[var(--on-danger)] text-xs font-bold px-2 py-1 rounded-full font-arabic flex items-center gap-1">
                    <span className="w-1.5 h-1.5 bg-[var(--surface)] rounded-full animate-pulse"></span> {scheduled ? tr("يبدأ قريبًا") : tr("مباشر")}
                </span>
                <span className="absolute top-2 end-2 bg-[var(--media-overlay)] backdrop-blur text-[var(--on-media)] text-xs font-bold px-2 py-1 rounded-full font-arabic flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" /> {listing.bid_count} {tr("مزايدة")}
                </span>
            </Link>
            <div className="p-3 flex-1 flex flex-col">
                <h3 className="font-arabic font-bold text-sm text-[var(--text)] line-clamp-1 mb-1">{listing.title}</h3>
                <p className="text-xs text-[var(--text-muted)] font-arabic-body line-clamp-1 mb-1">{listing.city}</p>
                <AuctionCountdown iso={listing.auction_end_at || listing.custom_fields?.end_time} compact />
                <div className="flex items-end justify-between gap-2 mt-auto pt-2 border-t border-[var(--border)] flex-wrap">
                    <div className="min-w-0">
                        <div className="text-xs text-[var(--text-muted)] font-arabic-body">{top ? tr("أعلى مزايدة") : tr("السعر الابتدائي")}</div>
                        <div className="font-latin font-bold text-lg text-[var(--accent-text)] truncate"><AnimatedNumber value={currentPrice} eager /> <span className="text-xs text-[var(--text-muted)]">{safeCurrencyLabel(listing)}</span></div>
                    </div>
                    <button type="button" data-testid={`bid-btn-${listing.id}`} onClick={onBid} disabled={ended || scheduled}
                        className="shrink-0 min-h-[44px] bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] rounded-full px-5 text-xs font-bold font-arabic flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed">
                        <Gavel className="w-3.5 h-3.5" /> {ended ? tr("انتهى المزاد") : scheduled ? tr("يبدأ قريبًا") : tr("زايد الآن")}
                    </button>
                </div>
            </div>
        </div>
    );
}

function AuctionCountdown({ iso: rawIso, compact = false }) {
    const iso = safeDateTime(rawIso);
    const [remaining, setRemaining] = useState(() => iso ? Math.max(0, new Date(iso).getTime() - Date.now()) : 0);
    useEffect(() => {
        if (!iso) return undefined;
        const tick = () => setRemaining(Math.max(0, new Date(iso).getTime() - Date.now()));
        tick();
        const timer = window.setInterval(tick, 1000);
        return () => window.clearInterval(timer);
    }, [iso]);
    if (!iso) return null;
    const totalSeconds = Math.floor(remaining / 1000);
    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return (
        <div data-testid="auction-countdown" className={`${compact ? "mb-2" : "mb-3"} text-xs font-arabic-body ${remaining ? "text-[var(--text-muted)]" : "text-[var(--danger)] font-bold"}`}>
            {remaining ? `${tr("متبقي")} ${days} ${tr("ي")} ${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}` : tr("انتهى المزاد — محفوظ في ملفك")}
        </div>
    );
}

function BidDialog({ listing: rawListing, onClose, onPlaced }) {
    const listing = cleanAuction(rawListing) || { id: "", title: "", price: 0, bid_count: 0, images: [], top_bid: null, auction_end_at: "", custom_fields: {}, country_code: undefined };
    const { user } = useAuth();
    const navigate = useNavigate();
    const [bids, setBids] = useState([]);
    const [bidsError, setBidsError] = useState(false);
    const [amount, setAmount] = useState("");
    const amountTouchedRef = useRef(false);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState("");
    const trapRef = useFocusTrap(onClose);
    const submittingRef = useRef(false);
    // Live subscription — replaces 2-3s polling. Returns latest top bid + count
    // pushed directly from the server via WebSocket. Falls back to REST bids
    // history below for the timeline list.
    const liveRaw = useAuctionLive(listing.id, listing.country_code);
    const live = isObj(liveRaw) ? liveRaw : {};
    const liveTop = isObj(live.topBid) ? cleanBid(live.topBid, listing.currency_code || listing.country_code) : null;
    const top = liveTop || bids[0] || null;
    const auctionEndAt = safeDateTime(live.auctionEndAt) || listing.auction_end_at || listing.custom_fields?.end_time;
    const liveCount = Math.floor(safeNum(live.bidCount, 1e9)) || bids.length;
    const liveConnected = live.connected === true;
    const liveLastEventAt = safeStr(typeof live.lastEventAt === "string" ? live.lastEventAt : (typeof live.lastEventAt === "number" && Number.isFinite(live.lastEventAt) ? String(live.lastEventAt) : ""), 64);
    // Owner-defined min increment (saved as `custom_fields.bid_increment` in the post form).
    const minIncrement = minorMajor(listing.min_increment_minor, listing.currency_code || listing.country_code) || safeNum(listing.custom_fields?.bid_increment) || 1;
    const currentAmount = safeNum(top?.amount) || listing.price;
    const minRequired = currentAmount + minIncrement;

    // Hide global BottomNav while this dialog is open — sets a body class the
    // BottomNav already observes via MutationObserver.
    useEffect(() => {
        document.body.classList.add("ai-panel-open");
        return () => document.body.classList.remove("ai-panel-open");
    }, []);

    useEffect(() => {
        if (!listing.id) { setBids([]); return; }
        setBidsError(false);
        api.get(`/auctions/${listing.id}/bids`).then((res) => { try { setBids(cleanBidList(res?.data, listing.currency_code || listing.country_code)); } catch (_) { setBidsError(true); } }).catch(() => setBidsError(true));
    }, [listing.id, listing.currency_code, listing.country_code]);

    // Whenever a new live event arrives, refresh the history list so names appear.
    useEffect(() => {
        if (!liveLastEventAt || !listing.id) return;
        api.get(`/auctions/${listing.id}/bids`).then((res) => { try { setBids(cleanBidList(res?.data)); } catch (_) {} }).catch(() => { });
    }, [liveLastEventAt, listing.id]);

    useEffect(() => {
        if (!amountTouchedRef.current && minRequired > 0) setAmount(String(minRequired));
    }, [minRequired]);

    const submit = async (e) => {
        e.preventDefault();
        if (submittingRef.current || busy) return;
        if (!listing.id) return;
        if (!user) {
            const typed = typeof amount === "string" && /^\d{1,13}(\.\d{1,2})?$/.test(amount.trim()) ? amount.trim() : "";
            navigate(loginUrlFor(listing.id
                ? `/listing/${listing.id}?resume=bid${typed ? `&amount=${encodeURIComponent(typed)}` : ""}`
                : "/auctions"));
            return;
        }
        // Client-side validation mirrors backend enforcement so users see the
        // error instantly without a roundtrip.
        const amountStr = safeStr(typeof amount === "string" ? amount : "", 32).trim();
        const val = /^\d+(\.\d+)?$/.test(amountStr) ? Number(amountStr) : NaN;
        if (!Number.isFinite(val) || val <= 0 || val > 1e15 || val < minRequired) {
            setErr(`${tr("الحد الأدنى للمزايدة")}: ${minRequired.toLocaleString()} (${tr("زيادة لا تقل عن")} ${minIncrement.toLocaleString()})`);
            return;
        }
        // P4: confirm a summary of the bid before placing it, with
        // a second explicit confirmation at >=10x the current price
        // (extra-zero typo guard).
        const summary = bidSummary({ amount: val, current: currentAmount, minRequired });
        const currency = safeCurrencyLabel(listing);
        const summaryText = `${tr("المزايدة على")} ${listing.title}\n`
            + `${tr("مبلغ المزايدة")}: ${val.toLocaleString()} ${currency}\n`
            + `${top ? tr("أعلى مزايدة") : tr("السعر الابتدائي")}: ${currentAmount.toLocaleString()} ${currency}\n`
            + `${tr("متابعة؟")}`;
        if (!await confirmDialog(summaryText)) return;
        if (summary.tenfold && !await confirmDialog(
            `${tr("تنبيه: مبلغك عشرة أضعاف السعر الحالي أو أكثر — تحقق من صفر زائد")}\n`
            + `${tr("مبلغ المزايدة")}: ${val.toLocaleString()} ${currency}\n${tr("متابعة؟")}`)) return;
        setErr(""); submittingRef.current = true; setBusy(true);
        try {
            // Unique per attempt: a retry after an error is a new
            // attempt with a fresh id (server dedupes on this id).
            const clientBidId = (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function")
                ? crypto.randomUUID()
                : `bid_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
            await api.post(`/auctions/${listing.id}/bid`, { amount_minor: majorMinor(val, listing.currency_code || listing.country_code), client_bid_id: clientBidId });
            onPlaced();
        } catch (e) {
            let detail = null; try { detail = e?.response?.data?.detail; } catch (_) { detail = null; }
            setErr(formatApiError(detail) || tr("تعذر إيداع المزايدة"));
        } finally { submittingRef.current = false; setBusy(false); }
    };

    return (
        <div role="presentation" className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-[var(--media-overlay)] backdrop-blur-sm p-3" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
            <div data-testid="bid-dialog" ref={trapRef} role="dialog" aria-modal="true" aria-label={tr("المزايدة على الإعلان")} className="shaary-sheet-enter bg-[var(--surface)] rounded-t-3xl sm:rounded-3xl w-full max-w-md max-h-[92dvh] overflow-y-auto border border-[var(--border)] shadow-2xl">
                <div className="flex items-center justify-between p-4 border-b border-[var(--border)]">
                    <h3 className="font-arabic font-black text-lg text-[var(--text)] flex items-center gap-2 min-w-0 truncate"><Gavel className="w-5 h-5 text-[var(--primary-text)]" /> {tr("المزايدة على")} {listing.title}</h3>
                    <div className="flex items-center gap-1.5">
                        <span data-testid="bid-live-status" title={liveConnected ? "Live updates ON" : "Reconnecting..."} className={`inline-flex items-center gap-1 text-xs font-arabic font-bold px-2 py-1 rounded-full ${liveConnected ? "bg-[var(--success)]/15 text-[var(--success)]" : "bg-[var(--warning)]/15 text-[var(--warning)]"}`}>
                            {liveConnected ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
                            {liveConnected ? tr("مباشر") : tr("جاري الاتصال")}
                        </span>
                        <button type="button" data-testid="bid-close-btn" onClick={onClose} className="w-11 h-11 min-w-[44px] min-h-[44px] shrink-0 rounded-full bg-[var(--surface-elevated)] flex items-center justify-center text-[var(--text-muted)]" aria-label={tr("إغلاق")}><X className="w-4 h-4" /></button>
                    </div>
                </div>
                <div className="p-4 space-y-4">
                    <AuctionCountdown iso={auctionEndAt} />
                    <div className="bg-[var(--surface-elevated)] rounded-xl p-3 flex items-center justify-between">
                        <div>
                            <div className="text-xs text-[var(--text-muted)] font-arabic-body">{top ? tr("أعلى مزايدة") : tr("السعر الابتدائي")}</div>
                            <div className="font-latin font-bold text-2xl text-[var(--accent-text)]"><AnimatedNumber value={safeNum(top?.amount || listing.price)} eager /> <span className="text-xs">{safeCurrencyLabel(listing)}</span></div>
                        </div>
                        <div className="text-end">
                            <div className="text-xs text-[var(--text-muted)] font-arabic-body">{tr("عدد المزايدات")}</div>
                            <div className="font-arabic font-black text-xl text-[var(--text)]" data-testid="bid-live-count"><AnimatedNumber value={liveCount} eager /></div>
                        </div>
                    </div>

                    <form onSubmit={submit} className="space-y-2">
                        <label className="block text-xs font-arabic font-bold text-[var(--text)]">{tr("مبلغ المزايدة ")}<span className="text-[var(--text-muted)] font-arabic-body">(الحد الأدنى: {minRequired.toLocaleString()})</span></label>
                        <input aria-label={tr("مبلغ المزايدة")} data-testid="bid-amount" type="number" inputMode="numeric" min={minRequired} value={amount} onChange={(e) => { amountTouchedRef.current = true; setAmount(e.target.value); }} placeholder={`${minRequired}`} className="w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-3 text-base font-bold text-[var(--text)] outline-none focus:border-[var(--primary)] font-latin" />
                        {err && <div className="text-xs text-[var(--danger)] font-arabic-body">{err}</div>}
                        <button type="submit" data-testid="bid-submit" disabled={busy || !amount} className="w-full bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] py-3 rounded-xl font-arabic font-bold text-sm disabled:opacity-50 flex items-center justify-center gap-2">
                            <Gavel className="w-4 h-4" /> {busy ? tr("جاري الإيداع...") : tr("أكد المزايدة")}
                        </button>
                    </form>

                    {bidsError && bids.length === 0 && (
                        <p role="alert" data-testid="bid-history-error" className="text-xs font-arabic-body text-[var(--danger)]">{tr("تعذر تحميل البيانات")}</p>
                    )}
                    {bids.length > 0 && (
                        <div>
                            <div className="text-xs font-arabic font-bold text-[var(--text)] mb-2">{tr("تاريخ المزايدات")}</div>
                            <div className="max-h-48 overflow-y-auto space-y-1.5">
                                {bids.map((b, i) => (
                                    <div key={b.id} className={`flex items-center justify-between rounded-lg px-3 py-2 ${i === 0 ? "bg-[var(--primary)]/10 border border-[var(--primary)]/30" : "bg-[var(--surface-elevated)]"}`}>
                                        <div className="font-arabic-body text-xs text-[var(--text)]">
                                            {b.bidder_name} {b.verified && <BadgeCheck className="w-4 h-4 inline-block align-[-2px] text-[var(--primary-text)]" />} {i === 0 && <span className="text-[var(--primary-text)] font-bold">{tr("(الأعلى)")}</span>}
                                        </div>
                                        <div className="font-latin font-bold text-sm text-[var(--text)]">{safeNum(b.amount).toLocaleString()}</div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
