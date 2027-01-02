import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Flame, Sparkles, History, Clapperboard } from "lucide-react";
import api from "@/lib/api";
import { toast } from "sonner";
import { tr } from "@/contexts/I18nContext";
import { useAuth } from "@/contexts/AuthContext";
import { useCountry } from "@/contexts/CountryContext";
import ListingCard from "@/components/listings/ListingCard";
import { firstReasonLabel } from "@/lib/recommendationReasons";
import { readGuestInterests } from "@/lib/interests";
import useFocusTrap from "@/hooks/useFocusTrap";

// Phase 4 slice 4W-web items 4+9: home discovery sections backed by
// GET /listings/trending, /listings/recommended (logged-in),
// /listings/recent (recently viewed, logged-in) and the story surface.
// A section with no items renders nothing (home stays clean); a failed
// load shows an honest inline error with retry instead of fake data.


// Malformed-payload guards: API rows/props may be null, objects, or
// oversized; nothing below may crash render or leak into a request.
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const safeText = (v, max) => (typeof v === "string" ? v.trim().slice(0, max)
    : typeof v === "number" && Number.isFinite(v) ? String(v).slice(0, max) : "");
const safeId = (v) => safeText(v, 128);
const safeUrl = (v) => {
    const u = safeText(v, 2048);
    if (!u) return "";
    if (u.startsWith("/") && !u.startsWith("//")) return u;
    try { const p = new URL(u); return p.protocol === "http:" || p.protocol === "https:" ? u : ""; }
    catch (_) { return ""; }
};
const itemsOf = (data) => (Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : []);
function normListings(data, cap) {
    const seen = new Set(); const out = [];
    for (const l of itemsOf(data)) {
        if (!isRecord(l)) continue;
        const id = safeId(l.id);
        if (!id || seen.has(id)) continue;
        seen.add(id); out.push({ ...l, id });
        if (out.length >= cap) break;
    }
    return out;
}
function normStories(data) {
    const seen = new Set(); const out = [];
    for (const l of itemsOf(data)) {
        if (!isRecord(l)) continue;
        const id = safeId(l.id);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const image = safeUrl(Array.isArray(l.images) ? l.images[0] : "");
        if (!image) continue; // U-122: never a story card without media
        out.push({ id, title: safeText(l.title, 120), image });
        if (out.length >= 12) break;
    }
    return out;
}
const safeEndpoint = (v) => {
    const e = safeText(v, 200);
    return e.startsWith("/") && !e.startsWith("//") ? e : "";
};
function safeParams(params) {
    if (!isRecord(params)) return {};
    const out = {};
    for (const [k, v] of Object.entries(params).slice(0, 20)) {
        if (k === "limit" || k === "country_code") continue;
        if (typeof v === "string") out[k] = v.slice(0, 200);
        else if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
        else if (typeof v === "boolean") out[k] = v;
    }
    return out;
}
const safeCountry = (v) => safeText(v, 8) || undefined;
const isStory = (l) => isRecord(l) && (l.listing_format === "story"
    || (isRecord(l.custom_fields) && l.custom_fields.is_story === true
        && !["standard", "auction"].includes(l.listing_format)));

// Below-fold rails fetch only when near the viewport: a bounce
// session that never scrolls past the carousel/categories used to
// pay stories+trending+latest (+recommended/recent) requests and
// their per-card favorite batches. No IntersectionObserver (old
// browser/test) means load immediately, as before; a missing host
// element also loads immediately rather than never.
function useNearViewport() {
    const hostRef = useRef(null);
    const [near, setNear] = useState(
        () => typeof IntersectionObserver !== "function");
    useEffect(() => {
        if (near) return undefined;
        if (!hostRef.current
            || typeof IntersectionObserver !== "function") {
            setNear(true);
            return undefined;
        }
        const io = new IntersectionObserver((entries) => {
            if (entries.some((e) => e.isIntersecting)) {
                setNear(true);
                io.disconnect();
            }
        }, { rootMargin: "600px" });
        io.observe(hostRef.current);
        return () => io.disconnect();
    }, [near]);
    return [hostRef, near];
}

function DiscoverySection({ testid, icon: Icon, heading, endpoint, params, enabled = true, action = null }) {
    const { country } = useCountry();
    const [rows, setRows] = useState(null);
    const [error, setError] = useState(false);
    const [loading, setLoading] = useState(false);
    const seqRef = useRef(0);
    const busyRef = useRef(false);
    const [hostRef, near] = useNearViewport();
    const on = enabled === true;
    const ep = safeEndpoint(endpoint);
    const tid = safeText(testid, 80) || "home-discovery";
    const IconCmp = Icon && (typeof Icon === "function" || typeof Icon === "object") ? Icon : Flame;
    const load = useCallback(async () => {
        if (!on || !ep) { setRows([]); return; }
        const seq = ++seqRef.current;
        busyRef.current = true; setLoading(true);
        setError(false);
        try {
            const { data } = await api.get(ep, { params: { ...safeParams(params), limit: 10, country_code: safeCountry(country) } });
            if (seq === seqRef.current) setRows(normListings(data, 10));
        } catch (_) { if (seq === seqRef.current) { setRows(null); setError(true); } }
        finally { if (seq === seqRef.current) { busyRef.current = false; setLoading(false); } }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ep, country, on, JSON.stringify(safeParams(params))]);
    useEffect(() => {
        if (!near) return;
        setRows(null); setError(false); load();
    }, [load, near]);
    const retry = () => { if (!busyRef.current) load(); };

    if (!on || !ep) return null;
    if (!near) {
        return (
            <section ref={hostRef} className="max-w-7xl mx-auto px-[14px] sm:px-6" data-testid={tid} aria-hidden="true">
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                    {Array.from({ length: 5 }).map((_, i) => <div key={i} className="aspect-[4/3] rounded-[20px] bg-[var(--skeleton)] animate-pulse" />)}
                </div>
            </section>
        );
    }
    if (rows !== null && rows.length === 0 && !error) return null;
    return (
        <section className="max-w-7xl mx-auto px-[14px] sm:px-6" data-testid={tid}>
            <div className="flex items-center gap-2 mb-3">
                <IconCmp className="w-5 h-5 text-[var(--primary-strong)]" />
                <h2 className="font-arabic font-bold text-[20px] text-[var(--text)]">{safeText(heading, 120)}</h2>
                {action}
            </div>
            {error ? (
                <div role="alert" className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 flex items-center gap-3">
                    <p className="flex-1 text-xs font-arabic-body text-[var(--text-muted)]">{tr("تعذر تحميل هذا القسم")}</p>
                    <button type="button" onClick={retry} disabled={loading} className="bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-1.5 rounded-full font-arabic font-bold text-xs min-h-12 min-w-12 inline-flex items-center justify-center disabled:opacity-50">{tr("إعادة المحاولة")}</button>
                </div>
            ) : rows === null ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3" data-testid={`${tid}-loading`}>
                    {Array.from({ length: 5 }).map((_, i) => <div key={i} className="aspect-[4/3] rounded-[20px] bg-[var(--skeleton)] animate-pulse" />)}
                </div>
            ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                    {rows.map((l) => {
                        const reason = firstReasonLabel(l, tr);
                        return (
                            <div key={l.id}>
                                <ListingCard listing={l} compact />
                                {reason && <p data-testid="rec-reason" className="mt-1 text-[12px] font-arabic-body text-[var(--text-muted)]">{reason}</p>}
                            </div>
                        );
                    })}
                </div>
            )}
        </section>
    );
}

export function LatestSection() {
    return <DiscoverySection testid="home-latest" icon={Sparkles} heading={tr("أحدث الإعلانات")} endpoint="/discovery/listings" />;
}

export function TrendingSection() {
    return <DiscoverySection testid="home-trending" icon={Flame} heading={tr("الأكثر رواجاً")} endpoint="/listings/trending" />;
}

export function RecommendedSection() {
    const { user } = useAuth();
    const { country } = useCountry();
    // Guest onboarding interests live on-device; passing them lets
    // the server personalize the rail without an account. The
    // picker dispatches shaary:interests-changed after saving.
    const [guestInterests, setGuestInterests] = useState(() =>
        readGuestInterests(
            typeof window !== "undefined" ? window.localStorage : null,
            typeof country === "string" ? country : country?.code));
    useEffect(() => {
        const refresh = () => setGuestInterests(readGuestInterests(
            window.localStorage,
            typeof country === "string" ? country : country?.code));
        refresh();
        window.addEventListener("shaary:interests-changed", refresh);
        return () => window.removeEventListener(
            "shaary:interests-changed", refresh);
    }, [country]);
    const [personalize, setPersonalize] = useState(() => {
        try { return localStorage.getItem("hp_personalize") !== "0"; } catch (_) { return true; }
    });
    const toggle = () => {
        const next = !personalize;
        setPersonalize(next);
        try { localStorage.setItem("hp_personalize", next ? "1" : "0"); } catch (_) {}
    };
    const action = (
        <button type="button" onClick={toggle} data-testid="recommended-personalize-toggle"
            aria-pressed={!personalize}
            className="ms-auto text-xs text-[var(--text-muted)] font-arabic font-bold min-h-12 inline-flex items-center px-2">
            {personalize ? tr("إيقاف") : tr("تشغيل")}
        </button>
    );
    const params = !personalize ? { personalize: "0" }
        : !user && guestInterests.length
            ? { interests: guestInterests.join(",") } : {};
    return <DiscoverySection testid="home-recommended" icon={Sparkles} heading={tr("مقترحة لك")} endpoint="/listings/recommended" enabled={!!user || guestInterests.length > 0} action={action} params={params} />;
}

export function RecentSection() {
    const { user } = useAuth();
    const [cleared, setCleared] = useState(false);
    if (!user || cleared) return null;
    const clear = async () => {
        try { await api.delete("/listings/recent"); setCleared(true); }
        catch (_) { toast.error(tr("تعذر تنفيذ الإجراء")); }
    };
    const stop = async () => {
        try { await api.put("/listings/recent/preference", { enabled: false }); setCleared(true); }
        catch (_) { toast.error(tr("تعذر تنفيذ الإجراء")); }
    };
    const action = (
        <span className="ms-auto flex gap-2">
            <button type="button" onClick={clear} data-testid="recent-clear"
                className="text-[14px] text-[var(--primary-text)] font-arabic font-bold min-h-12 inline-flex items-center px-2">
                {tr("مسح السجل")}
            </button>
            <button type="button" onClick={stop} data-testid="recent-stop"
                className="text-xs text-[var(--text-muted)] font-arabic font-bold min-h-12 inline-flex items-center px-2">
                {tr("إيقاف التسجيل")}
            </button>
        </span>
    );
    return <DiscoverySection testid="home-recent" icon={History} heading={tr("شاهدتها مؤخراً")} endpoint="/listings/recent" enabled={!!user} action={action} />;
}

/* 9 ─ Story feed/discovery surface: GET /listings/stories, the
   story_match_clause feed ({items}). If that route is unavailable on
   an older backend, fall back to filtering the public listing feed by
   the same dual-read rule the clause encodes: listing_format=story,
   or legacy custom_fields.is_story without an explicit
   standard/auction format. */
export function StoryStrip() {
    const { country } = useCountry();
    const [rows, setRows] = useState(null);
    const [viewer, setViewer] = useState(null);
    const trapRef = useFocusTrap(() => setViewer(null), Boolean(viewer));
    const openStory = (l) => {
        setViewer(l);
        api.post(`/listings/stories/${encodeURIComponent(l.id)}/view`).catch(() => {});
    };
    const [error, setError] = useState(false);
    const [loading, setLoading] = useState(false);
    const seqRef = useRef(0);
    const busyRef = useRef(false);
    const [hostRef, near] = useNearViewport();
    const load = useCallback(async () => {
        const seq = ++seqRef.current;
        busyRef.current = true; setLoading(true);
        setError(false);
        try {
            const { data } = await api.get("/listings/stories", { params: { limit: 12, country_code: safeCountry(country) } });
            // Route exists (story_match_clause feed): an empty items
            // list is the truth, not a reason to fall back.
            if (seq === seqRef.current) setRows(normStories(data));
        } catch (_) {
            try {
                const { data } = await api.get("/listings", { params: { limit: 20, page: 1, view: "card", country_code: safeCountry(country) } });
                if (seq === seqRef.current) setRows(normStories({ items: itemsOf(data).filter(isStory) }));
            } catch (_) { if (seq === seqRef.current) { setRows(null); setError(true); } }
        } finally { if (seq === seqRef.current) { busyRef.current = false; setLoading(false); } }
    }, [country]);
    useEffect(() => {
        if (!near) return;
        setRows(null); setError(false); load();
    }, [load, near]);
    const retry = () => { if (!busyRef.current) load(); };

    if (!near) {
        return (
            <section ref={hostRef} className="max-w-7xl mx-auto px-[14px] sm:px-6" data-testid="home-stories" aria-hidden="true">
                <div className="flex gap-3 overflow-hidden">
                    {Array.from({ length: 5 }).map((_, i) => <div key={i} className="w-28 aspect-[3/4] rounded-[20px] bg-[var(--skeleton)] animate-pulse shrink-0" />)}
                </div>
            </section>
        );
    }
    if (rows !== null && rows.length === 0 && !error) return null;
    return (
        <section className="max-w-7xl mx-auto px-[14px] sm:px-6" data-testid="home-stories">
            <div className="flex items-center gap-2 mb-3">
                <Clapperboard className="w-5 h-5 text-[var(--primary-strong)]" />
                <h2 className="font-arabic font-bold text-[20px] text-[var(--text)]">{tr("قصص فيديو")}</h2>
                <Link to="/reels" className="ms-auto text-[14px] text-[var(--primary-text)] font-arabic font-bold min-h-12 inline-flex items-center px-2">{tr("عرض الكل")}</Link>
            </div>
            {error ? (
                <div role="alert" className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 flex items-center gap-3">
                    <p className="flex-1 text-xs font-arabic-body text-[var(--text-muted)]">{tr("تعذر تحميل القصص")}</p>
                    <button type="button" onClick={retry} disabled={loading} className="bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-1.5 rounded-full font-arabic font-bold text-xs min-h-12 min-w-12 inline-flex items-center justify-center disabled:opacity-50">{tr("إعادة المحاولة")}</button>
                </div>
            ) : rows === null ? (
                <div className="flex gap-3 overflow-hidden" data-testid="home-stories-loading">
                    {Array.from({ length: 5 }).map((_, i) => <div key={i} className="w-28 aspect-[3/4] rounded-[20px] bg-[var(--skeleton)] animate-pulse shrink-0" />)}
                </div>
            ) : (
                <div className="flex gap-3 overflow-x-auto pb-1" data-testid="home-stories-list">
                    {rows.map((l) => (
                        <button type="button" key={l.id} onClick={() => openStory(l)} data-testid={`story-${l.id}`}
                            className="relative w-28 sm:w-32 aspect-[3/4] rounded-[20px] overflow-hidden border border-[var(--border)] bg-[var(--surface-sunken)] shrink-0 group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">
                            {l.image && (
                                <img src={l.image} alt={l.title} loading="lazy" decoding="async" width={384} height={512} className="absolute inset-0 w-full h-full object-cover group-hover:scale-105 transition-transform" />
                            )}
                            <span className="absolute inset-x-2 bottom-2 rounded-xl bg-[var(--secondary)]/85 px-2 py-1.5 text-[14px] font-arabic font-bold text-[var(--secondary-fg)] line-clamp-2">{l.title}</span>
                        </button>
                    ))}
                </div>
            )}
            {viewer && (
                <div role="presentation" className="fixed inset-0 z-[80] flex items-center justify-center bg-[var(--media-overlay)] p-4" data-testid="story-viewer" onClick={(e) => { if (e.target === e.currentTarget) setViewer(null); }}>
                    <div ref={trapRef} role="dialog" aria-modal="true" aria-label={viewer.title} className="relative w-full max-w-sm overflow-hidden rounded-[24px] bg-[var(--surface)]">
                        <img src={viewer.image} alt={viewer.title} className="aspect-[3/4] w-full object-cover" />
                        <div className="flex items-center gap-2 p-3">
                            <span className="flex-1 truncate font-arabic font-bold text-[var(--text)]">{viewer.title}</span>
                            <Link to={`/listing/${encodeURIComponent(viewer.id)}`} data-testid="story-viewer-listing" className="rounded-full bg-[var(--primary)] px-3 py-1.5 text-xs font-arabic font-bold text-[var(--primary-fg)] min-h-11 inline-flex items-center">{tr("عرض الإعلان")}</Link>
                            <button type="button" data-testid="story-viewer-close" onClick={() => setViewer(null)} className="rounded-full border border-[var(--border)] px-3 py-1.5 text-xs font-arabic font-bold text-[var(--text)] min-h-11">{tr("إغلاق")}</button>
                        </div>
                    </div>
                </div>
            )}
        </section>
    );
}
