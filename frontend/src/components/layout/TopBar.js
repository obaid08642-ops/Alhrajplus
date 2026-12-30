import { Link, useNavigate, useLocation } from "react-router-dom";
import { Search, Globe, Moon, Sun, Mic, Camera, Clock, TrendingUp, X, Loader2, Flame, Monitor } from "lucide-react";
import { useTheme } from "@/contexts/ThemeContext";
import { useAuth } from "@/contexts/AuthContext";
import { loginUrlFor } from "@/lib/guestGate";
import { formatAuthError } from "@/lib/authErrors";
import { useI18n, tr } from "@/contexts/I18nContext";
import { useState, useRef, useEffect, lazy, Suspense } from "react";
import api from "@/lib/api";
import HighlightedText from "@/lib/highlight";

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
const KNOWN_LANGS = ["auto", "ar", "en", "ur", "hi", "bn", "fr"];
function normLangs(available) {
    const seen = new Set(); const out = [];
    for (const l of Array.isArray(available) ? available : []) {
        if (typeof l !== "string" || !KNOWN_LANGS.includes(l) || seen.has(l)) continue;
        seen.add(l); out.push(l);
    }
    return out;
}
const errText = (e, fallback) => formatAuthError(e, tr, fallback);
const validImageFile = (file) => isRecord(file)
    && typeof file.type === "string" && file.type.startsWith("image/")
    && file.type !== "image/svg+xml"
    && typeof file.size === "number" && Number.isFinite(file.size)
    && file.size > 0 && file.size <= 8 * 1024 * 1024;

export default function TopBar() {
    const { isDark, themeMode, setThemeMode } = useTheme();
    const { user } = useAuth();
    const { t, lang, setLang, available, isRTL } = useI18n();
    const nav = useNavigate();
    const location = useLocation();
    const [openMenu, setOpenMenu] = useState(null);
    const [showSugg, setShowSugg] = useState(false);
    const [searchVal, setSearchVal] = useState("");
    const [trending, setTrending] = useState([]);
    const [history, setHistory] = useState([]);
    const [autoSugg, setAutoSugg] = useState([]);
    const [voiceStatus, setVoiceStatus] = useState("");
    const [voicePhase, setVoicePhase] = useState("idle");
    const [imageStatus, setImageStatus] = useState("");
    const [imagePhase, setImagePhase] = useState("idle");
    const [imagePreview, setImagePreview] = useState("");
    const ref = useRef();
    const searchRef = useRef();
    const inputRef = useRef();
    const suggDebounce = useRef(null);
    const suggSeq = useRef(0);
    const loadSeq = useRef(0);
    const submitRef = useRef(false);
    const voiceRef = useRef(false);
    const imageSeq = useRef(0);
    const historyBusyRef = useRef(new Set());
    const clearBusyRef = useRef(false);
    const langs = normLangs(available);
    const rtl = isRTL === true;
    const dark = isDark === true;
    const signedIn = isRecord(user);
    const userKey = signedIn ? safeText(user.id, 128) : "";

    // Live autocomplete (debounced) — calls /api/search/suggest
    useEffect(() => {
        if (suggDebounce.current) clearTimeout(suggDebounce.current);
        const q = normQuery(searchVal);
        const seq = ++suggSeq.current;
        if (q.length < 2) { setAutoSugg([]); return; }
        suggDebounce.current = setTimeout(async () => {
            try {
                const r = await api.get("/search/suggest", { params: { q, limit: 8 } });
                if (seq === suggSeq.current) setAutoSugg(normAutoSugg(r.data));
            } catch (e) { if (seq === suggSeq.current) setAutoSugg([]); }
        }, 180);
        return () => { if (suggDebounce.current) clearTimeout(suggDebounce.current); };
    }, [searchVal]);

    useEffect(() => {
        const close = (e) => {
            if (!ref.current?.contains(e.target)) setOpenMenu(null);
            if (!searchRef.current?.contains(e.target)) setShowSugg(false);
        };
        document.addEventListener("mousedown", close);
        return () => document.removeEventListener("mousedown", close);
    }, []);

    // A different (or signed-out) user must never see the prior history.
    useEffect(() => { loadSeq.current++; setHistory([]); }, [userKey]);

    // Load trending + history when search opens
    const loadSuggestions = async () => {
        const seq = ++loadSeq.current;
        try {
            const [t1, h1] = await Promise.all([
                api.get("/search/trending", { params: { limit: 8 } }),
                signedIn ? api.get("/search/history", { params: { limit: 8 } }) : Promise.resolve({ data: [] }),
            ]);
            if (seq !== loadSeq.current) return;
            setTrending(normTrending(t1.data));
            setHistory(normHistory(h1.data));
        } catch (e) { /* silent */ }
    };

    const submitSearch = async (q) => {
        const query = normQuery(q);
        if (!query || submitRef.current) return;
        submitRef.current = true;
        setTimeout(() => { submitRef.current = false; }, 800);
        try { await api.post("/search/log", { query }); } catch (e) { /* silent */ }
        setShowSugg(false);
        nav(`/search?q=${encodeURIComponent(query)}`);
    };

    const handleSearchKey = (e) => {
        if (e?.key === "Escape") { setShowSugg(false); setOpenMenu(null); return; }
        if (e?.key === "Enter") submitSearch(searchVal || e.target?.value);
    };

    const onSearchFocus = () => {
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
            setHistory((h) => h.filter((x) => x.id !== hid));
        } catch (err) { /* silent */ } finally { historyBusyRef.current.delete(hid); }
    };

    const clearAllHistory = async () => {
        if (clearBusyRef.current) return;
        clearBusyRef.current = true;
        try {
            await api.delete("/search/history", { data: { all: true } });
            setHistory([]);
        } catch (err) { /* silent */ } finally { clearBusyRef.current = false; }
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
            setSearchVal(text);
            if (!finalSeen && results[results.length - 1]?.isFinal === true) {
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

    const startImageSearch = async (file) => {
        if (!file) return;
        if (!isRecord(file) || typeof file.type !== "string"
            || !file.type.startsWith("image/") || file.type === "image/svg+xml") {
            setImagePhase("error"); setImageStatus(tr("اختر ملف صورة صالحًا")); return;
        }
        if (!validImageFile(file)) { setImagePhase("error"); setImageStatus(tr("حجم الصورة كبير جدًا؛ الحد الأقصى 8MB")); return; }
        const seq = ++imageSeq.current;
        const readError = tr("تعذر قراءة الصورة");
        setImagePhase("selected");
        setImagePreview((prev) => {
            if (prev) { try { URL.revokeObjectURL(prev); } catch (_) { /* noop */ } }
            return URL.createObjectURL(file);
        });
        setImagePhase("processing");
        setImageStatus(tr("جارٍ رفع الصورة وتحليلها..."));
        const reader = new FileReader();
        reader.onerror = () => { if (seq === imageSeq.current) { setImagePhase("error"); setImageStatus(readError); } };
        reader.onload = async () => {
            if (seq !== imageSeq.current) return;
            try {
                if (typeof reader.result !== "string" || !reader.result) {
                    setImagePhase("error"); setImageStatus(readError); return;
                }
                const data = await api.post("/ai/image-search", { image_base64: reader.result });
                if (seq !== imageSeq.current) return;
                const q = normQuery(data.data?.query);
                if (!q) { setImagePhase("error"); setImageStatus(tr("لم نتمكن من فهم الصورة؛ جرّب صورة أوضح")); return; }
                setSearchVal(q);
                setImagePhase("success");
                setImageStatus(tr("تمت مطابقة الصورة؛ جاري فتح النتائج"));
                setTimeout(() => { setImageStatus(""); nav(`/search?q=${encodeURIComponent(q)}&from=image`); }, 250);
            } catch (e) {
                if (seq !== imageSeq.current) return;
                setImagePhase("error");
                setImageStatus(errText(e, tr("تعذر تحليل الصورة؛ حاول مرة أخرى")));
            }
        };
        reader.readAsDataURL(file);
    };

    return (
        <header className="sticky top-0 z-40 backdrop-blur-xl bg-[var(--primary)] dark:bg-[var(--primary)] border-b border-[var(--primary-hover)]/45 dark:border-white/10 shadow-md">
            <div className="max-w-7xl mx-auto px-2 sm:px-6 py-2 flex flex-nowrap items-center gap-1.5 sm:gap-2" ref={ref} dir={rtl ? "rtl" : "ltr"}>
                <Link to="/" className="flex items-center justify-center gap-1 select-none shrink-0 min-w-[48px] min-h-[48px]" data-testid="logo-link">
                    <img src="/logo-haraj-72.png" alt={tr("شاري")} width={36} height={36} decoding="async" className="w-8 h-8 sm:w-9 sm:h-9 object-contain drop-shadow-md" />
                </Link>

                {/* Search with suggestions */}
                <div className="relative flex-1 min-w-0 max-w-[620px]" ref={searchRef}>
                    <div className={`flex items-center bg-white/95 dark:bg-[var(--surface)]/90 rounded-full px-2 sm:px-2.5 py-1.5 min-h-[48px] border border-white/30 dark:border-white/10 shadow-sm hover:shadow-md focus-within:shadow-md focus-within:border-white transition-all`}>
                        <Search className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                        <input
                            ref={inputRef}
                            data-testid="search-input"
                            value={searchVal}
                            onChange={(e) => setSearchVal(String(e.target.value || "").slice(0, 200))} maxLength={200}
                            onFocus={onSearchFocus}
                            placeholder={safeText(t("search_placeholder"), 120)} aria-label={tr("بحث")}
                            onKeyDown={handleSearchKey}
                            className="bg-transparent flex-1 mx-2 outline-none text-xs sm:text-sm placeholder:text-[var(--text-muted)] text-[var(--text)] font-arabic-body min-w-0"
                        />
                        <button type="button" data-testid="voice-search-btn" onClick={startVoice} title={tr("بحث صوتي")} aria-label={tr("بحث صوتي")} className="p-2 -my-1 min-w-[48px] min-h-[48px] items-center justify-center text-[var(--text-muted)] hover:text-[var(--primary)] transition-colors shrink-0 hidden min-[400px]:flex">
                            <Mic className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                        </button>
                        <label data-testid="image-search-btn" title={tr("بحث بالصورة")} aria-label={tr("بحث بالصورة")} className="p-2 -my-1 text-[var(--text-muted)] hover:text-[var(--primary)] transition-colors shrink-0 cursor-pointer hidden min-[400px]:block">
                            <Camera className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                            <input type="file" accept="image/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; startImageSearch(f); }} />
                        </label>
                        {(voiceStatus || imageStatus) && <div className="absolute top-full mt-1 start-0 end-0 z-50 rounded-xl bg-black/85 text-white text-xs px-3 py-2 shadow-lg flex items-center gap-2" role="status" aria-live="polite">{(voicePhase === "listening" || voicePhase === "transcribing" || imagePhase === "processing") && <Loader2 className="inline-block w-3.5 h-3.5 animate-spin shrink-0" />}{imagePreview && imagePhase !== "idle" && <img src={imagePreview} alt="" width={32} height={32} decoding="async" className="w-8 h-8 rounded-md object-cover shrink-0" />}{voiceStatus || imageStatus}</div>}
                    </div>

                    {/* Suggestions dropdown */}
                    {showSugg && (
                        <div data-testid="search-suggestions" className="absolute top-12 inset-x-0 bg-[var(--surface)] rounded-2xl shadow-2xl border border-[var(--border)] py-2 z-50 max-h-[70vh] overflow-y-auto font-arabic-body">
                            {/* Live autocomplete (typo-tolerant suggestions from active listings) */}
                            {autoSugg.length > 0 && (
                                <div>
                                    <div className="px-4 py-2 text-xs text-[var(--text-muted)] flex items-center gap-1.5">
                                        <Search className="w-3.5 h-3.5" /> {tr("اقتراحات")}
                                    </div>
                                    {autoSugg.map((s, idx) => (
                                        <button type="button"
                                            key={`as-${idx}`}
                                            data-testid={`search-autosuggest-${idx}`}
                                            onClick={() => submitSearch(s)}
                                            className="w-full flex items-center gap-2 px-4 py-2 min-h-[48px] text-start text-sm hover:bg-[var(--primary)]/10 text-[var(--text)] truncate"
                                        >
                                            <Search className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                                            <HighlightedText text={s} query={searchVal} className="truncate" />
                                        </button>
                                    ))}
                                </div>
                            )}
                            {history.length > 0 && (
                                <div className={autoSugg.length > 0 ? "border-t border-[var(--border)] mt-1 pt-1" : ""}>
                                    <div className="flex items-center justify-between px-4 py-2 text-xs text-[var(--text-muted)]">
                                        <span className="flex items-center gap-1.5"><Clock className="w-3.5 h-3.5" /> {tr("آخر بحوثاتك")}</span>
                                        <button type="button" data-testid="search-history-clear-all" onClick={clearAllHistory} className="text-red-500 hover:underline min-h-[48px] px-2">{tr("مسح الكل")}</button>
                                    </div>
                                    {history.map((h) => (
                                        <div key={h.id} data-testid={`search-history-${h.id}`} className="flex items-center group hover:bg-[var(--primary)]/10 px-4 py-2 cursor-pointer">
                                            <button type="button" onClick={() => submitSearch(h.query)} className="flex-1 text-start text-sm text-[var(--text)] truncate min-h-[48px]">{h.query}</button>
                                            <button type="button" data-testid={`search-history-del-${h.id}`} onClick={(e) => removeHistoryItem(h.id, e)} aria-label={tr("حذف")} className="p-1.5 min-w-[48px] min-h-[48px] flex items-center justify-center text-[var(--text-muted)] hover:text-red-500 opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 transition">
                                                <X className="w-3.5 h-3.5" />
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            )}
                            {trending.length > 0 && (
                                <div className={history.length > 0 ? "border-t border-[var(--border)] mt-1 pt-1" : ""}>
                                    <div className="px-4 py-2 text-xs text-[var(--text-muted)] flex items-center gap-1.5">
                                        <TrendingUp className="w-3.5 h-3.5" /> {tr("الأكثر بحثاً")}
                                    </div>
                                    {trending.map((trd) => (
                                        <button type="button" key={trd.query} data-testid={`search-trending-${trd.query.replace(/\s/g, '_')}`} onClick={() => submitSearch(trd.query)} className="w-full flex items-center justify-between px-4 py-2 min-h-[48px] text-start text-sm hover:bg-[var(--primary)]/10 text-[var(--text)]">
                                            <span className="truncate">{trd.query}</span>
                                            <span className="text-xs text-[var(--text-muted)] shrink-0 ms-2 flex items-center gap-0.5"><Flame className="w-3 h-3" /> {trd.count}</span>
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
                </div>

                {/* Country switcher lives on the Profile page only (per UX spec). */}

                {/* Notifications bell (signed-in only; lazy chunk) */}
                {signedIn && (
                    <Suspense fallback={<span aria-hidden="true" className="w-12 h-12 shrink-0" />}>
                        <NotificationBell />
                    </Suspense>
                )}

                {/* Language */}
                <div className="relative">
                    <button type="button" data-testid="lang-btn" aria-label={tr("اللغة")} aria-haspopup="menu" aria-expanded={openMenu === "lang"} onClick={() => setOpenMenu(openMenu === "lang" ? null : "lang")} className="w-12 h-12 shrink-0 rounded-full bg-white/15 hover:bg-white/30 dark:bg-white/10 dark:hover:bg-white/20 flex items-center justify-center border border-white/25 dark:border-white/15 transition-all backdrop-blur">
                        <Globe className="w-4 h-4 text-white" />
                    </button>
                    {openMenu === "lang" && (
                        <div className="absolute top-12 end-0 bg-[var(--surface)] rounded-2xl shadow-2xl border border-[var(--border)] py-2 min-w-[150px] z-50">
                            {langs.map((l) => (
                                <button type="button" key={l} onClick={() => { if (typeof setLang === "function") setLang(l); setOpenMenu(null); }} data-testid={`lang-opt-${l}`}
                                    className={`w-full px-4 py-2 min-h-[48px] text-sm text-start hover:bg-[var(--primary)]/10 ${l === "auto" ? "text-[var(--text)]" : (lang === l ? "text-[var(--primary)] font-bold" : "text-[var(--text)]")}`}>
                                    {l === "auto" && <span className="flex items-center gap-1.5"><Monitor className="w-4 h-4" /> {tr("تلقائي (لغة الجهاز)")}</span>}
                                    {l === "ar" && "🇸🇦 العربية"}
                                    {l === "en" && "🇬🇧 English"}
                                    {l === "ur" && "🇵🇰 اردو"}
                                    {l === "hi" && "🇮🇳 हिन्दी"}
                                    {l === "bn" && "🇧🇩 বাংলা"}
                                    {l === "fr" && "🇫🇷 Français"}
                                </button>
                            ))}
                        </div>
                    )}
                </div>

                <div className="relative hidden min-[400px]:block">
                    <button type="button" data-testid="theme-toggle-btn" onClick={() => setOpenMenu(openMenu === "theme" ? null : "theme")} aria-label={dark ? tr("فاتح") : tr("داكن")} aria-haspopup="menu" aria-expanded={openMenu === "theme"} className="w-12 h-12 shrink-0 rounded-full bg-white/15 hover:bg-white/30 dark:bg-white/10 dark:hover:bg-white/20 flex items-center justify-center border border-white/25 dark:border-white/15 transition-all backdrop-blur">
                        {dark ? <Sun className="w-4 h-4 text-[var(--accent)]" /> : <Moon className="w-4 h-4 text-white" />}
                    </button>
                    {openMenu === "theme" && (
                        <div className="absolute top-12 end-0 bg-[var(--surface)] rounded-2xl shadow-2xl border border-[var(--border)] py-2 min-w-[150px] z-50">
                            {[["light", tr("فاتح")], ["dark", tr("داكن")]].map(([mode, label]) => (
                                <button type="button" key={mode} onClick={() => { if (typeof setThemeMode === "function") setThemeMode(mode); setOpenMenu(null); }} className={`w-full px-4 py-2 min-h-[48px] text-sm text-start hover:bg-[var(--primary)]/10 ${(themeMode === mode || (themeMode === "system" && (dark ? mode === "dark" : mode === "light"))) ? "text-[var(--primary)] font-bold" : "text-[var(--text)]"}`}>{label}</button>
                            ))}
                        </div>
                    )}
                </div>

                {/* Profile access is intentionally kept in BottomNav → More */}
                {!signedIn && (
                    <Link to={loginUrlFor(`${location.pathname || "/"}${location.search || ""}`)} data-testid="login-cta" className="bg-[var(--secondary)] dark:bg-[var(--accent)] text-white dark:text-[var(--brand-navy)] px-2.5 sm:px-4 py-1.5 min-h-[48px] inline-flex items-center rounded-full font-bold text-xs hover:scale-105 hover:shadow-lg transition-all font-arabic shrink-0 border border-white/15 whitespace-nowrap">
                        <span className="sm:hidden">{tr("دخول")}</span>
                        <span className="hidden sm:inline">{safeText(t("login"), 60)}</span>
                    </Link>
                )}
            </div>
        </header>
    );
}
