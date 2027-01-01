import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Icon } from "@/components/ui";
import { tr, useI18n } from "@/contexts/I18nContext";
import { edgeSwipeBackOf } from "@/lib/chromeMotion";
import { barePathOf } from "@/lib/barePath";

const HOME_PATHS = new Set(["/", "/sa", "/ae", "/kw", "/qa", "/bh", "/om", "/eg"]);
// Surfaces that carry their own back affordance or are top-level
// tabs (bottom nav present): a second global back there is the
// duplicate/crowded defect from the 2027-01-01 screen audit —
// listing detail and the posting wizard render their own back,
// chat threads render theirs, and /chat + /profile are tabs.
// Matched against the bare (country-stripped) path: listing the
// country variants by hand missed /{cc}/settings, which showed a
// duplicate back bar its unprefixed twin suppresses.
const OWN_BACK = [
    /^\/listing\/[^/]+/,
    /^\/post\/?$/,
    /^\/chat\/?$/,
    /^\/profile\/?$/,
    /^\/reels/,
    /^\/category\/[^/]+/,
    /^\/(map|search)\/?$/,
    // terms/privacy/refunds/safety/about/contact/settings render NO
    // back of their own (SettingsPage relies on this bar), so they
    // keep the global bar: suppressing them left every legal page
    // and Settings with no clear way back (profile/settings
    // restructure + privacy-policies slices, 2027-01-01).
];

/**
 * Universal back affordance (owner report 2026-12-31: screens with
 * neither bottom navigation nor a back button). Rendered by Layout on
 * every non-home route and standalone on non-Layout routes (auth,
 * download, admin). History back when this tab has somewhere to go
 * back to; a deep-linked first page goes home instead of exiting.
 * Suppressed where the surface already has its own back or is a
 * top-level tab. Also arms edge swipe-back (start edge only, so
 * carousels/maps keep horizontal gestures).
 */
export default function BackBar() {
    const navigate = useNavigate();
    const location = useLocation();
    const { isRTL } = useI18n();
    const touchRef = useRef(null);
    const suppressed = HOME_PATHS.has(location.pathname)
        || OWN_BACK.some((re) => re.test(barePathOf(location.pathname)));

    useEffect(() => {
        if (suppressed) return undefined;
        const onStart = (e) => {
            const t = e.touches?.[0];
            touchRef.current = t ? { x: t.clientX, y: t.clientY } : null;
        };
        const onEnd = (e) => {
            const start = touchRef.current;
            touchRef.current = null;
            const t = e.changedTouches?.[0];
            if (!start || !t) return;
            if (!edgeSwipeBackOf(start.x, t.clientX - start.x,
                t.clientY - start.y, window.innerWidth, isRTL)) return;
            const idx = window.history?.state?.idx;
            if (typeof idx === "number" && idx > 0) navigate(-1);
            else navigate("/");
        };
        document.addEventListener("touchstart", onStart, { passive: true });
        document.addEventListener("touchend", onEnd, { passive: true });
        return () => {
            document.removeEventListener("touchstart", onStart);
            document.removeEventListener("touchend", onEnd);
        };
    }, [suppressed, isRTL, navigate]);

    if (suppressed) return null;
    const goBack = () => {
        const idx = typeof window !== "undefined"
            ? window.history?.state?.idx : null;
        if (typeof idx === "number" && idx > 0) navigate(-1);
        else navigate("/");
    };
    return (
        <div className="mx-auto w-full max-w-7xl px-[14px] sm:px-6 pt-3" dir={isRTL ? "rtl" : "ltr"}>
            <button type="button" onClick={goBack} data-testid="global-back-btn"
                aria-label={tr("العودة")}
                className="inline-flex min-h-12 items-center gap-1 rounded-pill border border-[var(--border)] bg-[var(--surface)] px-4 text-[14px] hover:border-[var(--primary-strong)] font-bold text-[var(--text)]">
                <span className={isRTL ? "rotate-180 inline-flex" : "inline-flex"} aria-hidden="true"><Icon name="chevronLeft" size={20} /></span>
                {tr("العودة")}
            </button>
        </div>
    );
}
