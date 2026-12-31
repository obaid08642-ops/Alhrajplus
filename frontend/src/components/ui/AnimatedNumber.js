// Rolling digits (NumberFlow, MIT) behind a lazy boundary.
//
// Why lazy-on-change: the home feed is part of the entry chunk
// (205KB gzip ceiling), and a static card price must never pay for
// an animation library. This wrapper is tiny and renders the plain
// formatted number; the NumberFlow chunk is fetched only when a
// value actually changes while on screen (live bid, price update,
// coin balance) or when a lazy-route screen opts in with `eager`.
// Reduced-motion users never fetch it at all, and a failed chunk
// fetch falls back to the plain number permanently for that mount.
//
// NumberFlow does not support RTL locales or non-Latin digits
// (upstream limitation), which matches Shaary's Latin-digit policy:
// the number renders dir="ltr" with Latin grouping (86,500) and the
// Arabic currency label stays outside as a sibling, exactly like
// the approved identity image. Screen readers get the plain
// formatted value in an sr-only span; the rolling digits are
// aria-hidden so they are never read digit-by-digit mid-spin.
import { useEffect, useRef, useState } from "react";
import { MOTION, prefersReducedMotion } from "@/lib/motionTokens";

let flowPromise = null;
function loadNumberFlow() {
    if (!flowPromise) {
        flowPromise = import("@number-flow/react")
            .then((m) => m.default || m)
            .catch(() => { flowPromise = null; return null; });
    }
    return flowPromise;
}

const FALLBACK_LOCALES = { ar: "en-US", ur: "en-US", hi: "en-IN", bn: "en-IN" };

export function animatedNumberLocales(lang) {
    if (lang === "fr") return "fr-FR";
    if (lang === "tr") return "tr-TR";
    if (lang && FALLBACK_LOCALES[lang]) return FALLBACK_LOCALES[lang];
    return "en-US";
}

export function formatAnimatedNumber(value, locales = "en-US", formatOptions) {
    const n = Number(value);
    if (!Number.isFinite(n)) return "";
    try {
        return new Intl.NumberFormat(locales, formatOptions).format(n);
    } catch (_) {
        return new Intl.NumberFormat("en-US", formatOptions).format(n);
    }
}

export default function AnimatedNumber({
    value,
    locales = "en-US",
    formatOptions,
    className = "",
    eager = false,
    animateFrom = null,
    testId,
}) {
    const num = Number(value);
    const safe = Number.isFinite(num) ? num : 0;
    const [Flow, setFlow] = useState(null);
    // `display` is what the rolling/plain-pending layer shows; it
    // trails `safe` by one step so the first live change can roll
    // from the old value once the chunk lands.
    const [display, setDisplay] = useState(
        () => (animateFrom != null && Number.isFinite(Number(animateFrom))
            ? Number(animateFrom) : safe));
    const [pending, setPending] = useState(false);
    const safeRef = useRef(safe);
    safeRef.current = safe;
    const firstRef = useRef(true);

    const startLoad = () => {
        setPending(true);
        loadNumberFlow().then((Comp) => {
            setPending(false);
            if (Comp) setFlow(() => Comp);
            else setDisplay(safeRef.current);
        });
    };

    useEffect(() => {
        if (firstRef.current) {
            firstRef.current = false;
            if (eager && !prefersReducedMotion()) startLoad();
            else if (display !== safe) setDisplay(safe);
            return;
        }
        if (prefersReducedMotion()) { setDisplay(safe); return; }
        if (Flow) { setDisplay(safe); return; }
        // First live change: keep showing the old value while the
        // chunk loads, then roll. The sr-only value is already new.
        if (!pending) startLoad();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [safe]);

    // One painted frame at the old value, then roll to current.
    useEffect(() => {
        if (!Flow || display === safeRef.current) return undefined;
        const raf = requestAnimationFrame(() => setDisplay(safeRef.current));
        return () => cancelAnimationFrame(raf);
    }, [Flow, display]);

    const formatted = formatAnimatedNumber(safe, locales, formatOptions);
    const shownPlain = pending || Flow
        ? formatAnimatedNumber(display, locales, formatOptions)
        : formatted;
    const timing = { duration: MOTION.numberMs, easing: "cubic-bezier(0.22, 1, 0.36, 1)" };
    return (
        <span dir="ltr" data-testid={testId}
            className={`shaary-animated-number ${className}`}>
            <span className="sr-only">{formatted}</span>
            <span aria-hidden="true">
                {Flow ? (
                    <Flow value={display} locales={locales}
                        format={formatOptions}
                        transformTiming={timing} spinTiming={timing}
                        opacityTiming={{ duration: 200, easing: "ease-out" }}
                        respectMotionPreference />
                ) : shownPlain}
            </span>
        </span>
    );
}
