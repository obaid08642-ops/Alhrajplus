import { Link, useNavigate } from "react-router-dom";
import { Search, Globe, Moon, Sun, Mic, Camera, Clock, TrendingUp, X, Loader2, Flame, Monitor } from "lucide-react";
import { useTheme } from "@/contexts/ThemeContext";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n, tr } from "@/contexts/I18nContext";
import { useState, useRef, useEffect, lazy, Suspense } from "react";
import api from "@/lib/api";
import HighlightedText from "@/lib/highlight";

// NotificationBell renders null for guests, so keep its chunk (and its
// socket/sound/link deps) out of the guest first-paint bundle: load it
// only once a user is signed in.
const NotificationBell = lazy(() => import("@/components/NotificationBell"));

export default function TopBar() {
    const { isDark, themeMode, setThemeMode } = useTheme();
    const { user } = useAuth();
    const { t, lang, setLang, available, isRTL } = useI18n();
    const nav = useNavigate();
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

    // Live autocomplete (debounced) — calls /api/search/suggest
    useEffect(() => {
        if (suggDebounce.current) clearTimeout(suggDebounce.current);
        const q = (searchVal || "").trim();
        const seq = ++suggSeq.current;
        if (q.length < 2) { setAutoSugg([]); return; }
        suggDebounce.current = setTimeout(async () => {
            try {
                const r = await api.get("/search/suggest", { params: { q, limit: 8 } });
                if (seq === suggSeq.current) setAutoSugg(r.data?.items || []);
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

    // Load trending + history when search opens
    const loadSuggestions = async () => {
        try {
            const [t1, h1] = await Promise.all([
                api.get("/search/trending", { params: { limit: 8 } }),
                user ? api.get("/search/history", { params: { limit: 8 } }) : Promise.resolve({ data: [] }),
            ]);
            setTrending(t1.data || []);
            setHistory(h1.data || []);
        } catch (e) { /* silent */ }
    };

    const submitSearch = async (q) => {
        const query = (q || "").trim();
        if (!query) return;
        try { await api.post("/search/log", { query }); } catch (e) { /* silent */ }
        setShowSugg(false);
        nav(`/search?q=${encodeURIComponent(query)}`);
    };

    const handleSearchKey = (e) => {
        if (e.key === "Escape") { setShowSugg(false); setOpenMenu(null); return; }
        if (e.key === "Enter") submitSearch(searchVal || e.target.value);
    };

    const onSearchFocus = () => {
        setShowSugg(true);
        loadSuggestions();
    };

    const removeHistoryItem = async (id, e) => {
        e.stopPropagation();
        try {
            await api.delete("/search/history", { data: { query: id } });
            setHistory((h) => h.filter((x) => x.id !== id));
        } catch (err) { /* silent */ }
    };

    const clearAllHistory = async () => {
        try {
            await api.delete("/search/history", { data: { all: true } });
            setHistory([]);
        } catch (err) { /* silent */ }
    };

    const startVoice = () => {
        const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SR) { setVoicePhase("error"); setVoiceStatus(tr("المتصفح لا يدعم البحث الصوتي؛ جرّب Chrome أو Safari الحديث")); return; }
        const r = new SR();
        r.lang = lang === "en" ? "en-US" : "ar-SA";
        r.continuous = false;
        r.interimResults = true;
        setVoicePhase("requesting");
        setVoiceStatus(tr("جارٍ طلب إذن الميكروفون..."));
        r.onstart = () => { setVoicePhase("listening"); setVoiceStatus(tr("جارٍ الاستماع...")); };
        r.onresult = (e) => {
            const text = Array.from(e.results || []).map((x) => x[0]?.transcript || "").join(" ").trim();
            setSearchVal(text);
            if (e.results[e.results.length - 1]?.isFinal) {
                setVoicePhase("transcribing");
                setVoiceStatus(tr("جارٍ تحويل الصوت إلى نص..."));
                setTimeout(() => { setVoicePhase("success"); setVoiceStatus(tr("تم تحويل الصوت إلى نص")); submitSearch(text); setTimeout(() => { setVoicePhase("idle"); setVoiceStatus(""); }, 900); }, 250);
            }
        };
        r.onerror = (e) => { setVoicePhase("error"); setVoiceStatus(e?.error === "not-allowed" ? tr("تم رفض إذن الميكروفون؛ اسمح به من إعدادات المتصفح") : tr("تعذر تشغيل الميكروفون")); };
        r.onend = () => setVoicePhase((p) => p === "listening" ? "success" : p);
        try { r.start(); } catch (_) { setVoicePhase("error"); setVoiceStatus(tr("تعذر بدء التسجيل")); }
    };

    const startImageSearch = async (file) => {
        if (!file) return;
        if (!file.type?.startsWith("image/")) { setImagePhase("error"); setImageStatus(tr("اختر ملف صورة صالحًا")); return; }
        if (file.size > 8 * 1024 * 1024) { setImagePhase("error"); setImageStatus(tr("حجم الصورة كبير جدًا؛ الحد الأقصى 8MB")); return; }
        setImagePhase("selected");
        setImagePreview(URL.createObjectURL(file));
        setImagePhase("processing");
        setImageStatus(tr("جارٍ رفع الصورة وتحليلها..."));
        const reader = new FileReader();
        reader.onerror = () => { setImagePhase("error"); setImageStatus(tr("تعذر قراءة الصورة")); };
        reader.onload = async () => {
            try {
                const data = await api.post("/ai/image-search", { image_base64: reader.result });
                const q = (data.data?.query || "").trim();
                if (!q) { setImagePhase("error"); setImageStatus(tr("لم نتمكن من فهم الصورة؛ جرّب صورة أوضح")); return; }
                setSearchVal(q);
                setImagePhase("success");
                setImageStatus(tr("تمت مطابقة الصورة؛ جاري فتح النتائج"));
                setTimeout(() => { setImageStatus(""); nav(`/search?q=${encodeURIComponent(q)}&from=image`); }, 250);
            } catch (e) {
                setImagePhase("error");
                setImageStatus(e?.response?.data?.detail || tr("تعذر تحليل الصورة؛ حاول مرة أخرى"));
            }
        };
        reader.readAsDataURL(file);
    };

    return (
        <header className="sticky top-0 z-40 backdrop-blur-xl bg-[var(--primary)] dark:bg-[var(--primary)] border-b border-[var(--primary-hover)]/45 dark:border-white/10 shadow-md">
            <div className="max-w-7xl mx-auto px-2 sm:px-6 py-2 flex flex-nowrap items-center gap-1.5 sm:gap-2" ref={ref} dir={isRTL ? "rtl" : "ltr"}>
                <Link to="/" className="flex items-baseline gap-1 select-none shrink-0" data-testid="logo-link">
                    <img src="/logo-haraj-72.png" alt={tr("الحراج بلس")} width={36} height={36} decoding="async" className="w-8 h-8 sm:w-9 sm:h-9 object-contain drop-shadow-md" />
                </Link>

                {/* Search with suggestions */}
                <div className="relative flex-1 min-w-0 max-w-[620px]" ref={searchRef}>
                    <div className={`flex items-center bg-white/95 dark:bg-[var(--surface)]/90 rounded-full px-2 sm:px-2.5 py-1.5 border border-white/30 dark:border-white/10 shadow-sm hover:shadow-md focus-within:shadow-md focus-within:border-white transition-all`}>
                        <Search className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                        <input
                            ref={inputRef}
                            data-testid="search-input"
                            value={searchVal}
                            onChange={(e) => setSearchVal(e.target.value)}
                            onFocus={onSearchFocus}
                            placeholder={t("search_placeholder")} aria-label={tr("بحث")}
                            onKeyDown={handleSearchKey}
                            className="bg-transparent flex-1 mx-2 outline-none text-xs sm:text-sm placeholder:text-[var(--text-muted)] text-[var(--text)] font-arabic-body min-w-0"
                        />
                        <button type="button" data-testid="voice-search-btn" onClick={startVoice} title={tr("بحث صوتي")} aria-label={tr("بحث صوتي")} className="p-2 -my-1 text-[var(--text-muted)] hover:text-[var(--primary)] transition-colors shrink-0 hidden min-[400px]:block">
                            <Mic className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                        </button>
                        <label data-testid="image-search-btn" title={tr("بحث بالصورة")} aria-label={tr("بحث بالصورة")} className="p-2 -my-1 text-[var(--text-muted)] hover:text-[var(--primary)] transition-colors shrink-0 cursor-pointer hidden min-[400px]:block">
                            <Camera className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                            <input type="file" accept="image/*" className="hidden" onChange={(e) => startImageSearch(e.target.files[0])} />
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
                                        <button
                                            key={`as-${idx}`}
                                            data-testid={`search-autosuggest-${idx}`}
                                            onClick={() => submitSearch(s)}
                                            className="w-full flex items-center gap-2 px-4 py-2 text-start text-sm hover:bg-[var(--primary)]/10 text-[var(--text)] truncate"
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
                                        <button data-testid="search-history-clear-all" onClick={clearAllHistory} className="text-red-500 hover:underline">{tr("مسح الكل")}</button>
                                    </div>
                                    {history.map((h) => (
                                        <div key={h.id} data-testid={`search-history-${h.id}`} className="flex items-center group hover:bg-[var(--primary)]/10 px-4 py-2 cursor-pointer">
                                            <button onClick={() => submitSearch(h.query)} className="flex-1 text-start text-sm text-[var(--text)] truncate">{h.query}</button>
                                            <button data-testid={`search-history-del-${h.id}`} onClick={(e) => removeHistoryItem(h.id, e)} aria-label={tr("حذف")} className="p-1.5 text-[var(--text-muted)] hover:text-red-500 opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 transition">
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
                                        <button key={trd.query} data-testid={`search-trending-${trd.query.replace(/\s/g, '_')}`} onClick={() => submitSearch(trd.query)} className="w-full flex items-center justify-between px-4 py-2 text-start text-sm hover:bg-[var(--primary)]/10 text-[var(--text)]">
                                            <span className="truncate">{trd.query}</span>
                                            <span className="text-[10px] text-[var(--text-muted)] shrink-0 ms-2 flex items-center gap-0.5"><Flame className="w-3 h-3" /> {trd.count}</span>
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
                {user && (
                    <Suspense fallback={<span aria-hidden="true" className="w-9 h-9 sm:w-10 sm:h-10 shrink-0" />}>
                        <NotificationBell />
                    </Suspense>
                )}

                {/* Language */}
                <div className="relative">
                    <button type="button" data-testid="lang-btn" aria-label={tr("اللغة")} aria-haspopup="menu" aria-expanded={openMenu === "lang"} onClick={() => setOpenMenu(openMenu === "lang" ? null : "lang")} className="w-9 h-9 sm:w-10 sm:h-10 shrink-0 rounded-full bg-white/15 hover:bg-white/30 dark:bg-white/10 dark:hover:bg-white/20 flex items-center justify-center border border-white/25 dark:border-white/15 transition-all backdrop-blur">
                        <Globe className="w-4 h-4 text-white" />
                    </button>
                    {openMenu === "lang" && (
                        <div className="absolute top-12 end-0 bg-[var(--surface)] rounded-2xl shadow-2xl border border-[var(--border)] py-2 min-w-[150px] z-50">
                            {available.map((l) => (
                                <button key={l} onClick={() => { setLang(l); setOpenMenu(null); }} data-testid={`lang-opt-${l}`}
                                    className={`w-full px-4 py-2 text-sm text-start hover:bg-[var(--primary)]/10 ${l === "auto" ? "text-[var(--text)]" : (lang === l ? "text-[var(--primary)] font-bold" : "text-[var(--text)]")}`}>
                                    {l === "auto" && <span className="flex items-center gap-1.5"><Monitor className="w-4 h-4" /> تلقائي (لغة الجهاز)</span> /* i18n-data: language-menu label */}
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
                    <button type="button" data-testid="theme-toggle-btn" onClick={() => setOpenMenu(openMenu === "theme" ? null : "theme")} aria-label={isDark ? tr("فاتح") : tr("داكن")} aria-haspopup="menu" aria-expanded={openMenu === "theme"} className="w-9 h-9 sm:w-10 sm:h-10 shrink-0 rounded-full bg-white/15 hover:bg-white/30 dark:bg-white/10 dark:hover:bg-white/20 flex items-center justify-center border border-white/25 dark:border-white/15 transition-all backdrop-blur">
                        {isDark ? <Sun className="w-4 h-4 text-[var(--accent)]" /> : <Moon className="w-4 h-4 text-white" />}
                    </button>
                    {openMenu === "theme" && (
                        <div className="absolute top-12 end-0 bg-[var(--surface)] rounded-2xl shadow-2xl border border-[var(--border)] py-2 min-w-[150px] z-50">
                            {[["light", tr("فاتح")], ["dark", tr("داكن")]].map(([mode, label]) => (
                                <button key={mode} onClick={() => { setThemeMode(mode); setOpenMenu(null); }} className={`w-full px-4 py-2 text-sm text-start hover:bg-[var(--primary)]/10 ${(themeMode === mode || (themeMode === "system" && (isDark ? mode === "dark" : mode === "light"))) ? "text-[var(--primary)] font-bold" : "text-[var(--text)]"}`}>{label}</button>
                            ))}
                        </div>
                    )}
                </div>

                {/* Profile access is intentionally kept in BottomNav → More */}
                {!user && (
                    <Link to="/login" data-testid="login-cta" className="bg-[var(--secondary)] dark:bg-[var(--accent)] text-white dark:text-[var(--brand-navy)] px-2.5 sm:px-4 py-1.5 rounded-full font-bold text-[11px] sm:text-xs hover:scale-105 hover:shadow-lg transition-all font-arabic shrink-0 border border-white/15 whitespace-nowrap">
                        <span className="sm:hidden">{tr("دخول")}</span>
                        <span className="hidden sm:inline">{t("login")}</span>
                    </Link>
                )}
            </div>
        </header>
    );
}
