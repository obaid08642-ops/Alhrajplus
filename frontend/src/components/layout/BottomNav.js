import { Link, useLocation, useNavigate } from "react-router-dom";
import { Home, Film, MessageCircle, User, Plus, Search, Heart, List, Bell, Coins, Settings, X } from "lucide-react";
import { CHROME, compactChromeOf, swipeSectionIndexOf } from "@/lib/chromeMotion";
import { useAuth } from "@/contexts/AuthContext";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { subscribeBadgeSummary } from "@/lib/badgeSummaryClient";
import { tr, useI18n } from "@/contexts/I18nContext";
import { barePathOf } from "@/lib/barePath";
import useFocusTrap from "@/hooks/useFocusTrap";

/**
 * BottomNav — Shaary identity batch 2 (brief + owner-approved values
 * 2026-12-30): floating bar, 12px side margin, 72px tall, radius 30,
 * surface at 82% with blur 16 + saturation (liquid glass; solid
 * surface fallback where backdrop-filter is unsupported or the OS
 * asks for reduced transparency / more contrast), safe-area aware.
 * The active tab is one measured pill that glides between slots
 * (tab pill glide) instead of each item repainting its own halo. Center add button
 * is the approved vertical lime capsule 56x80 protruding 24px above
 * the bar with a 7px page-background ring. Active icon uses the
 * darker orange token (--nav-active #C24E00 in light), the unread
 * count is notify coral with BLACK text (--on-notify). Hidden inside
 * chat, above the virtual keyboard, and on reels/listing/auction
 * surfaces that carry their own bottom action bar.
 *
 * Menu/motion audit (2027-01-01): true gloss (78% + blur 24 +
 * specular sheen in index.css), shrink-on-scroll with hysteresis,
 * swipe on the bar to change section, and a long-press (or
 * right-click) bottom-sheet menu of thumb-reach shortcuts — search
 * first, since the header search sits outside thumb reach. A push
 * drawer was rejected: it duplicates the account tab and moves
 * navigation away from the thumb. Reduced-motion users never get
 * the compact layout shift.
 */
export default function BottomNav() {
    const { pathname } = useLocation();
    const navigate = useNavigate();
    const { isRTL } = useI18n();
    const { user } = useAuth();
    const [unread, setUnread] = useState(0);
    const [aiOpen, setAiOpen] = useState(false);
    const [chatActive, setChatActive] = useState(false);
    const [keyboardOpen, setKeyboardOpen] = useState(false);
    const barRef = useRef(null);
    const itemRefs = useRef({});
    const [pill, setPill] = useState(null);
    const [compact, setCompact] = useState(false);
    const [sheetOpen, setSheetOpen] = useState(false);
    const trapRef = useFocusTrap(() => setSheetOpen(false), sheetOpen);
    const chromeRef = useRef({ compact: false, anchorY: 0, dir: 0 });
    const longPressRef = useRef(null);
    const suppressClickRef = useRef(false);
    const touchRef = useRef(null);

    useEffect(() => {
        const update = () => {
            setAiOpen(document.body.classList.contains("ai-panel-open"));
            setChatActive(document.body.classList.contains("chat-active"));
        };
        update();
        const obs = new MutationObserver(update);
        obs.observe(document.body, { attributes: true, attributeFilter: ["class"] });
        return () => obs.disconnect();
    }, []);

    // Hide above the virtual keyboard: a focused text field on a
    // coarse pointer, or a visual-viewport shrink (keyboard opening),
    // both mean the bar would float over the keyboard.
    useEffect(() => {
        const isField = (el) => !!el && (el.tagName === "INPUT"
            || el.tagName === "TEXTAREA" || el.isContentEditable === true);
        const coarse = () => typeof window !== "undefined"
            && typeof window.matchMedia === "function"
            && window.matchMedia("(pointer: coarse)").matches;
        const onFocusIn = (e) => { if (coarse() && isField(e.target)) setKeyboardOpen(true); };
        const onFocusOut = () => setKeyboardOpen(false);
        const vv = typeof window !== "undefined" ? window.visualViewport : null;
        const onViewport = () => {
            if (!vv) return;
            setKeyboardOpen(window.innerHeight - vv.height > 150);
        };
        document.addEventListener("focusin", onFocusIn);
        document.addEventListener("focusout", onFocusOut);
        if (vv) vv.addEventListener("resize", onViewport);
        return () => {
            document.removeEventListener("focusin", onFocusIn);
            document.removeEventListener("focusout", onFocusOut);
            if (vv) vv.removeEventListener("resize", onViewport);
        };
    }, []);

    // Shrink on scroll (hysteresis in chromeMotion); expanding on
    // scroll-up/top. Reduced motion: bar never compacts.
    useEffect(() => {
        let reduced = false;
        try { reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (_) {}
        if (reduced) return undefined;
        let raf = 0;
        const onScroll = () => {
            if (raf) return;
            raf = requestAnimationFrame(() => {
                raf = 0;
                chromeRef.current = compactChromeOf(chromeRef.current, window.scrollY);
                setCompact(chromeRef.current.compact);
            });
        };
        window.addEventListener("scroll", onScroll, { passive: true });
        return () => { window.removeEventListener("scroll", onScroll); if (raf) cancelAnimationFrame(raf); };
    }, [pathname]);

    useEffect(() => {
        setSheetOpen(false);
        chromeRef.current = { compact: false, anchorY: 0, dir: 0 };
        setCompact(false);
    }, [pathname]);
    useEffect(() => {
        if (!sheetOpen) return undefined;
        const onKey = (e) => { if (e.key === "Escape") setSheetOpen(false); };
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [sheetOpen]);

    useEffect(() => {
        // Shared badge-summary poller (one request shared with the
        // bell, same 30s cadence). The old code fetched the full
        // conversation list and summed `unread` over `items` --
        // fields the server never sends ({conversations} +
        // unread_count), so this badge was always 0.
        const userKey = user && typeof user === "object"
            ? String(user.id || user.user_id || user.email || "") : "";
        if (!userKey) {
            setUnread(0);
            return undefined;
        }
        return subscribeBadgeSummary(userKey, (summary) => {
            setUnread(summary ? summary.chatUnread : 0);
        });
    }, [user]);

    // Country-prefixed routes (/eg, /eg/profile) are the same tabs:
    // matching the raw pathname left the pill unmeasured there.
    const bareForTabs = barePathOf(pathname);
    const activeKey = bareForTabs === "/" || bareForTabs.startsWith("/category/")
        || bareForTabs === "/search" || bareForTabs === "/map" ? "home"
        : bareForTabs.startsWith("/reels") ? "reels"
        : bareForTabs.startsWith("/chat") ? "messages"
        : bareForTabs.startsWith("/profile") || bareForTabs.startsWith("/settings")
        || bareForTabs.startsWith("/my-") || bareForTabs.startsWith("/favorites")
        || bareForTabs.startsWith("/notifications") ? "more" : null;
    useLayoutEffect(() => {
        const measure = () => {
            const bar = barRef.current;
            const el = activeKey ? itemRefs.current[activeKey] : null;
            if (!bar || !el) { setPill(null); return; }
            // offsetLeft is physical, so RTL needs no sign juggling.
            setPill({ x: el.offsetLeft + 4, w: Math.max(0, el.offsetWidth - 8) });
        };
        measure();
        if (typeof window === "undefined") return undefined;
        window.addEventListener("resize", measure);
        return () => window.removeEventListener("resize", measure);
    }, [activeKey, pathname, keyboardOpen, aiOpen, chatActive, compact]);

    const onReels = pathname.startsWith("/reels");
    // Chat list keeps the bar (it is a top-level tab); only an open
    // thread (body.chat-active) hides it for the composer.
    const onChat = pathname.startsWith("/chat") && chatActive;
    const onListing = /^\/(?:(?:sa|ae|kw|qa|bh|om|eg)\/)?listing\/[^/]+/.test(pathname);
    const onAuction = /^\/auctions?\/[^/]+/.test(pathname);
    // Posting carries its own sticky next/publish bar (and is a
    // stack screen without the tab bar on mobile): the glass bar
    // sat on top of that bar at sm-lg widths (post-740 audit).
    const onPost = bareForTabs === "/post";
    if (onReels || onChat || onListing || onAuction || onPost || aiOpen || keyboardOpen) return null;

    const barePath = barePathOf(pathname);
    const isActive = (to) => (to === "/" ? barePath === "/" : barePath.startsWith(to));

    // Long-press / right-click opens the shortcut sheet instead of
    // navigating; the click that follows a long press is suppressed.
    const startLongPress = () => {
        clearTimeout(longPressRef.current);
        longPressRef.current = setTimeout(() => {
            suppressClickRef.current = true;
            setSheetOpen(true);
            try { navigator.vibrate?.(12); } catch (_) {}
        }, CHROME.longPressMs);
    };
    const cancelLongPress = () => clearTimeout(longPressRef.current);
    const guardClick = (e) => {
        if (suppressClickRef.current) {
            suppressClickRef.current = false;
            e.preventDefault();
        }
    };
    const longPressProps = {
        onPointerDown: startLongPress,
        onPointerUp: cancelLongPress,
        onPointerLeave: cancelLongPress,
        onPointerCancel: cancelLongPress,
        onContextMenu: (e) => { e.preventDefault(); setSheetOpen(true); },
        onClick: guardClick,
    };

    // Swipe across the bar changes section (visual order, RTL-safe).
    const SECTION_ROUTES = ["/", "/reels", "/chat", "/profile"];
    const SECTION_KEYS = ["home", "reels", "messages", "more"];
    const onBarTouchStart = (e) => {
        const t = e.touches?.[0];
        touchRef.current = t ? { x: t.clientX, y: t.clientY } : null;
    };
    const onBarTouchEnd = (e) => {
        const start = touchRef.current;
        touchRef.current = null;
        const t = e.changedTouches?.[0];
        if (!start || !t) return;
        const current = SECTION_KEYS.indexOf(activeKey);
        if (current < 0) return;
        const next = swipeSectionIndexOf(current,
            t.clientX - start.x, t.clientY - start.y, isRTL, SECTION_ROUTES.length);
        if (next !== null) {
            suppressClickRef.current = true;
            navigate(SECTION_ROUTES[next]);
        }
    };

    // Thumb-reach shortcuts: search first (header search is out of
    // thumb reach), then the account destinations.
    const shortcuts = user ? [
        { to: "/search", icon: Search, label: tr("بحث"), key: "search" },
        { to: "/favorites", icon: Heart, label: tr("المفضلة"), key: "favorites" },
        { to: "/my-listings", icon: List, label: tr("إعلاناتي"), key: "my-listings" },
        { to: "/notifications", icon: Bell, label: tr("الإشعارات"), key: "notifications" },
        { to: "/coins", icon: Coins, label: tr("العملات المكتسبة والدعوات"), key: "coins" },
        { to: "/settings", icon: Settings, label: tr("الإعدادات"), key: "settings" },
    ] : [
        { to: "/search", icon: Search, label: tr("بحث"), key: "search" },
        { to: "/login", icon: User, label: tr("تسجيل الدخول"), key: "login" },
        { to: "/post", icon: Plus, label: tr("أضف إعلان"), key: "post" },
    ];
    const SideItem = ({ to, icon: Icon, label, navKey: key, badge }) => {
        const active = isActive(to);
        return (
            <Link
                to={to}
                ref={(el) => { itemRefs.current[key] = el; }}
                data-testid={`nav-${key}`}
                aria-label={label}
                aria-current={active ? "page" : undefined}
                aria-haspopup="dialog"
                {...longPressProps}
                className="min-h-11 relative z-10 flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 py-1 transition-transform [transition-duration:120ms] active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] rounded-full"
            >
                <div
                    data-testid={`nav-icon-${key}`}
                    className="shaary-nav-icon relative flex h-8 min-w-8 items-center justify-center rounded-full px-2 transition-colors duration-200"
                    style={{ backgroundColor: active && !pill ? "var(--nav-active-bg)" : "transparent" }}
                >
                    <Icon
                        className="h-[22px] w-[22px]"
                        style={{ color: active ? "var(--nav-active)" : "var(--nav-inactive-fg)" }}
                        strokeWidth={active ? 2.6 : 2}
                        fill="none"
                    />
                    {badge > 0 && (
                        <span data-testid={`nav-badge-${key}`} className="absolute -end-1 -top-1.5 flex h-[22px] min-w-[22px] max-w-[44px] items-center justify-center rounded-full px-1 text-[12px] font-bold leading-none ring-2 ring-[var(--surface)]" style={{ backgroundColor: "var(--notify)", color: "var(--on-notify)" }}>
                            {badge > 99 ? "99+" : badge}
                        </span>
                    )}
                </div>
                <span className="shaary-nav-label max-w-full truncate whitespace-nowrap px-0.5 font-arabic text-[12px] font-bold leading-tight" style={{ color: active ? "var(--primary-text)" : "var(--nav-inactive-fg)" }}>
                    {label}
                </span>
            </Link>
        );
    };

    return (
        <nav data-testid="bottom-nav" className="fixed z-50 mx-auto w-auto max-w-xl lg:hidden" dir={isRTL ? "rtl" : "ltr"}
            style={{
                bottom: "calc(12px + env(safe-area-inset-bottom, 0px))",
                left: "calc(12px + env(safe-area-inset-left, 0px))",
                right: "calc(12px + env(safe-area-inset-right, 0px))",
            }}>
            <div className="relative">
                <div
                    ref={barRef}
                    data-testid="bottom-nav-surface"
                    data-compact={compact || undefined}
                    onTouchStart={onBarTouchStart}
                    onTouchEnd={onBarTouchEnd}
                    onFocus={() => setCompact(false)}
                    className="shaary-bottom-bar relative flex h-[72px] items-center justify-around px-2"
                >
                    {pill ? (
                        <span aria-hidden="true" data-testid="bottom-nav-pill"
                              className="shaary-tab-pill"
                              style={{ "--pill-x": `${pill.x}px`, "--pill-w": `${pill.w}px`, height: compact ? 44 : 56 }} />
                    ) : null}
                    <SideItem to="/" icon={Home} label={tr("الرئيسية")} navKey="home" />
                    <SideItem to="/reels" icon={Film} label={tr("قصص")} navKey="reels" />
                    <div className="relative z-0 w-[64px] shrink-0" aria-hidden="true" />
                    <SideItem to="/chat" icon={MessageCircle} label={tr("رسائلي")} navKey="messages" badge={unread} />
                    <SideItem to="/profile" icon={User} label={tr("حسابي")} navKey="more" />
                </div>

                {/* Add capsule: 56x80, protrudes 24px above the
                    72px bar (bottom offset 72-80+24 = 16), 7px ring in
                    the page background color. */}
                <Link
                    to="/post"
                    data-testid="nav-post-fab"
                    aria-label={tr("أضف إعلان")}
                    aria-haspopup="dialog"
                    data-compact={compact || undefined}
                    {...longPressProps}
                    className="shaary-post-capsule absolute left-1/2 z-20 flex h-[80px] w-[56px] -translate-x-1/2 flex-col items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    style={{
                        bottom: 16,
                        backgroundColor: "var(--lime)",
                        color: "var(--on-lime)",
                        boxShadow: "0 0 0 7px color-mix(in srgb, var(--bg) 55%, transparent), 0 10px 22px -8px var(--media-overlay)",
                    }}
                >
                    <Plus className="h-7 w-7" strokeWidth={3} aria-hidden="true" />
                    <span className="mt-0.5 flex flex-col items-center font-arabic text-[12px] font-bold leading-[1.15]">
                        <span>{tr("أضف")}</span>
                        <span>{tr("إعلان")}</span>
                    </span>
                </Link>
            </div>

            {sheetOpen && (
                <div data-testid="nav-shortcut-sheet-backdrop" role="presentation"
                    className="fixed inset-0 z-[60] flex items-end justify-center bg-[var(--media-overlay)]"
                    onClick={(e) => { if (e.target === e.currentTarget) setSheetOpen(false); }}>
                    <div ref={trapRef} data-testid="nav-shortcut-sheet" role="dialog" aria-modal="true"
                        aria-label={tr("المزيد")}
                        className="shaary-shortcut-sheet max-h-[calc(100dvh-24px)] w-full max-w-xl overflow-y-auto rounded-t-[28px] border border-[var(--border)] bg-[var(--surface)] px-4 pt-3"
                        style={{ paddingBottom: "calc(16px + env(safe-area-inset-bottom, 0px))" }}>
                        <div aria-hidden="true" className="mx-auto mb-3 h-1.5 w-12 rounded-full bg-[var(--border-strong)]" />
                        <div className="mb-2 flex items-center justify-between">
                            <span className="font-arabic text-[16px] font-bold text-[var(--text)]">{tr("المزيد")}</span>
                            <button type="button" data-testid="nav-shortcut-close"
                                aria-label={tr("إغلاق")} onClick={() => setSheetOpen(false)}
                                className="flex min-h-11 min-w-11 items-center justify-center rounded-full text-[var(--text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">
                                <X className="h-5 w-5" aria-hidden="true" />
                            </button>
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                            {shortcuts.map(({ to, icon: Icon, label, key }) => (
                                <Link key={key} to={to} data-testid={`nav-shortcut-${key}`}
                                    onClick={() => setSheetOpen(false)}
                                    className="flex min-h-[72px] flex-col items-center justify-center gap-1.5 rounded-3xl bg-[var(--surface-sunken,var(--bg))] px-2 py-3 text-center font-arabic text-[13px] font-bold text-[var(--text)] transition-transform [transition-duration:120ms] active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">
                                    <Icon className="h-6 w-6" style={{ color: "var(--nav-active)" }} aria-hidden="true" />
                                    {label}
                                </Link>
                            ))}
                        </div>
                    </div>
                </div>
            )}
        </nav>
    );
}
