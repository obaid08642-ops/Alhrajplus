import { Link, useNavigate, useLocation } from "react-router-dom";
import { barePathOf } from "@/lib/barePath";
import { Search, Mic, Clock, TrendingUp, X, Loader2, Flame, Plus } from "lucide-react";
import { ShaaryMark } from "@/components/ui";
import { useAuth } from "@/contexts/AuthContext";
import { loginUrlFor } from "@/lib/guestGate";
import { useI18n, tr } from "@/contexts/I18nContext";
import { useState, useRef, useEffect, lazy, Suspense } from "react";
import api from "@/lib/api";
import { fetchSuggestions } from "@/lib/searchSuggest";
import { magneticOffsetOf } from "@/lib/chromeMotion";
import { toast } from "sonner";
// Search-suggestion highlighting only renders inside the open
// suggestions dropdown: lazy so it stays out of the entry chunk.
const HighlightedText = lazy(() => import("@/lib/highlight"));

// NotificationBell renders null for guests, so keep its chunk (and its
// socket/sound/link deps) out of the guest first-paint bundle: load it
// only once a user is signed in.
const NotificationBell = lazy(() => import("@/components/NotificationBell"));


// Malformed-payload guards: API rows/context values may be null,
// objects, or oversized; nothing below may crash render or a request.
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const safeText = (v, max) => (typeof v === "string" ? v.trim().slice(0, max)
    : typeof v === "number" && Number.isFinite(v) ? String(v).slice(0, max) : "");
const safeCount = (v) => {
    const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
    return Number.isFinite(n) && n > 0 ? Math.min(1000000, Math.floor(n)) : 0;
};
const normQuery = (v) => safeText(v, 200);
const itemsOf = (data) => (Array.isArray(data) ? data
    : Array.isArray(data?.items) ? data.items : []);
function normAutoSugg(data) {
    const seen = new Set(); const out = [];
    for (const row of itemsOf(data)) {
        const q = normQuery(isRecord(row) ? row.query ?? row.text : row);
        if (!q || seen.has(q)) continue;
        seen.add(q); out.push(q);
        if (out.length >= 8) break;
    }
    return out;
}
function normTrending(data) {
    const seen = new Set(); const out = [];
    for (const row of itemsOf(data)) {
        if (!isRecord(row)) continue;
        const query = normQuery(row.query);
        if (!query || seen.has(query)) continue;
        seen.add(query); out.push({ query, count: safeCount(row.count) });
        if (out.length >= 8) break;
    }
    return out;
}
function normHistory(data) {
    const seen = new Set(); const out = [];
    for (const row of itemsOf(data)) {
        if (!isRecord(row)) continue;
        const query = normQuery(row.query);
        const id = safeText(row.id, 128) || query;
        if (!query || !id || seen.has(id)) continue;
        seen.add(id); out.push({ id, query });
        if (out.length >= 8) break;
    }
    return out;
}

export default function TopBar() {
    const { user } = useAuth();
    const { t, lang, isRTL } = useI18n();
    const nav = useNavigate();
    const location = useLocation();
    const [showSugg, setShowSugg] = useState(false);
    const [searchVal, setSearchVal] = useState("");
    const [trending, setTrending] = useState([]);
    const [history, setHistory] = useState([]);
    const [autoSugg, setAutoSugg] = useState([]);
    const [voiceStatus, setVoiceStatus] = useState("");
    const [searchFocused, setSearchFocused] = useState(false);
    const [scrolled, setScrolled] = useState(false);
    const postBtnRef = useRef(null);
    const [voicePhase, setVoicePhase] = useState("idle");
    const ref = useRef();
    const searchRef = useRef();
    const inputRef = useRef();
    const suggDebounce = useRef(null);
    const suggSeq = useRef(0);
    const loadSeq = useRef(0);
    const submitRef = useRef(false);
    const voiceRef = useRef(false);
    const historyBusyRef = useRef(new Set());
    const clearBusyRef = useRef(false);
    const historyCacheRef = useRef(null); // { userKey, at, rows } 60s
    const rtl = isRTL === true;
    const signedIn = isRecord(user);
    const userKey = signedIn ? safeText(user.id, 128) : "";

    // Live autocomplete (debounced) — calls /api/search/suggest
    useEffect(() => {
        if (suggDebounce.current) clearTimeout(suggDebounce.current);
        const q = normQuery(searchVal);
        const seq = ++suggSeq.current;
        if (q.length < 2) { setAutoSugg([]); return; }
        suggDebounce.current = setTimeout(async () => {
            // Abort + prefix session cache + retry:false + 429
            // cooldown live in searchSuggest.js; null keeps the
            // previous list instead of flickering to empty.
            const data = await fetchSuggestions(api, q, { lang });
            if (data != null && seq === suggSeq.current) {
                setAutoSugg(normAutoSugg(data));
            }
        }, 180);
        return () => { if (suggDebounce.current) clearTimeout(suggDebounce.current); };
    }, [searchVal, lang]);

    // Static placeholder (owner report 2027-01-01): rotating hints
    // read as flicker/pulse on the search screen. One stable label.
    // Pages that own a search field (/search, /map) hide this header
    // field entirely — never two search fields on one screen.
    const barePath = barePathOf(location.pathname).replace(/\/+$/, "") || "/";
    const ownSearchPage = barePath === "/search" || barePath === "/map" || barePath.startsWith("/category/");

    // Shrinking title: once scrolled, the brand compacts and the
    // header turns to glass (index.css header[data-scrolled]).
    useEffect(() => {
        let raf = 0;
        const onScroll = () => {
            if (raf) return;
            raf = requestAnimationFrame(() => {
                raf = 0;
                setScrolled(window.scrollY > 120);
            });
        };
        onScroll();
        window.addEventListener("scroll", onScroll, { passive: true });
        return () => { window.removeEventListener("scroll", onScroll); if (raf) cancelAnimationFrame(raf); };
    }, []);

    // Magnetic post button — desktop pointer:fine only, max 4px lean
    // toward the cursor; touch and reduced-motion never move it, so
    // no target ever shifts under a finger (re-evaluated 2027-01-01:
    // safe in this narrow form, rejected everywhere else).
    const onPostPointerMove = (e) => {
        const el = postBtnRef.current;
        if (!el || e.pointerType !== "mouse") return;
        try {
            if (!window.matchMedia("(pointer: fine)").matches) return;
            if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
        } catch (_) { return; }
        const r = el.getBoundingClientRect();
        const off = magneticOffsetOf(
            e.clientX - (r.left + r.width / 2),
            e.clientY - (r.top + r.height / 2));
        el.style.transform = `translate(${off.x}px, ${off.y}px)`;
    };
    const onPostPointerLeave = () => {
        if (postBtnRef.current) postBtnRef.current.style.transform = "";
    };

    useEffect(() => {
        const close = (e) => {
            if (!searchRef.current?.contains(e.target)) setShowSugg(false);
        };
        document.addEventListener("mousedown", close);
        return () => document.removeEventListener("mousedown", close);
    }, []);

    // A different (or signed-out) user must never see the prior history.
    useEffect(() => { loadSeq.current++; historyCacheRef.current = null; setHistory([]); }, [userKey]);

    // Load trending + history when search opens
    const loadSuggestions = async () => {
        const seq = ++loadSeq.current;
        try {
            // Trending rides the 30s public-read cache; history is
            // private, so a 60s per-account memory cache stops every
            // search-focus from refetching both.
            const cachedHistory = historyCacheRef.current;
            const historyFresh = signedIn && cachedHistory
                && cachedHistory.userKey === userKey
                && Date.now() - cachedHistory.at < 60000;
            const [t1, h1] = await Promise.all([
                api.get("/search/trending", { params: { limit: 8 } }),
                !signedIn ? Promise.resolve({ data: [] })
                    : historyFresh ? Promise.resolve({ data: cachedHistory.rows })
                    : api.get("/search/history", { params: { limit: 8 } }),
            ]);
            if (seq !== loadSeq.current) return;
            setTrending(normTrending(t1.data));
            const rows = normHistory(h1.data);
            if (signedIn && !historyFresh) {
                historyCacheRef.current = { userKey, at: Date.now(), rows };
            }
            setHistory(rows);
        } catch (e) { /* silent */ }
    };

    const submitSearch = async (q) => {
        const query = normQuery(q);
        if (!query || submitRef.current) return;
        submitRef.current = true;
        setTimeout(() => { submitRef.current = false; }, 800);
        // No pre-log here: the search page logs the settled search
        // once (searchLog.js). Logging in both places double-counted
        // every TopBar search.
        historyCacheRef.current = null;
        setShowSugg(false);
        nav(`/search?q=${encodeURIComponent(query)}`);
    };

    const handleSearchKey = (e) => {
        if (e?.key === "Escape") { setShowSugg(false); return; }
        if (e?.key === "Enter") submitSearch(searchVal || e.target?.value);
    };

    const onSearchFocus = () => {
        setSearchFocused(true);
        setShowSugg(true);
        loadSuggestions();
    };

    const removeHistoryItem = async (id, e) => {
        e?.stopPropagation?.();
        const hid = safeText(id, 128);
        if (!hid || historyBusyRef.current.has(hid)) return;
        historyBusyRef.current.add(hid);
        try {
            await api.delete("/search/history", { data: { query: hid } });
            historyCacheRef.current = null;
            setHistory((h) => h.filter((x) => x.id !== hid));
        } catch (err) { toast.error(tr("تعذر تنفيذ الإجراء")); } finally { historyBusyRef.current.delete(hid); }
    };

    const clearAllHistory = async () => {
        if (clearBusyRef.current) return;
        clearBusyRef.current = true;
        try {
            await api.delete("/search/history", { data: { all: true } });
            historyCacheRef.current = null;
            setHistory([]);
        } catch (err) { toast.error(tr("تعذر تنفيذ الإجراء")); } finally { clearBusyRef.current = false; }
    };

    const startVoice = () => {
        if (voiceRef.current) return;
        const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SR) { setVoicePhase("error"); setVoiceStatus(tr("المتصفح لا يدعم البحث الصوتي؛ جرّب Chrome أو Safari الحديث")); return; }
        const startError = tr("تعذر بدء التسجيل");
        let r;
        try { r = new SR(); } catch (_) {
            setVoicePhase("error"); setVoiceStatus(startError); return;
        }
        voiceRef.current = true;
        let finalSeen = false;
        r.lang = lang === "en" ? "en-US" : "ar-SA";
        r.continuous = false;
        r.interimResults = true;
        setVoicePhase("requesting");
        setVoiceStatus(tr("جارٍ طلب إذن الميكروفون..."));
        r.onstart = () => { setVoicePhase("listening"); setVoiceStatus(tr("جارٍ الاستماع...")); };
        r.onresult = (e) => {
            const results = e?.results ? Array.from(e.results) : [];
            const text = normQuery(results
                .map((x) => safeText(x?.[0]?.transcript, 200)).join(" "));
            if (!finalSeen && results[results.length - 1]?.isFinal === true) {
                setSearchVal(text);
                finalSeen = true;
                setVoicePhase("transcribing");
                setVoiceStatus(tr("جارٍ تحويل الصوت إلى نص..."));
                setTimeout(() => { setVoicePhase("success"); setVoiceStatus(tr("تم تحويل الصوت إلى نص")); submitSearch(text); setTimeout(() => { setVoicePhase("idle"); setVoiceStatus(""); }, 900); }, 250);
            }
        };
        r.onerror = (e) => { voiceRef.current = false; setVoicePhase("error"); setVoiceStatus(e?.error === "not-allowed" ? tr("تم رفض إذن الميكروفون؛ اسمح به من إعدادات المتصفح") : tr("تعذر تشغيل الميكروفون")); };
        r.onend = () => { voiceRef.current = false; setVoicePhase((p) => p === "listening" ? "success" : p); };
        try { r.start(); } catch (_) { voiceRef.current = false; setVoicePhase("error"); setVoiceStatus(startError); }
    };
    // Batch 2 header (brief): background-colored, brand mark + name
    // + sign-in, full-width search below on mobile. Language and dark
    // mode live in the account/settings surface, not here. Desktop is
    // a recorded derivation (brief is phone-first): one top row with
    // the search inline and the primary destinations + lime add
    // action, since the floating bottom bar is mobile-only.
    return (
        <header data-scrolled={scrolled || undefined} className="sticky top-0 z-40 border-b border-[var(--border)] bg-[var(--bg)]" style={{ paddingTop: "env(safe-area-inset-top, 0px)" }}>
            <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-3 gap-y-2 px-[14px] py-2 sm:px-6" ref={ref} dir={rtl ? "rtl" : "ltr"}>
                <Link to="/" className="shaary-topbar-brand flex min-h-[48px] shrink-0 select-none items-center gap-2 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]" data-testid="logo-link" aria-label={tr("شاري")}>
                    <ShaaryMark size={36} />
                    <span className="font-arabic text-[20px] font-bold leading-none text-[var(--text)]">{tr("شاري")}</span>
                </Link>

                {/* Search with suggestions: full width below the brand
                    row on mobile, inline and flexible on desktop. */}
                {!ownSearchPage && (<div className="relative order-3 w-full min-w-0 lg:order-none lg:w-auto lg:max-w-[620px] lg:flex-1" ref={searchRef}>
                    <div className="flex min-h-[48px] items-center rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 shadow-sm transition-shadow focus-within:border-[var(--primary-strong)] focus-within:shadow-md">
                        <Search className="h-4 w-4 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
                        <input
                            ref={inputRef}
                            data-testid="search-input"
                            value={searchVal}
                            onChange={(e) => setSearchVal(String(e.target.value || "").slice(0, 200))} maxLength={200}
                            onFocus={onSearchFocus}
                            onBlur={() => setSearchFocused(false)}
                            placeholder={safeText(t("search_placeholder"), 120)} aria-label={tr("بحث")}
                            onKeyDown={handleSearchKey}
                            className="mx-2 min-w-0 flex-1 bg-transparent font-arabic-body text-[16px] text-[var(--text)] outline-none placeholder:text-[var(--text-muted)]"
                        />
                        {typeof window !== "undefined" && (window.SpeechRecognition || window.webkitSpeechRecognition) && <button type="button" data-testid="voice-search-btn" onClick={startVoice} title={tr("بحث صوتي")} aria-label={tr("بحث صوتي")} className="-my-1 hidden min-h-[48px] min-w-[48px] shrink-0 items-center justify-center text-[var(--text-muted)] transition-colors hover:text-[var(--primary-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] min-[400px]:flex">
                            <Mic className="h-4 w-4" aria-hidden="true" />
                        </button>}
                        {voiceStatus && <div className="absolute start-0 end-0 top-full z-50 mt-1 flex items-center gap-2 rounded-xl bg-[var(--secondary)] px-3 py-2 text-xs text-[var(--secondary-fg)] shadow-lg" role="status" aria-live="polite">{(voicePhase === "listening" || voicePhase === "transcribing") && <Loader2 className="inline-block h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />}{voiceStatus}</div>}
                    </div>

                    {/* Suggestions dropdown */}
                    {showSugg && (
                        <div data-testid="search-suggestions" data-origin="top-start" className="shaary-origin-menu absolute inset-x-0 top-full z-50 mt-2 max-h-[70vh] overflow-y-auto rounded-[20px] border border-[var(--border)] bg-[var(--surface)] py-2 font-arabic-body shadow-2xl">
                            {autoSugg.length > 0 && (
                                <div>
                                    <div className="flex items-center gap-1.5 px-4 py-2 text-xs text-[var(--text-muted)]">
                                        <Search className="h-3.5 w-3.5" aria-hidden="true" /> {tr("اقتراحات")}
                                    </div>
                                    {autoSugg.map((s, idx) => (
                                        <button type="button"
                                            key={`as-${idx}`}
                                            data-testid={`search-autosuggest-${idx}`}
                                            onClick={() => submitSearch(s)}
                                            className="flex min-h-[48px] w-full items-center gap-2 truncate px-4 py-2 text-start text-sm text-[var(--text)] hover:bg-[var(--primary-tint-bg)]"
                                        >
                                            <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
                                            <Suspense fallback={<span className="truncate">{s}</span>}><HighlightedText text={s} query={searchVal} className="truncate" /></Suspense>
                                        </button>
                                    ))}
                                </div>
                            )}
                            {history.length > 0 && (
                                <div className={autoSugg.length > 0 ? "mt-1 border-t border-[var(--border)] pt-1" : ""}>
                                    <div className="flex items-center justify-between px-4 py-2 text-xs text-[var(--text-muted)]">
                                        <span className="flex items-center gap-1.5"><Clock className="h-3.5 w-3.5" aria-hidden="true" /> {tr("آخر بحوثاتك")}</span>
                                        <button type="button" data-testid="search-history-clear-all" onClick={clearAllHistory} className="min-h-[48px] px-2 text-[var(--danger)] hover:underline">{tr("مسح الكل")}</button>
                                    </div>
                                    {history.map((h) => (
                                        <div key={h.id} data-testid={`search-history-${h.id}`} className="group flex items-center px-4 py-2 hover:bg-[var(--primary-tint-bg)]">
                                            <button type="button" onClick={() => submitSearch(h.query)} className="min-h-[48px] flex-1 truncate text-start text-sm text-[var(--text)]">{h.query}</button>
                                            <button type="button" data-testid={`search-history-del-${h.id}`} onClick={(e) => removeHistoryItem(h.id, e)} aria-label={tr("حذف")} className="flex min-h-[48px] min-w-[48px] items-center justify-center p-1.5 text-[var(--text-muted)] opacity-70 transition hover:text-[var(--danger)] focus:opacity-100 sm:opacity-0 sm:group-hover:opacity-100">
                                                <X className="h-3.5 w-3.5" aria-hidden="true" />
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            )}
                            {trending.length > 0 && (
                                <div className={history.length > 0 ? "mt-1 border-t border-[var(--border)] pt-1" : ""}>
                                    <div className="flex items-center gap-1.5 px-4 py-2 text-xs text-[var(--text-muted)]">
                                        <TrendingUp className="h-3.5 w-3.5" aria-hidden="true" /> {tr("الأكثر بحثاً")}
                                    </div>
                                    {trending.map((trd) => (
                                        <button type="button" key={trd.query} data-testid={`search-trending-${trd.query.replace(/\s/g, '_')}`} onClick={() => submitSearch(trd.query)} className="flex min-h-[48px] w-full items-center justify-between px-4 py-2 text-start text-sm text-[var(--text)] hover:bg-[var(--primary-tint-bg)]">
                                            <span className="truncate">{trd.query}</span>
                                            <span className="ms-2 flex shrink-0 items-center gap-0.5 text-xs text-[var(--text-muted)]"><Flame className="h-3 w-3" aria-hidden="true" /> {trd.count}</span>
                                        </button>
                                    ))}
                                </div>
                            )}
                            {history.length === 0 && trending.length === 0 && autoSugg.length === 0 && (
                                <div className="px-4 py-6 text-center text-sm text-[var(--text-muted)]">
                                    {tr("ابدأ بالبحث لتظهر اقتراحات هنا")}
                                </div>
                            )}
                        </div>
                    )}
                </div>)}

                {/* Desktop derivation: primary destinations in the top
                    header (the floating bottom bar is mobile-only). */}
                <nav className="ms-auto hidden items-center gap-1 lg:flex" aria-label={tr("الرئيسية")}>
                    <Link to="/reels" data-testid="top-nav-reels" className="flex min-h-[48px] items-center rounded-full px-3 font-arabic text-sm font-bold text-[var(--text)] hover:bg-[var(--primary-tint-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">{tr("قصص")}</Link>
                    <Link to="/chat" data-testid="top-nav-messages" className="flex min-h-[48px] items-center rounded-full px-3 font-arabic text-sm font-bold text-[var(--text)] hover:bg-[var(--primary-tint-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">{tr("رسائلي")}</Link>
                    <Link to="/profile" data-testid="top-nav-profile" className="flex min-h-[48px] items-center rounded-full px-3 font-arabic text-sm font-bold text-[var(--text)] hover:bg-[var(--primary-tint-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">{tr("حسابي")}</Link>
                    <Link to="/post" ref={postBtnRef} onPointerMove={onPostPointerMove} onPointerLeave={onPostPointerLeave} data-testid="top-nav-post" className="ms-1 flex min-h-[48px] items-center gap-1 rounded-full px-4 font-arabic text-sm font-bold transition-transform [transition-duration:160ms] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]" style={{ backgroundColor: "var(--lime)", color: "var(--on-lime)" }}>
                        <Plus className="h-4 w-4" strokeWidth={3} aria-hidden="true" /> {tr("أضف إعلان")}
                    </Link>
                </nav>

                {/* Notifications bell (signed-in only; lazy chunk) */}
                {signedIn && (
                    <span className="ms-auto lg:ms-0">
                        <Suspense fallback={<span aria-hidden="true" className="block h-12 w-12 shrink-0" />}>
                            <NotificationBell />
                        </Suspense>
                    </span>
                )}

                {!signedIn && (
                    <Link to={loginUrlFor(`${location.pathname || "/"}${location.search || ""}`)} data-testid="login-cta" className="ms-auto inline-flex min-h-[48px] shrink-0 items-center whitespace-nowrap rounded-full bg-[var(--primary)] px-4 py-1.5 font-arabic text-sm font-bold text-[var(--on-primary)] transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] lg:ms-0">
                        {safeText(t("login"), 60) || tr("دخول")}
                    </Link>
                )}
            </div>
        </header>
    );
}
