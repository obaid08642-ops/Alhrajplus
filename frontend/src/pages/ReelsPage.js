import { useCallback, useEffect, useState, useRef } from "react";
import { Link, useNavigate } from "react-router-dom";
import api from "@/lib/api";
import { Heart, MessageCircle, Share2, ChevronUp, ChevronDown, Volume2, VolumeX, ArrowLeft, Clapperboard, Plus, Pause, Play, Flag, Ban, Eye } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { loginUrlFor } from "@/lib/guestGate";
import { tr } from "@/contexts/I18nContext";
import { useCountry } from "@/contexts/CountryContext";
import { toast } from "sonner";
import PriceDisplay from "@/components/listings/PriceDisplay";
import { LISTINGS_PAGE_LIMIT, listingPageState, appendUniqueById } from "@/lib/cursorPaging";
import { cleanReels as cleanReelsContract, isTimeoutError, reelReportPayload, REEL_REPORT_REASONS } from "@/lib/reelsMap";
import { REPORT_REASON_LABELS } from "@/lib/reportReasons";
import ReportDialog from "@/components/ReportDialog";
import { captionTrackSrc } from "@/lib/captions";


const BIDI_RE = /[\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c\ufeff\u{e0000}-\u{e007f}]/gu;
function safeStr(v, max = 300) { try { if (typeof v !== "string") return ""; return v.replace(BIDI_RE, "").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "").slice(0, max); } catch (_) { return ""; } }
function safeNum(v, max = 1e15) { try { if (typeof v === "boolean" || v == null || typeof v === "object") return 0; const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0; } catch (_) { return 0; } }
function safeId(v) { try { const s = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v : ""; return /^[A-Za-z0-9_-]{1,64}$/.test(s) && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : null; } catch (_) { return null; } }
function safeUrl(v) { try { const s = safeStr(v, 2048).trim(); if (!s || /[\s\\]/.test(s)) return ""; if (s.startsWith("/")) return s.startsWith("//") ? "" : s; const u = new URL(s); if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) return ""; return u.href; } catch (_) { return ""; } }
function isObj(v) { try { return !!v && typeof v === "object" && !Array.isArray(v); } catch (_) { return false; } }

function cleanReels(raw) {
    // S19 contract: videos[]/video_url + poster + reel_view_count;
    // unplayable rows are dropped by the shared cleaner.
    return cleanReelsContract(raw).map((r) => ({
        ...r, title: safeStr(r.title, 300), city: safeStr(r.city, 100),
    }));
}
function safeCursor(v) {
    try {
        if (typeof v === "string") { const s = safeStr(v, 512); return s && s !== "__proto__" ? s : null; }
        if (typeof v === "number" && Number.isFinite(v)) return v;
        return null;
    } catch (_) { return null; }
}
function pageState(data) {
    try {
        const st = listingPageState(data);
        return { items: Array.isArray(st?.items) ? st.items : [], nextCursor: safeCursor(st?.nextCursor) };
    } catch (_) { return { items: [], nextCursor: null }; }
}

export default function ReelsPage() {
    const nav = useNavigate();
    const { user } = useAuth();
    const { country } = useCountry();
    const [reels, setReels] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState("");
    const [active, setActive] = useState(0);
    const [muted, setMuted] = useState(true);
    const [favs, setFavs] = useState({}); // {listingId: bool}
    const [paused, setPaused] = useState(false);
    const [progress, setProgress] = useState({});
    const refs = useRef([]);
    // Short-videos keyset cursor: pages past the first 20 as the
    // viewer nears the end (backend next_cursor, no offset).
    const [nextCursor, setNextCursor] = useState(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const feedGenRef = useRef(0);
    const scrollerRef = useRef(null);
    const [categoryId, setCategoryId] = useState("");
    const [cityId, setCityId] = useState("");
    const [categories, setCategories] = useState([]);
    const [cities, setCities] = useState([]);
    const [reportFor, setReportFor] = useState(null);
    const [viewCounts, setViewCounts] = useState({});
    const viewedRef = useRef(new Set());

    useEffect(() => {
        // Country switch invalidates category/city ids (isolation).
        setCategoryId(""); setCityId("");
        let alive = true;
        const cc = /^[A-Za-z]{2}$/.test(String(country || "")) ? String(country).toUpperCase() : undefined;
        api.get("/meta/categories", { params: { country_code: cc, view: "summary" } })
            .then(({ data }) => {
                if (!alive) return;
                const rows = Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []);
                // Dedupe by id AND name, and drop any row that is
                // itself the all-categories label: the select prepends that
                // option, so such a row duplicated the label.
                const seenCat = new Set();
                setCategories(rows.filter((c) => safeId(c?.id) && c?.key !== "all").slice(0, 100)
                    .map((c) => ({ id: safeId(c.id), name: safeStr(c.name_ar || c.name, 100) }))
                    .filter((c) => c.name && c.name !== "كل الفئات" // i18n-data: DB label comparison, not UI copy
                        && !seenCat.has(c.id) && !seenCat.has(c.name)
                        && seenCat.add(c.id) && seenCat.add(c.name)));
            }).catch(() => { if (alive) setCategories([]); });
        api.get("/locations/children", { params: { country: cc, level: "adm2", limit: 200 } })
            .then(({ data }) => {
                if (!alive) return;
                const rows = Array.isArray(data?.items) ? data.items : (Array.isArray(data) ? data : []);
                const seenCity = new Set();
                setCities(rows.filter((c) => safeId(c?.id)).slice(0, 200)
                    .map((c) => ({ id: safeId(c.id), name: safeStr(c.name_ar || c.name, 100) }))
                    .filter((c) => c.name && c.name !== "كل المدن" // i18n-data: DB label comparison, not UI copy
                        && !seenCity.has(c.id) && !seenCity.has(c.name)
                        && seenCity.add(c.id) && seenCity.add(c.name)));
            }).catch(() => { if (alive) setCities([]); });
        return () => { alive = false; };
    }, [country]);

    const loadReels = useCallback(async (signal) => {
        setLoading(true);
        setLoadError("");
        try {
            feedGenRef.current += 1;
            const cc = /^[A-Za-z]{2}$/.test(String(country || "")) ? String(country).toUpperCase() : undefined;
            const params = { limit: LISTINGS_PAGE_LIMIT, country_code: cc };
            if (safeId(categoryId)) params.category_id = safeId(categoryId);
            if (safeId(cityId)) params.city_id = safeId(cityId);
            const { data } = await api.get("/listings/short-videos", { params, signal, timeout: 15000 });
            if (signal?.aborted) return;
            const first = pageState(data);
            setReels(cleanReels(first.items));
            setNextCursor(first.nextCursor);
            setActive(0);
            // The scroller keeps its old offset on filter/country
            // change, so the visible reel and the playing reel
            // disagreed until the next scroll.
            try { scrollerRef.current?.scrollTo({ top: 0 }); } catch (_) {}
        } catch (err) {
            let code = "", ename = ""; try { code = err?.code; ename = err?.name; } catch (_) {}
            if (code === "ERR_CANCELED" || ename === "CanceledError" || ename === "AbortError") return;
            setReels([]);
            setLoadError(isTimeoutError(err)
                ? tr("انتهت مهلة تحميل الفيديوهات، تحقق من الاتصال وحاول مجددًا")
                : tr("تعذر تحميل الفيديوهات"));
        } finally {
            if (!signal?.aborted) setLoading(false);
        }
    }, [country, categoryId, cityId]);

    useEffect(() => {
        const ctrl = new AbortController();
        loadReels(ctrl.signal);
        return () => ctrl.abort();
    }, [loadReels, country]);

    useEffect(() => {
        refs.current.forEach((v, i) => {
            if (!v) return;
            try {
                if (i === active && !paused) { const p = v.play(); if (p && p.catch) p.catch(() => {}); }
                else v.pause();
            } catch (_) {}
        });
    }, [active, reels, paused]);

    // Count a view once per reel per session (server dedupes per
    // viewer per day; guests key on a local anonymous device id).
    useEffect(() => {
        const reel = reels[active];
        const id = safeId(reel?.id);
        if (!id || viewedRef.current.has(id)) return undefined;
        // Dwell gate (quota audit post-757): scrolling past a reel
        // in under 1.5s is not a view and must not spend a POST +
        // D1 write. The timer is cancelled when the active reel
        // changes, so only a settled reel counts.
        const dwell = setTimeout(() => {
        if (viewedRef.current.has(id)) return;
        viewedRef.current.add(id);
        let deviceId = "";
        try {
            deviceId = window.localStorage.getItem("shaary_reel_device") || "";
            if (!/^[A-Za-z0-9_-]{8,128}$/.test(deviceId)) {
                deviceId = (window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`).replace(/[^A-Za-z0-9_-]/g, "");
                window.localStorage.setItem("shaary_reel_device", deviceId);
            }
        } catch (_) {}
        const cc = /^[A-Za-z]{2}$/.test(String(country || "")) ? String(country).toUpperCase() : undefined;
        api.post(`/listings/${encodeURIComponent(id)}/reel-view`,
            { device_id: deviceId || undefined },
            { params: { country_code: cc }, timeout: 10000 })
            .then(({ data }) => {
                if (isObj(data) && Number.isFinite(data.reel_view_count)) {
                    setViewCounts((v) => ({ ...v, [id]: data.reel_view_count }));
                }
            }).catch(() => {});
        }, 1500);
        return () => clearTimeout(dwell);
    }, [active, reels, country]);

    // U-017: reason menu only opens the confirm dialog (reason +
    // optional details + context preview); cancel = zero requests.
    const [reportReason, setReportReason] = useState("scam");
    const [reportDialogFor, setReportDialogFor] = useState(null);
    const reportReel = async (l, reason, details) => {
        const payload = reelReportPayload(l?.id, reason);
        if (!payload) throw new Error("reel_report_payload_missing");
        await api.post("/reports", { ...payload, details });
        toast.success(tr("تم إرسال البلاغ"));
        setReportDialogFor(null);
    };

    const blockSeller = async (l) => {
        const uid = safeId(l?.user_id) || safeId(l?.seller_id);
        if (!uid) return;
        if (!user) return nav(loginUrlFor("/reels"));
        try {
            await api.post(`/blocks/${encodeURIComponent(uid)}`);
            toast.success(tr("تم حظر البائع"));
            setReels((prev) => prev.filter((r) => (safeId(r.user_id) || safeId(r.seller_id)) !== uid));
        } catch (_) { toast.error(tr("تعذر حظر البائع")); }
    };

    const loadMoreReels = useCallback(async () => {
        if (!nextCursor || loadingMore) return;
        setLoadingMore(true);
        const gen = feedGenRef.current;
        try {
            const cc = /^[A-Za-z]{2}$/.test(String(country || "")) ? String(country).toUpperCase() : undefined;
            const params = { limit: LISTINGS_PAGE_LIMIT, country_code: cc, cursor: nextCursor };
            if (safeId(categoryId)) params.category_id = safeId(categoryId);
            if (safeId(cityId)) params.city_id = safeId(cityId);
            const { data } = await api.get("/listings/short-videos", { params, timeout: 15000 });
            if (gen !== feedGenRef.current) return;
            const next = pageState(data);
            const fresh = cleanReels(next.items);
            setReels((prev) => { try { const merged = appendUniqueById(prev, fresh); return Array.isArray(merged) ? cleanReels(merged) : prev; } catch (_) { const seen = new Set(prev.map((p) => p.id)); return [...prev, ...fresh.filter((f) => !seen.has(f.id))]; } });
            setNextCursor(next.nextCursor);
        } catch (_) {
            // Rejected/expired cursor: stop paging, keep the feed.
            if (gen === feedGenRef.current) setNextCursor(null);
        } finally { setLoadingMore(false); }
    }, [nextCursor, loadingMore, country, categoryId, cityId]);

    const onScroll = (e) => {
        const h = Number(e?.target?.clientHeight), top = Number(e?.target?.scrollTop);
        if (!Number.isFinite(h) || h <= 0 || !Number.isFinite(top) || reels.length === 0) return;
        const idx = Math.max(0, Math.min(reels.length - 1, Math.round(top / h)));
        if (idx !== active) { setActive(idx); setPaused(false); }
        if (idx >= reels.length - 3) loadMoreReels();
    };
    const goTo = (index) => {
        if (!Number.isFinite(index) || reels.length === 0) return;
        const next = Math.max(0, Math.min(reels.length - 1, Math.trunc(index)));
        scrollerRef.current?.scrollTo({ top: next * scrollerRef.current.clientHeight, behavior: "smooth" });
        setActive(next); setPaused(false);
    };

    const toggleFav = async (l) => {
        if (!user) return nav(loginUrlFor(safeId(l?.id) ? `/listing/${safeId(l.id)}` : "/reels"));
        const id = safeId(l?.id);
        if (!id) return;
        try {
            const { data } = await api.post(`/favorites/${encodeURIComponent(id)}/toggle`);
            setFavs((f) => ({ ...f, [id]: isObj(data) && data.favorited === true }));
        } catch (_) { toast.error(tr("تعذر تحديث المفضلة، حاول مرة أخرى")); }
    };

    const messageSeller = (l) => {
        const uid = safeId(l?.user_id), lid = safeId(l?.id);
        if (!user) return nav(loginUrlFor(uid && lid ? `/chat?to=${uid}&listing=${lid}` : "/reels"));
        if (!uid || !lid) return;
        nav(`/chat?to=${encodeURIComponent(uid)}&listing=${encodeURIComponent(lid)}`);
    };

    const goBack = () => {
        // history.length counts pages from other sites: a deep
        // link opened from search/share exited Shaary entirely.
        // The router's own idx is the in-app depth (BackBar law).
        const idx = window.history?.state?.idx;
        if (typeof idx === "number" && idx > 0) nav(-1);
        else nav("/");
    };

    const shareReel = async (l) => {
        const id = safeId(l?.id);
        if (!id) return;
        const title = safeStr(l?.title, 200);
        const url = `${window.location.origin}/listing/${encodeURIComponent(id)}`;
        try {
            if (navigator.share) {
                await navigator.share({ title, text: `${title} - ${tr("شاري")}`, url });
            } else {
                await navigator.clipboard.writeText(url);
                toast.success(tr("تم نسخ رابط الإعلان"));
            }
        } catch (e) { if (e?.name !== "AbortError") toast.error(tr("تعذر تنفيذ الإجراء")); }
    };

    const filterBar = (
        <div className="flex w-full flex-nowrap gap-2" data-testid="reels-filters">
            <select aria-label={tr("الفئة")} data-testid="reels-category-filter" value={categoryId}
                onChange={(e) => setCategoryId(safeId(e.target.value) || "")}
                className="min-h-11 bg-[var(--surface)] min-w-0 flex-1 basis-0 truncate text-[var(--text)] border border-[var(--border-strong)] rounded-full px-4 py-2 text-sm font-bold font-arabic shadow-sm focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]">
                <option value="">{tr("كل الفئات")}</option>
                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <select aria-label={tr("المدينة")} data-testid="reels-city-filter" value={cityId}
                onChange={(e) => setCityId(safeId(e.target.value) || "")}
                className="min-h-11 bg-[var(--surface)] min-w-0 flex-1 basis-0 truncate text-[var(--text)] border border-[var(--border-strong)] rounded-full px-4 py-2 text-sm font-bold font-arabic shadow-sm focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]">
                <option value="">{tr("كل المدن")}</option>
                {cities.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
        </div>
    );

    // Non-viewer states keep the same chrome as the viewer (back +
    // title + upload) inside the safe viewport: no trapped screen,
    // no huge empty void, nothing sliding under the bottom bar.
    const stateShell = (body) => (
        <div data-testid="reels-state" className="mx-auto flex min-h-[100dvh] w-full max-w-xl flex-col px-4" style={{ paddingTop: "max(0.75rem, env(safe-area-inset-top))", paddingBottom: "max(1.5rem, env(safe-area-inset-bottom))" }}>
            <div className="flex min-h-12 items-center gap-2">
                <button type="button" data-testid="reels-back-btn" onClick={goBack} aria-label={tr("رجوع")} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-sm focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]">
                    <ArrowLeft className="h-5 w-5 rtl:rotate-180" aria-hidden="true" />
                </button>
                <h1 className="flex-1 font-arabic text-xl font-black text-[var(--text)]">{tr("قصص")}</h1>
                <Link to="/post?video=1" data-testid="reels-upload-btn" className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-full bg-[var(--primary)] px-4 font-arabic text-sm font-bold text-[var(--primary-fg)] shadow-sm focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]">
                    <Plus className="h-4 w-4" strokeWidth={2.8} aria-hidden="true" />{tr("ارفع ستوري")}
                </Link>
            </div>
            <div className="flex flex-1 items-center justify-center py-6">
                <div className="flex min-h-[min(480px,72dvh)] w-full flex-col items-center justify-center rounded-[24px] border border-[var(--border)] bg-[var(--surface)] px-5 py-8 text-center shadow-sm">{body}</div>
            </div>
        </div>
    );

    if (loading) return stateShell(
        <div role="status" aria-live="polite">
            <Clapperboard className="mx-auto mb-3 h-14 w-14 text-[var(--primary-text)]" strokeWidth={1.7} aria-hidden="true" />
            <p className="font-arabic font-bold text-[var(--text)]">{tr("جاري تحميل الفيديوهات...")}</p>
        </div>
    );

    if (loadError) return stateShell(
        <div role="alert">
            <Clapperboard className="mx-auto mb-3 h-14 w-14 text-[var(--danger)]" strokeWidth={1.7} aria-hidden="true" />
            <p className="mb-4 font-arabic font-bold text-[var(--text)]">{loadError}</p>
            <button type="button" onClick={() => loadReels()} className="min-h-11 rounded-full bg-[var(--primary)] px-6 font-arabic text-sm font-bold text-[var(--primary-fg)]">{tr("إعادة المحاولة")}</button>
        </div>
    );

    if (reels.length === 0) return stateShell(
        <div>
            <Clapperboard className="mx-auto mb-3 h-14 w-14 text-[var(--primary-text)]" strokeWidth={1.7} aria-hidden="true" />
            <h2 className="mb-2 font-arabic text-2xl font-black text-[var(--text)]">{(categoryId || cityId) ? tr("لا توجد فيديوهات مطابقة") : tr("لا توجد قصص فيديو بعد")}</h2>
            <p className="mb-5 font-arabic-body text-sm text-[var(--text-muted)]">{(categoryId || cityId) ? tr("لا توجد فيديوهات مطابقة لهذه الفلاتر") : tr("كن أول من ينشر إعلانًا بفيديو قصير")}</p>
            <div className="mb-5 w-full">{filterBar}{(categoryId || cityId) && <button type="button" data-testid="reels-clear-filters" onClick={() => { setCategoryId(""); setCityId(""); }} className="mt-3 min-h-11 rounded-full border border-[var(--border)] px-5 font-arabic text-sm font-bold text-[var(--text)]">{tr("مسح كل الفلاتر")}</button>}</div>
            <div className="flex flex-wrap items-center justify-center gap-2">
                <Link to="/post?video=1" data-testid="reels-empty-post-btn" className="inline-flex min-h-11 items-center rounded-full bg-[var(--primary)] px-6 font-arabic text-sm font-bold text-[var(--primary-fg)]">{tr("انشر أول ستوري")}</Link>
                <Link to="/search" data-testid="reels-empty-browse-btn" className="inline-flex min-h-11 items-center rounded-full border border-[var(--border)] bg-[var(--surface)] px-6 font-arabic text-sm font-bold text-[var(--text)]">{tr("تصفح كل الإعلانات")}</Link>
            </div>
        </div>
    );

    return (
        <div data-testid="reels-viewer" className="fixed inset-0 z-[70] h-[100dvh] w-full overflow-hidden bg-[var(--brand-black)] text-[var(--on-media)]" aria-label={tr("فيديوهات الإعلانات")}>
            {/* The viewer intentionally covers the app chrome. Controls use the device safe-area so they are never hidden behind a notch or browser UI. */}
            <button type="button" data-testid="reels-back-btn" onClick={goBack} aria-label={tr("رجوع")} style={{ top: "max(0.75rem, env(safe-area-inset-top))" }} className="absolute start-3 z-30 flex h-11 items-center gap-1 rounded-full bg-[var(--brand-black)] px-3.5 text-[var(--on-media)] shadow-lg focus:outline-none focus:ring-2 focus:ring-[var(--border)]"><span className="font-arabic text-sm font-bold">{tr("رجوع")}</span>
                <ArrowLeft className="w-5 h-5 rtl:rotate-180" aria-hidden="true" />
            </button>
            <Link to="/post?video=1" data-testid="reels-upload-btn" aria-label={tr("ارفع ستوري فيديو")} style={{ top: "max(0.75rem, env(safe-area-inset-top))" }} className="absolute end-3 z-30 flex min-h-11 items-center gap-1.5 whitespace-nowrap bg-[var(--primary)] text-[var(--primary-fg)] px-4 rounded-full shadow-lg focus:outline-none focus:ring-2 focus:ring-[var(--border)]">
                <Plus className="w-4 h-4" strokeWidth={2.8} />
                <span className="text-sm font-arabic font-bold">{tr("ارفع ستوري")}</span>
            </Link>

            <div className="absolute top-[max(3.5rem,calc(env(safe-area-inset-top)+3rem))] inset-x-0 z-30 px-3 pointer-events-none">
                <div className="pointer-events-auto mx-auto w-full max-w-xl">{filterBar}</div>
            </div>
            <div ref={scrollerRef} onScroll={onScroll} className="h-full overflow-y-scroll snap-y snap-mandatory no-scrollbar">
                {reels.map((l, i) => (
                    <div key={l.id} className="h-full w-full snap-start relative flex items-center justify-center">
                        <video ref={(el) => (refs.current[i] = el)} src={l.videos[0]} muted={muted} playsInline preload={i === active ? "metadata" : "none"} poster={l.poster_url || l.images?.[0] || undefined} onTimeUpdate={(e) => {
                            // React can clear synthetic-event.currentTarget before a deferred functional
                            // state updater runs. Capture the native media element synchronously.
                            const video = e.currentTarget;
                            const duration = Number(video?.duration);
                            const currentTime = Number(video?.currentTime);
                            const ratio = Number.isFinite(duration) && duration > 0 && Number.isFinite(currentTime)
                                ? Math.max(0, Math.min(1, currentTime / duration))
                                : 0;
                            setProgress((p) => ({ ...p, [i]: ratio }));
                        }} onEnded={() => i < reels.length - 1 ? goTo(i + 1) : goTo(0)} onError={() => { setReels((prev) => prev.filter((r) => r.id !== l.id)); toast.error(tr("تعذر تشغيل الفيديو")); }} aria-label={l.title || tr("فيديو")} className="w-full h-full object-cover"><track kind="captions" src={captionTrackSrc(l.captions_url)} srcLang="ar" label={tr("العربية")} default /></video>
                        <div className="absolute top-[max(7rem,calc(env(safe-area-inset-top)+6.25rem))] inset-x-4 z-20 flex gap-1" aria-label={tr("تقدم الفيديوهات")}>{reels.map((_, bar) => <button type="button" key={bar} onClick={() => goTo(bar)} className="flex h-11 flex-1 items-center" aria-label={`${tr("فيديو")} ${bar + 1}`}><span className="block h-1 w-full overflow-hidden rounded-full bg-[var(--media-overlay)]"><span className="block h-full bg-[var(--surface)]" style={{ width: `${bar < active ? 100 : bar === active ? (progress[active] || 0) * 100 : 0}%` }} /></span></button>)}</div>
                        {/* Overlay info */}
                        <div className="absolute inset-x-0 bottom-0 p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] bg-[var(--media-overlay)]">
                            <Link to={`/listing/${encodeURIComponent(l.id)}`} className="block text-[var(--on-media)] mb-3">
                                <h3 className="font-arabic font-bold text-base line-clamp-2 mb-1">{l.title}</h3>
                                <div className="text-[var(--on-media)] [&_*]:!text-[var(--on-media)]"><PriceDisplay listing={l} size="wide" /></div>
                                <div className="text-xs text-[var(--on-media)] font-arabic-body flex items-center gap-2">
                                    <span>{l.city}</span>
                                    <span className="inline-flex items-center gap-1" data-testid={`reel-views-${l.id}`}><Eye className="w-4 h-4" />{safeNum(viewCounts[l.id] ?? l.reel_view_count)}</span>
                                </div>
                            </Link>
                            {/* Twin CTA row — owner mandate: never leave the
                                bottom of the reel empty. Primary = view ad,
                                Accent = chat with seller. */}
                            <div className="flex gap-2">
                                <Link
                                    to={`/listing/${encodeURIComponent(l.id)}`}
                                    data-testid={`reel-open-${l.id}`}
                                    className="flex-1 text-center bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] py-3 rounded-2xl font-arabic font-bold text-sm shadow-lg shadow-[var(--primary)]/30 active:scale-[0.97] transition-all"
                                >
                                    {tr("عرض الإعلان")}
                                </Link>
                                <button type="button"
                                    onClick={() => messageSeller(l)}
                                    data-testid={`reel-contact-${l.id}`}
                                    className="flex-1 text-center bg-[var(--accent)] hover:opacity-90 text-[var(--on-lime)] py-3 rounded-2xl font-arabic font-bold text-sm shadow-lg shadow-[var(--accent)]/30 active:scale-[0.97] transition-all"
                                >
                                    {tr("تواصل مع البائع")}
                                </button>
                            </div>
                        </div>
                        {/* Right action bar */}
                        <div className="absolute end-3 bottom-36 flex flex-col gap-4 text-[var(--on-media)]" style={{ bottom: "max(9rem, calc(env(safe-area-inset-bottom) + 8rem))" }}>
                            <button type="button" data-testid={`reel-fav-${l.id}`} onClick={() => toggleFav(l)} className="flex flex-col items-center gap-1"><div className={`w-11 h-11 rounded-full backdrop-blur flex items-center justify-center ${favs[l.id] ? "bg-[var(--danger)]" : "bg-[var(--media-overlay)]"}`}><Heart className={`w-5 h-5 ${favs[l.id] ? "fill-[var(--on-media)]" : ""}`} /></div><span className="text-[12px]">{tr("مفضلة")}</span></button>
                            <button type="button" data-testid={`reel-msg-${l.id}`} onClick={() => messageSeller(l)} className="flex flex-col items-center gap-1"><div className="w-11 h-11 rounded-full bg-[var(--media-overlay)] backdrop-blur flex items-center justify-center"><MessageCircle className="w-5 h-5" /></div><span className="text-[12px]">{tr("رسالة")}</span></button>
                            <button type="button" data-testid={`reel-share-${l.id}`} onClick={() => shareReel(l)} className="flex flex-col items-center gap-1"><div className="w-11 h-11 rounded-full bg-[var(--media-overlay)] backdrop-blur flex items-center justify-center"><Share2 className="w-5 h-5" /></div><span className="text-[12px]">{tr("شارك")}</span></button>
                            <button type="button" data-testid={`reel-report-${l.id}`} onClick={() => user ? setReportFor(reportFor === l.id ? null : l.id) : nav(loginUrlFor("/reels"))} className="flex flex-col items-center gap-1"><div className="w-11 h-11 rounded-full bg-[var(--media-overlay)] backdrop-blur flex items-center justify-center"><Flag className="w-5 h-5" /></div><span className="text-[12px]">{tr("إبلاغ")}</span></button>
                            <button type="button" data-testid={`reel-block-${l.id}`} onClick={() => blockSeller(l)} className="flex flex-col items-center gap-1"><div className="w-11 h-11 rounded-full bg-[var(--media-overlay)] backdrop-blur flex items-center justify-center"><Ban className="w-5 h-5" /></div><span className="text-[12px]">{tr("حظر")}</span></button>
                            {reportFor === l.id && (
                                <div className="absolute end-14 bottom-0 w-48 rounded-2xl bg-[var(--media-overlay)] backdrop-blur p-2 flex flex-col gap-1" data-testid={`reel-report-menu-${l.id}`}>
                                    {REEL_REPORT_REASONS.map((reason) => (
                                        <button type="button" key={reason} data-testid={`reel-report-${l.id}-${reason}`}
                                            onClick={() => { setReportReason(reason); setReportDialogFor(l.id); setReportFor(null); }}
                                            className="flex min-h-11 items-center text-start text-xs font-arabic px-3 py-2 rounded-xl hover:bg-[var(--media-overlay)]">
                                            {tr(REPORT_REASON_LABELS[reason] || reason)}
                                        </button>
                                    ))}
                                </div>
                            )}
                            <button type="button" onClick={() => goTo(active - 1)} disabled={active === 0} className="flex flex-col items-center gap-1 disabled:opacity-35" aria-label={tr("السابق")}><div className="w-11 h-11 rounded-full bg-[var(--media-overlay)] backdrop-blur flex items-center justify-center"><ChevronUp className="w-5 h-5" /></div></button>
                            <button type="button" onClick={() => setPaused((v) => !v)} className="flex flex-col items-center gap-1" aria-label={paused ? tr("تشغيل") : tr("إيقاف مؤقت")}><div className="w-11 h-11 rounded-full bg-[var(--media-overlay)] backdrop-blur flex items-center justify-center">{paused ? <Play className="w-5 h-5" /> : <Pause className="w-5 h-5" />}</div></button>
                            <button type="button" onClick={() => setMuted(!muted)} aria-label={muted ? tr("تشغيل الصوت") : tr("كتم الصوت")} aria-pressed={!muted} className="flex flex-col items-center gap-1"><div className="w-11 h-11 rounded-full bg-[var(--media-overlay)] backdrop-blur flex items-center justify-center">{muted ? <VolumeX className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}</div></button>
                            <button type="button" onClick={() => goTo(active + 1)} disabled={active === reels.length - 1} className="flex flex-col items-center gap-1 disabled:opacity-35" aria-label={tr("التالي")}><div className="w-11 h-11 rounded-full bg-[var(--media-overlay)] backdrop-blur flex items-center justify-center"><ChevronDown className="w-5 h-5" /></div></button>
                        </div>
                    </div>
                ))}
            </div>
            <ReportDialog open={!!reportDialogFor}
                title={tr("الإبلاغ عن الإعلان")}
                initialReason={reportReason}
                contextPreview={(reels.find((r) => r.id === reportDialogFor) || {}).title || ""}
                onClose={() => setReportDialogFor(null)}
                onSubmit={async (reason, details) => {
                    const reel = reels.find((r) => r.id === reportDialogFor);
                    if (!reel) throw new Error("reel_missing");
                    await reportReel(reel, reason, details);
                }} />
        </div>
    );
}
