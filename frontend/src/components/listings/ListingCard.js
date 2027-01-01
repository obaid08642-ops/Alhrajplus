import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { Icon } from "../../components/ui";
import { useEffect, useRef, useState } from "react";
import api from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n, tr } from "@/contexts/I18nContext";
import { optimizeImage, buildSrcSet, lqipUrl } from "@/lib/imageOptimizer";
import ListingTypeBadge from "@/components/ListingTypeBadge";
import TrustBadge, { TrustMeaning } from "@/components/listings/TrustBadge";
import { normalizeSellerTrust } from "@/lib/trust";
import SellerTypeBadge from "@/components/listings/SellerTypeBadge";
import PriceDisplay, { resolvePriceDisplay } from "@/components/listings/PriceDisplay";
import { ConditionBadgeRow } from "@/components/listings/ConditionBlock";
import { DecisionNumbersLine } from "@/components/listings/DecisionNumbers";
import { CardStatsLine, GiveawayBadge } from "@/components/listings/CardStats";
import { PriceAlertCardButton } from "@/components/listings/PriceAlertButton";
import { HideListingButton } from "@/components/listings/HideMuteButtons";
import { PremiumCategoryIcon } from "@/lib/categoryIcons";
import { ModeBadge } from "@/components/listings/ModeBadge";
import { PossessionBadge } from "@/components/listings/PossessionBadge";
import { DemoListingBadge, isDemoListing } from "@/components/listings/DemoListingBadge";
import HighlightedText from "@/lib/highlight";
import { featuredState, fill } from "@/lib/earnedCoins";
import { checkFavoriteBatched, setFavoriteCached } from "@/lib/favoriteBatcher";
import { compareIds, onCompareChange, toggleCompareId } from "@/lib/compareStore";


// Malformed-payload guards: listing rows from grids/search are not
// trusted shapes; object fields crash React render and join().
const isRecord=(v)=>Boolean(v)&&typeof v==="object"&&!Array.isArray(v);
const safeText=(v,cap)=>{const t=typeof v==="string"?v:(typeof v==="number"&&Number.isFinite(v)?String(v):"");return t.slice(0,cap);};
const safeId=(v)=>safeText(v,128).trim();
const clampInt=(v,lo,hi,fb)=>{const n=typeof v==="string"&&v.trim()?Number(v):v;return typeof n==="number"&&Number.isFinite(n)?Math.min(hi,Math.max(lo,Math.floor(n))):fb;};
const normImages=(v)=>Array.isArray(v)?v.map((x)=>safeText(x,2000).trim()).filter(Boolean).slice(0,20):[];
const normFacts=(v)=>Array.isArray(v)?v.map((x)=>safeText(x,80).trim()).filter(Boolean).slice(0,6):[];
const normListing=(v)=>{
    const r=isRecord(v)?v:{};
    const cf=isRecord(r.custom_fields)?r.custom_fields:{};
    return {...r,
        id:safeId(r.id), title:safeText(r.title,200),
        city:safeText(r.city,80), district:safeText(r.district,80),
        category:safeText(r.category,64), subcategory:safeText(r.subcategory,64),
        category_name:safeText(r.category_name,80),
        category_label:safeText(r.category_label,80),
        seller_type:safeText(r.seller_type,32)||undefined,
        country_code:safeText(r.country_code,8)||undefined,
        status:safeText(r.status,32), ai_badge:safeText(r.ai_badge,32),
        is_demo:(r.is_demo===1||r.is_demo===true)?1:0,
        images:normImages(r.images), card_facts:normFacts(r.card_facts),
        custom_fields:{...cf,post_type:safeText(cf.post_type,32),
            company_name:safeText(cf.company_name,120)},
        // S09: server badge is boolean true, never a string; a string
        // badge used to be required here, hiding every real badge.
        seller_trust:normalizeSellerTrust(r.seller_trust)||undefined,
        condition_block:isRecord(r.condition_block)?r.condition_block:undefined,
        decision_numbers:isRecord(r.decision_numbers)?r.decision_numbers:undefined,
        card_stats:isRecord(r.card_stats)?r.card_stats:undefined,
        giveaway_block:isRecord(r.giveaway_block)?r.giveaway_block:undefined,
        giveaway:isRecord(r.giveaway)?r.giveaway:undefined};
};
const safeDate=(v)=>(typeof v==="string"||typeof v==="number")
    &&Number.isFinite(new Date(v).getTime())?new Date(v):null;

/**
 * Listing card (Phase 4 slice 4D-3): static cover + photo count (no
 * auto-rotation — a grid of moving cards is noise and battery), one
 * status badge max, honest price, one type-facts line from the server
 * (`card_facts`: year·km·gear / rooms·area / storage·condition /
 * employment·experience), city-district + relative time. Jobs,
 * services and photo-less listings get a text cover instead of an
 * empty box.
 */
export default function ListingCard({ listing, compact = true, showPriceAlert = false, eager = false, showHide = true, highlightQuery = "", layout = "grid", staggerEnter = true }) {
    const navigate = useNavigate();
    const isList = layout === "list";
    listing = normListing(listing);
    highlightQuery = safeText(highlightQuery, 100);
    const { user } = useAuth();
    const { lang } = useI18n();
    const [fav, setFav] = useState(false);
    const [inCompare, setInCompare] = useState(() => compareIds().includes(listing.id));
    useEffect(() => onCompareChange((ids) => setInCompare(ids.includes(listing.id))), [listing.id]);
    const toggleCompare = (e) => {
        e.preventDefault(); e.stopPropagation();
        const result = toggleCompareId(listing.id);
        setInCompare(result.ids.includes(listing.id));
        // A full set used to swallow the tap silently.
        if (result.full) toast.error(tr("يمكنك مقارنة 4 إعلانات كحد أقصى"));
    };
    const [hidden, setHidden] = useState(false);
    const favBusyRef = useRef(false);
    const images = listing.images;
    const cover = images[0];
    const imageCount = Math.min(9999, Math.max(
        clampInt(listing.image_count, 0, 9999, 0), images.length));

    useEffect(() => {
        let cancelled = false;
        if (!user || !listing.id) {
            setFav(false);
            return undefined;
        }
        checkFavoriteBatched(listing.id, user.id).then((value) => {
            if (!cancelled) setFav(Boolean(value));
        }).catch(() => { if (!cancelled) setFav(false); });
        return () => { cancelled = true; };
    }, [user, listing.id]);

    // Slice A: hiding removes the card immediately (undo via toast).
    if (hidden) return null;

    const toggleFav = async (e) => {
        e.preventDefault(); e.stopPropagation();
        if (!listing.id || favBusyRef.current) return;
        if (!user) {
            navigate(`/login?returnTo=${encodeURIComponent(`/listing/${listing.id}`)}`);
            return;
        }
        favBusyRef.current = true;
        const previous = fav;
        setFav(!previous); // optimistic
        try {
            const { data } = await api.post(
                `/favorites/${encodeURIComponent(listing.id)}/toggle`);
            setFav(Boolean(data?.favorited));
            setFavoriteCached(listing.id, Boolean(data?.favorited), user.id);
        } catch (_) {
            setFav(previous); // rollback
            toast.error(tr("تعذر تنفيذ الإجراء"));
        } finally { favBusyRef.current = false; }
    };

    const ts = safeDate(listing.created_at);
    // Batch 3: server stamps confirmed_available_at only while the
    // seller confirmation is fresh (<=14d); owner payloads without it
    // fall back to the same rule. A stale stamp shows nothing.
    const confirmedRaw = listing.confirmed_available_at
        || (!("confirmed_available_at" in listing)
            ? listing.availability_confirmed_at : null);
    const confirmedAt = safeDate(confirmedRaw);
    const availabilityFresh = Boolean(confirmedAt
        && Number.isFinite(confirmedAt.getTime())
        && confirmedAt.getTime() <= Date.now()
        && (Date.now() - confirmedAt.getTime()) <= 14 * 24 * 3600 * 1000);
    const timeAgo = ts ? formatTimeAgo(ts, lang) : "";
    const place = [listing.city, listing.district].filter(Boolean).join(" - ");
    const facts = listing.card_facts;
    const isJob = listing.category === "jobs";
    const isService = listing.category === "services";
    const coverLabel = isJob
        ? (listing.custom_fields?.post_type === "seeker" ? tr("باحث عن عمل") : tr("عرض وظيفة"))
        : isService ? tr("خدمة") : null;
    const company = listing.custom_fields?.company_name;

    // One badge max over the cover (plus heart + type badge): the most
    // decision-relevant state wins instead of stacking four chips.
    const isDemo = isDemoListing(listing);
    const badge = isDemo
        ? null
        : listing.status === "sold"
        ? { text: tr("تم البيع"), cls: "bg-[var(--success)]/95 text-[var(--on-success)]" }
        : listing.status === "paused"
            ? { text: tr("موقوف مؤقتاً"), cls: "bg-[var(--warning)]/95 text-[var(--on-warning)]" }
            : listing.status === "ended"
                ? { text: tr("انتهى المزاد"), cls: "bg-[var(--secondary)]/95 text-[var(--secondary-fg)]" }
            : listing.status === "expired"
                    ? { text: tr("إعلان منتهٍ"), cls: "bg-[var(--secondary)]/95 text-[var(--secondary-fg)]" }
                : listing.ai_badge === "good"
                    ? { text: tr("صفقة"), cls: "bg-[var(--success)]/95 text-[var(--on-success)]", icon: <Icon name="trendingUp" className="w-2.5 h-2.5" /> }
                    : availabilityFresh
                        ? { text: tr("أكّد البائع التوفر"), cls: "bg-[var(--success)]/95 text-[var(--on-success)]", dot: true }
                                : null;

    return (
        <article
            className={`${staggerEnter ? "shaary-card-enter shaary-content-handoff " : ""}group relative bg-[var(--surface)] rounded-[20px] overflow-hidden border border-[var(--border)] hover:border-[var(--primary)] hover:shadow-xl hover:shadow-[var(--primary)]/15 transition-all duration-300 flex ${isList ? "flex-row" : "flex-col hover:-translate-y-1"}`}
        >
            {/* Stretched link: the whole card navigates, but the
                fav/compare/hide/alert buttons are siblings above it
                (z-[2]), not interactive elements nested in a link. */}
            <Link
                to={`/listing/${encodeURIComponent(listing.id)}`}
                onClick={() => { if (listing.id) api.post(`/listings/${encodeURIComponent(listing.id)}/click`).catch(() => {}); }}
                data-testid={`listing-card-${listing.id}`}
                aria-label={isDemo ? `${tr("عيّنة للعرض — ليست للبيع")}: ${listing.title || tr("إعلان")}` : (listing.title || tr("إعلان"))}
                className="absolute inset-0 z-[1] rounded-[20px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus-ring)]"
            />
            <div className={`relative overflow-hidden select-none ${isList ? "w-32 sm:w-44 shrink-0 aspect-[4/3] self-stretch" : compact ? "aspect-[4/3]" : "aspect-square"}`} style={cover ? { backgroundImage: `url(${lqipUrl(cover)})`, backgroundSize: "cover", backgroundPosition: "center" } : undefined}>
                {cover ? (
                    <img src={optimizeImage(cover, { w: 480 })} srcSet={buildSrcSet(cover, [240, 320, 480, 640])} sizes="(max-width: 640px) 50vw, 240px" alt={[listing.title, listing.category_name || listing.category_label, listing.city].filter(Boolean).join(" - ")} loading={eager ? "eager" : "lazy"} fetchPriority={eager ? "high" : undefined} decoding="async" width={480} height={compact ? 360 : 480} onLoad={(e) => { e.currentTarget.style.opacity = 1; }} style={{ opacity: 0, transition: "opacity 280ms ease-out" }} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500" />
                ) : (
                    <div data-testid={`text-cover-${listing.id}`} className="w-full h-full bg-[var(--category-bg)] flex flex-col items-center justify-center gap-1.5 p-4 text-center">
                        <span className="text-[var(--primary-text)]"><PremiumCategoryIcon categoryKey={listing.category} subcategoryKey={listing.subcategory} size={34} /></span>
                        {coverLabel && <span className="text-xs font-arabic font-bold text-[var(--primary-text)]">{coverLabel}</span>}
                        <span className="text-xs font-arabic font-bold text-[var(--text)] line-clamp-2"><HighlightedText text={listing.title} query={highlightQuery} /></span>
                        {company && <span className="text-xs font-arabic-body text-[var(--text-muted)] line-clamp-1">{company}</span>}
                    </div>
                )}
                {imageCount > 1 && (
                    <span data-testid={`image-count-${listing.id}`} className="absolute bottom-2 start-2 bg-[var(--media-overlay)] text-[var(--on-media)] rounded-full px-1.5 py-0.5 text-xs font-bold font-latin flex items-center gap-1 backdrop-blur">
                        <Icon name="camera" className="w-2.5 h-2.5" /> {imageCount}
                    </span>
                )}
                {showPriceAlert && !isDemo && <PriceAlertCardButton listing={listing} />}
                {showHide && <HideListingButton listing={listing} variant="card" onHidden={() => setHidden(true)} onUnhidden={() => setHidden(false)} />}
                <button type="button" onClick={toggleCompare} data-testid={`compare-btn-${listing.id}`} aria-pressed={inCompare} aria-label={tr("أضف للمقارنة")} className={`absolute z-[2] top-2 end-16 w-12 h-12 min-w-[48px] min-h-[48px] rounded-full flex items-center justify-center shadow-md backdrop-blur ${inCompare ? "bg-[var(--primary)] text-[var(--on-primary)]" : "bg-[var(--surface)]/85 hover:bg-[var(--surface)] text-[var(--secondary)]"}`}>
                    <Icon name="scale" className="w-4 h-4" />
                </button>
                <button type="button" onClick={toggleFav} data-testid={`fav-btn-${listing.id}`} aria-pressed={fav} aria-label={tr("حفظ في المفضلة")} className="shaary-toggle-squash absolute z-[2] top-2 end-2 w-12 h-12 min-w-[48px] min-h-[48px] rounded-full bg-[var(--surface)]/85 hover:bg-[var(--surface)] flex items-center justify-center shadow-md backdrop-blur">
                    {fav && <span key="ring" aria-hidden="true" className="shaary-heart-ring" />}
                    <span key={fav ? "fav-on" : "fav-off"} className={fav ? "shaary-liquid-heart" : "inline-flex"}>
                        <Icon name="heart" className={`w-5 h-5 ${fav ? "fill-[var(--notify)] text-[var(--notify)]" : "text-[var(--text-muted)]"}`} />
                    </span>
                </button>
                {isDemo && (
                    <span className="absolute z-[2] top-2 start-2 max-w-[62%]">
                        <DemoListingBadge listing={listing} className="text-center" />
                    </span>
                )}
                {badge && (
                    <span data-testid={`card-badge-${listing.id}`} className={`absolute top-2 start-2 ${badge.cls} rounded-full px-2 py-0.5 text-xs font-bold font-arabic flex items-center gap-1`}>
                        {badge.dot && <span className="w-1.5 h-1.5 rounded-full bg-[var(--surface)] animate-pulse" />}
                        {badge.icon} {badge.text}
                    </span>
                )}
                {/* Earned trust tier only (5B) — no badge for new sellers */}
                {!isDemo && listing.seller_trust?.badge === true && (
                    <div className="absolute bottom-2 start-2 z-[1]">
                        <TrustBadge trust={listing.seller_trust} />
                    </div>
                )}
                {/* Jobs / services intent badge — auto-hidden for other
                    listings via the component itself. */}
                <div className="absolute bottom-2 end-2 z-[1]">
                    <ListingTypeBadge listing={listing} />
                </div>
            </div>
            <div className="p-3.5 flex-1 flex flex-col justify-between min-w-0">
                {/* Brief order: price (heading font) -> title (2 lines)
                    -> city/time. Featured badge is prop/data-driven only;
                    its free/fair criterion is the owner's open decision. */}
                <div className="mb-1"><PriceDisplay listing={listing} /></div>
                <h3 className="font-arabic-body font-bold text-[16px] text-[var(--text)] line-clamp-2 mb-1.5 min-h-[2.9em]"><HighlightedText text={listing.title} query={highlightQuery} /></h3>
                <div>
                    {!isDemo && listing.seller_trust?.badge === true && <TrustMeaning trust={listing.seller_trust} compact />}
                    {!isDemo && featuredState(listing).featured && (
                        <span data-testid={`featured-badge-${listing.id}`} title={tr("إعلان مميز بالعملات المكتسبة")} className="inline-flex items-center gap-1 rounded-full bg-[var(--brand-black)] text-[var(--on-media)] px-2 py-0.5 text-[12px] font-arabic font-bold mb-0.5">
                            <Icon name="sparkles" className="w-3.5 h-3.5" />{featuredState(listing).until ? fill(tr("مميز حتى {date}"), { date: new Date(featuredState(listing).until).toLocaleDateString(lang === "ar" ? "ar-SA" : "en-US") }) : tr("إعلان مميز بالعملات المكتسبة")}
                        </span>
                    )}
                    <ConditionBadgeRow block={listing.condition_block} countryCode={listing.country_code} />
                    <span className="flex flex-wrap gap-1 mb-0.5"><ModeBadge listing={listing} /><PossessionBadge listing={listing} /></span>
                    <GiveawayBadge listing={listing} />
                    <CardStatsLine listing={listing} />
                    <DecisionNumbersLine numbers={listing.decision_numbers} currency={resolvePriceDisplay(listing).currency} countryCode={listing.country_code} />
                    {facts.length > 0 && (
                        <div data-testid={`card-facts-${listing.id}`} className="text-xs text-[var(--text-muted)] font-arabic-body truncate mb-1">
                            {facts.join(" · ")}
                        </div>
                    )}
                    <div className="flex items-center justify-between gap-1 text-xs text-[var(--text-muted)] font-arabic-body">
                        <span className="flex items-center gap-0.5 truncate"><Icon name="pin" className="w-4 h-4 shrink-0" /> {place}</span>
                        <SellerTypeBadge sellerType={listing.seller_type} />
                        <span className="shrink-0">{timeAgo}</span>
                    </div>
                </div>
            </div>
        </article>
    );
}

function formatTimeAgo(date, lang = "ar") {
    if (!date || !Number.isFinite(date.getTime())) return "";
    const diff = Math.max(0, (Date.now() - date.getTime()) / 1000);
    const locale = lang === "ar" ? "ar-SA" : lang === "fr" ? "fr-FR" : lang === "tr" ? "tr-TR" : "en-US";
    const rtf = typeof Intl !== "undefined" && Intl.RelativeTimeFormat ? new Intl.RelativeTimeFormat(locale, { numeric: "auto" }) : null;
    const choose = diff < 60 ? [Math.floor(diff), "second"] : diff < 3600 ? [Math.floor(diff / 60), "minute"] : diff < 86400 ? [Math.floor(diff / 3600), "hour"] : diff < 2592000 ? [Math.floor(diff / 86400), "day"] : [Math.floor(diff / 2592000), "month"];
    if (rtf) return rtf.format(-choose[0], choose[1]);
    return `${choose[0]} ${choose[1]}`;
}
