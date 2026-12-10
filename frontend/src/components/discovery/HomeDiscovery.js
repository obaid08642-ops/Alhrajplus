import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Flame, Sparkles, History, Clapperboard } from "lucide-react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { useAuth } from "@/contexts/AuthContext";
import { useCountry } from "@/contexts/CountryContext";
import ListingCard from "@/components/listings/ListingCard";

// Phase 4 slice 4W-web items 4+9: home discovery sections backed by
// GET /listings/trending, /listings/recommended (logged-in),
// /listings/recent (recently viewed, logged-in) and the story surface.
// A section with no items renders nothing (home stays clean); a failed
// load shows an honest inline error with retry instead of fake data.

const itemsOf = (data) => (Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : []);

function DiscoverySection({ testid, icon: Icon, heading, endpoint, params, enabled = true }) {
    const { country } = useCountry();
    const [rows, setRows] = useState(null);
    const [error, setError] = useState(false);
    const load = useCallback(async () => {
        if (!enabled) { setRows([]); return; }
        setError(false);
        try {
            const { data } = await api.get(endpoint, { params: { limit: 10, country_code: country || undefined, ...params } });
            setRows(itemsOf(data));
        } catch (_) { setRows(null); setError(true); }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [endpoint, country, enabled]);
    useEffect(() => { load(); }, [load]);

    if (!enabled) return null;
    if (rows !== null && rows.length === 0 && !error) return null;
    return (
        <section className="max-w-7xl mx-auto px-3 sm:px-6" data-testid={testid}>
            <div className="flex items-center gap-2 mb-3">
                <Icon className="w-5 h-5 text-[var(--primary)]" />
                <h2 className="font-arabic font-black text-lg sm:text-xl text-[var(--text)]">{heading}</h2>
            </div>
            {error ? (
                <div role="alert" className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 flex items-center gap-3">
                    <p className="flex-1 text-xs font-arabic-body text-[var(--text-muted)]">{tr("تعذر تحميل هذا القسم")}</p>
                    <button onClick={load} className="bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-1.5 rounded-full font-arabic font-bold text-xs">{tr("إعادة المحاولة")}</button>
                </div>
            ) : rows === null ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3" data-testid={`${testid}-loading`}>
                    {Array.from({ length: 5 }).map((_, i) => <div key={i} className="aspect-[4/3] rounded-2xl bg-[var(--surface-elevated)] animate-pulse" />)}
                </div>
            ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                    {rows.slice(0, 10).map((l) => <ListingCard key={l.id} listing={l} compact />)}
                </div>
            )}
        </section>
    );
}

export function TrendingSection() {
    return <DiscoverySection testid="home-trending" icon={Flame} heading={tr("الأكثر رواجاً")} endpoint="/listings/trending" />;
}

export function RecommendedSection() {
    const { user } = useAuth();
    return <DiscoverySection testid="home-recommended" icon={Sparkles} heading={tr("مقترحة لك")} endpoint="/listings/recommended" enabled={!!user} />;
}

export function RecentSection() {
    const { user } = useAuth();
    return <DiscoverySection testid="home-recent" icon={History} heading={tr("شاهدتها مؤخراً")} endpoint="/listings/recent" enabled={!!user} />;
}

/* 9 ─ Story feed/discovery surface: GET /listings/stories, the
   story_match_clause feed ({items}). If that route is unavailable on
   an older backend, fall back to filtering the public listing feed by
   the same dual-read rule the clause encodes: listing_format=story,
   or legacy custom_fields.is_story without an explicit
   standard/auction format. */
const isStory = (l) => l?.listing_format === "story"
    || (l?.custom_fields?.is_story === true && !["standard", "auction"].includes(l?.listing_format));

export function StoryStrip() {
    const { country } = useCountry();
    const [rows, setRows] = useState(null);
    const [error, setError] = useState(false);
    const load = useCallback(async () => {
        setError(false);
        try {
            const { data } = await api.get("/listings/stories", { params: { limit: 12, country_code: country || undefined } });
            // Route exists (story_match_clause feed): an empty items
            // list is the truth, not a reason to fall back.
            setRows(itemsOf(data));
        } catch (_) {
            try {
                const { data } = await api.get("/listings", { params: { limit: 20, page: 1, country_code: country || undefined } });
                setRows(itemsOf(data).filter(isStory));
            } catch (_) { setRows(null); setError(true); }
        }
    }, [country]);
    useEffect(() => { load(); }, [load]);

    if (rows !== null && rows.length === 0 && !error) return null;
    return (
        <section className="max-w-7xl mx-auto px-3 sm:px-6" data-testid="home-stories">
            <div className="flex items-center gap-2 mb-3">
                <Clapperboard className="w-5 h-5 text-[var(--primary)]" />
                <h2 className="font-arabic font-black text-lg sm:text-xl text-[var(--text)]">{tr("قصص فيديو")}</h2>
                <Link to="/reels" className="ms-auto text-xs text-[var(--primary)] font-arabic font-bold">{tr("عرض الكل")}</Link>
            </div>
            {error ? (
                <div role="alert" className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 flex items-center gap-3">
                    <p className="flex-1 text-xs font-arabic-body text-[var(--text-muted)]">{tr("تعذر تحميل القصص")}</p>
                    <button onClick={load} className="bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-1.5 rounded-full font-arabic font-bold text-xs">{tr("إعادة المحاولة")}</button>
                </div>
            ) : rows === null ? (
                <div className="flex gap-3 overflow-hidden" data-testid="home-stories-loading">
                    {Array.from({ length: 5 }).map((_, i) => <div key={i} className="w-28 aspect-[3/4] rounded-2xl bg-[var(--surface-elevated)] animate-pulse shrink-0" />)}
                </div>
            ) : (
                <div className="flex gap-3 overflow-x-auto pb-1" data-testid="home-stories-list">
                    {rows.map((l) => (
                        <Link key={l.id} to={`/listing/${l.id}`} data-testid={`story-${l.id}`}
                            className="relative w-28 sm:w-32 aspect-[3/4] rounded-2xl overflow-hidden border border-[var(--border)] bg-[var(--surface-elevated)] shrink-0 group">
                            {(l.images?.[0] || l.videos?.[0]) && (
                                <img src={l.images?.[0] || ""} alt={l.title || ""} loading="lazy" decoding="async" width={384} height={512} className="absolute inset-0 w-full h-full object-cover group-hover:scale-105 transition-transform" />
                            )}
                            <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent p-2 pt-6 text-[11px] font-arabic font-bold text-white line-clamp-2">{l.title}</span>
                        </Link>
                    ))}
                </div>
            )}
        </section>
    );
}
