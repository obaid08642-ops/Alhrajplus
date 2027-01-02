import { useEffect, useRef, useState, useCallback } from "react";
import { Link, useLocation } from "react-router-dom";
import { Sparkles, Send, X, Loader2, Bot } from "lucide-react";
import api, { formatApiError } from "@/lib/api";
import { barePathOf } from "@/lib/barePath";
import { fabBottomReserveOf } from "@/lib/aiFab";
import { useI18n, tr } from "@/contexts/I18nContext";
import useFocusTrap from "@/hooks/useFocusTrap";

const SESSION_KEY = "hp_ai_session_id";
const HIST_KEY = "hp_ai_history";
const POS_KEY = "hp_ai_fab_pos";          // {x, y}
const HIDDEN_KEY = "hp_ai_fab_hidden";    // "1" => user dismissed FAB

const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const MAX_MESSAGE_CHARS = 4000;
const MAX_INPUT_CHARS = 2000;
const MAX_HISTORY = 30;
const clipText = (v, max) => (typeof v === "string" ? v.slice(0, max)
    : (typeof v === "number" && Number.isFinite(v) ? String(v).slice(0, max) : ""));
const safeText = (v) => clipText(v, MAX_MESSAGE_CHARS);
// Stored history may be corrupt/legacy/huge: keep only the last
// MAX_HISTORY well-formed rows with bounded text, or rendering a
// 100k-row / megabyte-text history freezes or crashes the panel.
function normMessages(parsed) {
    if (!Array.isArray(parsed)) return [];
    const out = [];
    for (const m of parsed.slice(-MAX_HISTORY * 4)) {
        if (!isRecord(m) || (m.role !== "user" && m.role !== "assistant")) continue;
        const text = clipText(m.text, MAX_MESSAGE_CHARS);
        if (typeof m.text !== "string" && typeof m.text !== "number") continue;
        out.push({ role: m.role, text });
    }
    return out.slice(-MAX_HISTORY);
}
// A stored lang value is sent verbatim; only a short language tag is sane.
const safeLang = (v) => (typeof v === "string"
    && /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(v) ? v : "ar");
const safeSessionId = (v) => {
    if (typeof v === "string" && v.trim() && v.length <= 128
        && !/[\s\u0000-\u001f\u007f]/.test(v)
        && v !== "[object Object]" && v !== "undefined" && v !== "null") return v;
    return (typeof v === "number" && Number.isFinite(v)) ? String(v) : null;
};
const safeCoord = (v, fallback) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

function getSessionId() {
    // Server-issued ids only (round 9): return the stored id or
    // null; the server issues one and send() persists it.
    try { return safeSessionId(localStorage.getItem(SESSION_KEY)); } catch { return null; }
}

function fabBottomReserve() {
    const w = typeof window !== "undefined" ? window.innerWidth : 360;
    const p = typeof window !== "undefined" ? window.location.pathname : "/";
    const base = fabBottomReserveOf(p, w);
    if (base !== 132) return base;
    // Glass-bar routes (<1024px): nav top edge is 108px + safe-area;
    // reserve must include the safe area or the FAB overlaps the bar
    // on notched phones (live-browser fix, kept with route reserve).
    let safe = 0;
    try {
        const v = getComputedStyle(document.documentElement)
            .getPropertyValue("--safe-bottom");
        safe = parseFloat(v) || 0;
    } catch { safe = 0; }
    return 132 + safe;
}
// The close button extends 20px past the FAB's start edge, so the
// FAB itself keeps a 20px side margin or the close target clips
// off-screen at the snapped edge. In landscape the notch/home
// indicator eat far more than 20px on one side: the margin grows
// by that side's safe-area inset or the close target sits under
// the notch (fixed elements ignore body's safe-area padding).
const FAB_SIDE_MARGIN = 20;
const FAB_SIZE = 56;
// Cached: clampPos runs per pointer-move during a drag and
// getComputedStyle can force a style recalc each call. Insets only
// change on rotation/resize, which invalidates the cache.
let insetCache = null;
function safeInsetOf(name) {
    if (!insetCache) {
        insetCache = {};
        try {
            window.addEventListener("resize",
                () => { insetCache = null; }, { once: true });
        } catch { /* noop */ }
    }
    if (!(name in insetCache)) {
        try {
            const v = getComputedStyle(document.documentElement)
                .getPropertyValue(name);
            const n = parseFloat(v);
            insetCache[name] = Number.isFinite(n) && n > 0
                ? Math.min(n, 200) : 0;
        } catch { insetCache[name] = 0; }
    }
    return insetCache[name];
}
function fabSideMargins() {
    return {
        left: FAB_SIDE_MARGIN + safeInsetOf("--safe-left"),
        right: FAB_SIDE_MARGIN + safeInsetOf("--safe-right"),
    };
}
// Clamp one axis inside [lo, hi]; on a viewport narrower than the
// FAB plus both margins hi < lo and max(lo, ...) used to pin the
// FAB partly off-screen — fall back to fully on-screen instead.
const clampAxis = (v, lo, hi, span) => (hi >= lo
    ? Math.max(lo, Math.min(v, hi))
    : Math.max(0, Math.min(v, Math.max(0, span - FAB_SIZE))));
// Read initial FAB position. Defaults to the bottom-END corner:
// end is left in RTL, right in LTR (the restore button already used
// end-4; the FAB used to default physical-right in both).
function loadInitialPos(isRTL) {
    const w = typeof window !== "undefined" ? window.innerWidth : 360;
    const h = typeof window !== "undefined" ? window.innerHeight : 640;
    const m = fabSideMargins();
    const top = Math.max(70, safeInsetOf("--safe-top") + FAB_SIDE_MARGIN);
    try {
        const saved = JSON.parse(localStorage.getItem(POS_KEY) || "null");
        if (isRecord(saved)
            && typeof saved.x === "number" && Number.isFinite(saved.x)
            && typeof saved.y === "number" && Number.isFinite(saved.y)) {
            return {
                x: clampAxis(saved.x, m.left, w - FAB_SIZE - m.right, w),
                y: clampAxis(saved.y, top, h - FAB_SIZE - fabBottomReserve(), h),
            };
        }
    } catch { /* noop */ }
    return {
        x: clampAxis(isRTL ? m.left : w - FAB_SIZE - m.right,
            m.left, w - FAB_SIZE - m.right, w),
        y: clampAxis(h - FAB_SIZE - fabBottomReserve(),
            top, h - FAB_SIZE - fabBottomReserve(), h),
    };
}

export default function AIAssistantWidget() {
    const { isRTL } = useI18n();
    const location = useLocation();
    const [open, setOpen] = useState(false);
    const trapRef = useFocusTrap(() => setOpen(false), open);
    const [messages, setMessages] = useState(() => {
        try {
            const parsed = JSON.parse(localStorage.getItem(HIST_KEY) || "[]");
            // Shape-check like the mobile screen: a corrupt/legacy stored
            // value that parses to a non-array (or bad rows) would crash
            // messages.slice/map on render.
            return normMessages(parsed);
        } catch { return []; }
    });
    const [input, setInput] = useState("");
    const [busy, setBusy] = useState(false);
    const listRef = useRef(null);
    const mountedRef = useRef(true);
    const sendGenRef = useRef(0);
    const busyRef = useRef(false);
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; sendGenRef.current += 1; };
    }, []);

    // Sync open state -> body class so global UI (BottomNav, floating "+") can
    // hide themselves while the AI panel is on top.
    useEffect(() => {
        if (typeof document === "undefined") return;
        if (!open) {
            document.body.classList.remove("ai-panel-open");
            return undefined;
        }
        document.body.classList.add("ai-panel-open");
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
        document.addEventListener("keydown", onKey);
        return () => {
            document.body.classList.remove("ai-panel-open");
            document.body.style.overflow = prevOverflow;
            document.removeEventListener("keydown", onKey);
        };
    }, [open]);

    // Hidden flag: user clicked ×. Restored on next visit unless they unhide it
    // from the profile page (only place the FAB can re-appear after dismiss).
    const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(HIDDEN_KEY) === "1"; } catch { return false; } });
    useEffect(() => {
        try { localStorage.setItem(HIDDEN_KEY, hidden ? "1" : "0"); } catch { /* noop */ }
    }, [hidden]);

    // First-visit bottom sheets (cookie consent, interests picker)
    // anchor at bottom:124px across the full width — exactly where
    // the FAB rests (132px reserve), so the FAB was half-covered
    // behind the sheet (z-50/80 over its z-40) and unreachable
    // until the sheet was answered. Yield the corner while either
    // sheet is mounted; they are one-time, the FAB returns after.
    const [bottomSheetOpen, setBottomSheetOpen] = useState(false);
    useEffect(() => {
        if (typeof document === "undefined") return undefined;
        const SEL = '[data-testid="analytics-consent-banner"],'
            + '[data-testid="interests-onboarding"]';
        const check = () => setBottomSheetOpen(
            !!document.querySelector(SEL));
        check();
        // Only re-check when a sheet node itself enters/leaves, not
        // on every DOM mutation in the app.
        const touchesSheet = (nodes) => [...nodes].some((n) => n
            && n.nodeType === 1
            && (n.matches?.(SEL) || n.querySelector?.(SEL)));
        const obs = new MutationObserver((muts) => {
            if (muts.some((mu) => touchesSheet(mu.addedNodes)
                || touchesSheet(mu.removedNodes))) check();
        });
        obs.observe(document.body, { childList: true, subtree: true });
        return () => obs.disconnect();
    }, []);

    // After dismiss, the FAB ONLY renders on profile/settings pages so the user
    // can bring it back. Listen to location changes (the AuthContext etc.).
    const onReels = (() => {
        const bare = barePathOf(typeof location?.pathname === "string" ? location.pathname : "");
        const p = bare;
        // Own-CTA surfaces: listing sticky bar, post wizard bar, map
        // controls, chat composer and reels — the FAB must not cover
        // their actions (union of live-browser + post-740 audits).
        return bare.startsWith("/reels") || bare.startsWith("/listing/")
            || p === "/post" || p === "/chat" || p === "/map"
            // Auth cards: the FAB covered social/register actions
            // at the card bottom on small screens.
            || ["/login", "/register", "/forgot-password",
                "/reset-password", "/verify-email"].includes(bare)
            || bare.startsWith("/auth/");
    })();
    const isProfilePage = (() => {
        const p = typeof location?.pathname === "string" ? location.pathname : "";
        const bare = barePathOf(p);
        return bare.startsWith("/profile") || bare.startsWith("/settings");
    })();

    // ----- Smooth dragging via refs + transform (no React state during drag) -----
    const wrapRef = useRef(null);
    // Lazy init: loadInitialPos reads storage + computed insets and
    // must not re-run on every render (e.g. each typed character).
    const posRef = useRef(null);
    if (posRef.current === null) posRef.current = loadInitialPos(isRTL);
    const dragRef = useRef({ active: false, pointerId: null, startX: 0, startY: 0, originX: 0, originY: 0, moved: false });

    const clampPos = (x, y) => {
        const w = window.innerWidth, h = window.innerHeight;
        const m = fabSideMargins();
        const top = Math.max(70, safeInsetOf("--safe-top") + FAB_SIDE_MARGIN);
        return {
            x: clampAxis(safeCoord(x, m.left), m.left, w - FAB_SIZE - m.right, w),
            y: clampAxis(safeCoord(y, top), top, h - FAB_SIZE - fabBottomReserve(), h),
        };
    };

    // Apply position directly to DOM via transform for 60fps performance.
    const applyTransform = useCallback(() => {
        const el = wrapRef.current;
        if (!el) return;
        const { x, y } = posRef.current;
        el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    }, []);

    useEffect(() => { applyTransform(); }, [applyTransform, hidden, isProfilePage]);
    useEffect(() => {
        posRef.current = clampPos(posRef.current.x, posRef.current.y);
        applyTransform();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [location.pathname]);

    // Re-clamp on viewport resize so the FAB never gets stuck off-screen.
    useEffect(() => {
        const onResize = () => {
            posRef.current = clampPos(posRef.current.x, posRef.current.y);
            applyTransform();
        };
        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
    }, [applyTransform]);

    const onPointerDown = (e) => {
        if (dragRef.current.active) return; // second pointer never hijacks
        if (typeof e?.target?.closest === "function"
            && e.target.closest("[data-fab-close]")) return; // ignore close button presses
        e.preventDefault?.();
        const t = e.touches ? e.touches[0] : e;
        if (!t || !Number.isFinite(t.clientX) || !Number.isFinite(t.clientY)) return;
        dragRef.current = {
            active: true, moved: false,
            pointerId: e.pointerId !== undefined ? e.pointerId : null,
            startX: t.clientX, startY: t.clientY,
            originX: posRef.current.x, originY: posRef.current.y,
        };
        if (e.currentTarget.setPointerCapture && e.pointerId !== undefined) {
            try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* noop */ }
        }
    };

    const onPointerMove = (e) => {
        if (!dragRef.current.active) return;
        if (dragRef.current.pointerId !== null && e.pointerId !== undefined
            && e.pointerId !== dragRef.current.pointerId) return;
        const t = e.touches ? e.touches[0] : e;
        if (!t || !Number.isFinite(t.clientX) || !Number.isFinite(t.clientY)) return;
        const dx = t.clientX - dragRef.current.startX;
        const dy = t.clientY - dragRef.current.startY;
        if (!dragRef.current.moved && (Math.abs(dx) > 4 || Math.abs(dy) > 4)) {
            dragRef.current.moved = true;
        }
        posRef.current = clampPos(dragRef.current.originX + dx, dragRef.current.originY + dy);
        applyTransform();
    };

    const onPointerCancel = () => {
        // A cancelled gesture (scroll takeover, OS interrupt) must not
        // open the panel or persist a half-drag position as a tap.
        dragRef.current.active = false;
        dragRef.current.pointerId = null;
        dragRef.current.moved = false;
        posRef.current = clampPos(posRef.current.x, posRef.current.y);
        applyTransform();
    };

    const onPointerUp = (e) => {
        if (!dragRef.current.active) return;
        if (dragRef.current.pointerId !== null && e?.pointerId !== undefined
            && e.pointerId !== dragRef.current.pointerId) return;
        dragRef.current.pointerId = null;
        const moved = dragRef.current.moved;
        dragRef.current.active = false;
        if (moved) {
            try { localStorage.setItem(POS_KEY, JSON.stringify(posRef.current)); } catch { /* noop */ }
            // Snap to nearest side (UX nicety).
            const w = window.innerWidth;
            const m = fabSideMargins();
            const snapped = clampPos(posRef.current.x < w / 2 ? m.left : w - FAB_SIZE - m.right, posRef.current.y);
            posRef.current = snapped;
            applyTransform();
            try { localStorage.setItem(POS_KEY, JSON.stringify(snapped)); } catch { /* noop */ }
        } else {
            setOpen(true);
        }
    };

    useEffect(() => {
        try { localStorage.setItem(HIST_KEY, JSON.stringify(messages.slice(-30))); } catch { /* noop */ }
        if (open && listRef.current) {
            listRef.current.scrollTop = listRef.current.scrollHeight;
        }
    }, [messages, open]);

    const send = async (e) => {
        e?.preventDefault?.();
        const text = clipText(input, MAX_INPUT_CHARS).trim();
        if (!text || busyRef.current) return;
        busyRef.current = true;
        setInput("");
        setMessages((prev) => [...prev.slice(-(MAX_HISTORY - 1)), { role: "user", text }]);
        setBusy(true);
        const fallbackText = tr("تعذر الوصول للمساعد");
        const gen = sendGenRef.current;
        const alive = () => mountedRef.current && sendGenRef.current === gen;
        try {
            let lang = "ar";
            try { lang = safeLang(localStorage.getItem("hp_lang")); } catch { /* blocked storage: keep Arabic default */ }
            const { data } = await api.post("/ai/assistant", { message: text, session_id: getSessionId() || undefined, lang });
            const payload = isRecord(data) ? data : {};
            const sid = safeSessionId(payload.session_id);
            if (sid) { try { localStorage.setItem(SESSION_KEY, sid); } catch { /* reply still shows */ } }
            if (alive()) {
                const reply = safeText(payload.reply).trim();
                const sources = Array.isArray(payload.sources)
                    ? payload.sources.slice(0, 5).filter((x) => x && typeof x === "object")
                        .map((x) => `${safeText(x.title).slice(0, 120)} (${safeText(x.url).slice(0, 200)})`)
                        .filter((x) => x.length > 3) : [];
                const full = reply && sources.length
                    ? `${reply}\n${tr("المصادر")}: ${sources.join(" · ")}` : reply;
                setMessages((prev) => [...prev.slice(-(MAX_HISTORY - 1)),
                    { role: "assistant", text: full || fallbackText }]);
            }
        } catch (e) {
            let errText = "";
            try { errText = safeText(formatApiError(e?.response?.data?.detail)); } catch { errText = ""; }
            if (alive()) {
                setMessages((prev) => [...prev.slice(-(MAX_HISTORY - 1)),
                    { role: "assistant", text: errText || fallbackText }]);
            }
        } finally {
            if (sendGenRef.current === gen) busyRef.current = false;
            if (mountedRef.current && sendGenRef.current === gen) setBusy(false);
        }
    };

    const reset = () => {
        sendGenRef.current += 1;
        busyRef.current = false;
        setBusy(false);
        setInput("");
        try { localStorage.removeItem(SESSION_KEY); } catch { /* noop */ }
        try { localStorage.removeItem(HIST_KEY); } catch { /* noop */ }
        setMessages([]);
    };

    if (onReels && !open) return null;
    if (bottomSheetOpen && !open) return null;
    // When hidden everywhere: render a small "إعادة إظهار المساعد" button
    // ONLY on the profile/settings page so the user has a way back.
    if (hidden) {
        if (!isProfilePage) return null;
        return (
            <button
                type="button"
                data-testid="ai-fab-restore"
                onClick={() => setHidden(false)}
                style={{ insetInlineEnd: `calc(16px + env(safe-area-inset-${isRTL ? "left" : "right"}, 0px))` }}
                className="fixed bottom-[calc(124px+env(safe-area-inset-bottom,0px))] lg:bottom-6 z-40 min-h-[48px] max-w-[calc(100vw-2rem)] bg-[var(--primary)] text-[var(--on-primary)] px-4 py-2.5 rounded-full shadow-xl flex items-center gap-2 font-arabic font-bold text-sm hover:scale-105 transition-transform"
            >
                <Sparkles className="w-4 h-4 shrink-0" />
                <span className="truncate">{tr("إظهار المساعد الذكي")}</span>
            </button>
        );
    }

    return (
        <>
            {/* Draggable FAB — smooth (transform-based, no React state per frame) */}
            <div
                ref={wrapRef}
                data-testid="ai-assistant-fab-wrap"
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerCancel}
                style={{
                    position: "fixed", top: 0, left: 0,
                    width: 56, height: 56, zIndex: 40,
                    touchAction: "none", willChange: "transform",
                    transform: `translate3d(${posRef.current.x}px, ${posRef.current.y}px, 0)`,
                }}
            >
                <button
                    type="button"
                    data-testid="ai-assistant-fab"
                    onClick={() => setOpen(true)}
                    aria-haspopup="dialog"
                    aria-expanded={open}
                    aria-label={tr("المساعد الذكي")}
                    className="w-full h-full rounded-full bg-[var(--primary)] text-[var(--on-primary)] shadow-2xl flex items-center justify-center cursor-grab active:cursor-grabbing relative"
                >
                    <Sparkles className="w-6 h-6 pointer-events-none" />
                    <span className="absolute -bottom-1 -end-1 bg-[var(--danger)] text-[var(--on-danger)] text-[14px] font-bold px-1.5 py-0.5 rounded-full pointer-events-none">AI</span>
                </button>

                {/* CLOSE × button — large hitbox, stops drag, hides FAB everywhere */}
                <button
                    type="button"
                    data-fab-close
                    data-testid="ai-assistant-close-fab"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => { e.stopPropagation(); setHidden(true); }}
                    aria-label={tr("إخفاء المساعد")}
                    title={tr("إخفاء — يمكن إعادته من البروفايل")}
                    className="absolute -top-5 -start-5 w-12 h-12 rounded-full text-[var(--danger)] flex items-center justify-center z-10"
                >
                    <span className="w-6 h-6 rounded-full bg-[var(--surface)] dark:bg-[var(--surface)] border border-[var(--border)] flex items-center justify-center shadow-lg hover:scale-110 transition-transform">
                        <X className="w-4 h-4" strokeWidth={3} />
                    </span>
                </button>
            </div>

            {/* Panel */}
            {open && (
                <div role="presentation" className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-[var(--media-overlay)] backdrop-blur-sm p-2 sm:p-4" onClick={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
                    <div ref={trapRef} data-testid="ai-assistant-panel" role="dialog" aria-modal="true" aria-labelledby="ai-assistant-title" className="shaary-sheet-enter bg-[var(--surface)] rounded-t-3xl sm:rounded-3xl w-full max-w-md border border-[var(--border)] shadow-2xl flex flex-col max-h-[85dvh] overflow-hidden">
                        <div className="px-4 py-3 border-b border-[var(--border)] flex flex-wrap items-center gap-x-3 gap-y-1 shrink-0">
                            <div className="w-9 h-9 rounded-full bg-[var(--primary)] flex items-center justify-center text-[var(--on-primary)]">
                                <Bot className="w-5 h-5" />
                            </div>
                            <div className="flex-1 min-w-0 basis-32">
                                <div className="font-arabic font-bold text-sm text-[var(--text)] truncate">{tr("المساعد الذكي")}</div>
                                <div className="font-arabic-body text-[14px] text-[var(--text-muted)] truncate">{tr("اسألني عن أي شيء في شاري")}</div>
                            </div>
                            <Link to="/support" data-testid="ai-support-link" onClick={() => setOpen(false)} className="text-[14px] font-arabic-body text-[var(--primary-text)] font-bold min-h-[48px] px-3 py-1 rounded-full inline-flex items-center shrink-0">{tr("الدعم البشري")}</Link>
                            {messages.length > 0 && (
                                <button type="button" data-testid="ai-reset-btn" onClick={reset} className="text-[14px] font-arabic-body text-[var(--text-muted)] hover:text-[var(--text)] min-h-[48px] px-3 py-1 rounded-full shrink-0">{tr("جلسة جديدة")}</button>
                            )}
                            <button type="button" data-testid="ai-close-btn" onClick={() => setOpen(false)} aria-label={tr("إغلاق")} className="w-12 h-12 shrink-0 rounded-full bg-[var(--surface-elevated)] flex items-center justify-center text-[var(--text-muted)]"><X className="w-4 h-4" /></button>
                        </div>

                        <div ref={listRef} className="flex-1 overflow-y-auto overflow-x-hidden p-3 space-y-3 min-h-0 min-w-0">
                            {messages.length === 0 ? (
                                <div className="text-center py-10 px-4">
                                    <Sparkles className="w-10 h-10 mx-auto text-[var(--primary-text)] mb-3 opacity-50" />
                                    <p className="font-arabic-body text-xs text-[var(--text-muted)] mb-4">{tr("اقتراحات سريعة:")}</p>
                                    <div className="flex flex-col gap-2">
                                        {[tr("كيف أنشر إعلاناً جديداً؟"), tr("ما متوسط سعر سيارة كامري 2020؟"), tr("هل البيع آمن؟ ما النصائح للحماية من الاحتيال؟")].map((s, i) => (
                                            <button type="button" key={i} data-testid={`ai-suggest-${i}`} onClick={() => setInput(clipText(s, MAX_INPUT_CHARS))} className="text-start min-h-[48px] bg-[var(--surface-elevated)] hover:bg-[var(--primary)]/10 rounded-3xl px-4 py-2 font-arabic-body text-xs text-[var(--text)] border border-[var(--border)]">{s}</button>
                                        ))}
                                    </div>
                                </div>
                            ) : (
                                messages.map((m, i) => (
                                    <div key={i} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`} data-testid={`ai-msg-${m.role}-${i}`}>
                                        <div className={`max-w-[80%] min-w-0 rounded-2xl px-3 py-2 font-arabic-body text-sm whitespace-pre-wrap break-words [overflow-wrap:anywhere] leading-relaxed ${m.role === "user" ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "bg-[var(--surface-elevated)] text-[var(--text)] border border-[var(--border)]"}`}>{m.text}</div>
                                    </div>
                                ))
                            )}
                            {busy && (
                                <div className="flex justify-start" data-testid="ai-typing">
                                    <div className="bg-[var(--surface-elevated)] rounded-2xl px-4 py-2.5 border border-[var(--border)] flex items-center gap-1.5">
                                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--text-muted)] animate-bounce" style={{ animationDelay: "0ms" }}></span>
                                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--text-muted)] animate-bounce" style={{ animationDelay: "150ms" }}></span>
                                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--text-muted)] animate-bounce" style={{ animationDelay: "300ms" }}></span>
                                    </div>
                                </div>
                            )}
                        </div>

                        <form onSubmit={send} className="p-3 border-t border-[var(--border)] flex items-center gap-2 shrink-0">
                            <input aria-label={tr("اكتب رسالتك...")} data-testid="ai-input" value={input} maxLength={MAX_INPUT_CHARS} onChange={(e) => setInput(clipText(e.target.value, MAX_INPUT_CHARS))} placeholder={tr("اكتب رسالتك...")} className="flex-1 min-w-0 min-h-[48px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-full px-4 py-2.5 text-sm font-arabic-body text-[var(--text)] outline-none focus:border-[var(--primary)]" disabled={busy} />
                            <button data-testid="ai-send" type="submit" aria-label={tr("إرسال")} aria-busy={busy} disabled={busy || !input.trim()} className="w-12 h-12 shrink-0 rounded-full bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] flex items-center justify-center disabled:opacity-50">
                                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                            </button>
                        </form>
                    </div>
                </div>
            )}
        </>
    );
}
