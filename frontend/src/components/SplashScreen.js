import { useState, useEffect } from "react";
import { tr, useI18n } from "@/contexts/I18nContext";
import { ShaaryMark } from "@/components/ui";

// Decorative brand splash. It must leave the tree once faded: the old
// version stayed mounted forever at opacity-0 (fixed, z-[200]), so its
// pulse/blur animations kept running, screen readers kept reading the
// brand heading/tagline over the real page, and the page carried a
// second top-level heading. Reduced-motion users also got the full 2s animated hold.
// App unmounts the splash at 450ms; hold+fade must fit inside that
// or the overlay is cut abruptly mid-opacity (the old 2000+700 never
// got to fade at all).
const HOLD_MS = 100;
const FADE_MS = 350;

export default function SplashScreen() {
    useI18n(); // re-render when the language chunk lands (tr() alone does not subscribe)
    const [phase, setPhase] = useState("visible"); // visible -> fading -> gone
    useEffect(() => {
        let reduced = false;
        try {
            reduced = typeof window !== "undefined"
                && typeof window.matchMedia === "function"
                && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        } catch { reduced = false; }
        if (reduced) { setPhase("gone"); return undefined; }
        const t1 = setTimeout(() => setPhase("fading"), HOLD_MS);
        const t2 = setTimeout(() => setPhase("gone"), HOLD_MS + FADE_MS);
        return () => { clearTimeout(t1); clearTimeout(t2); };
    }, []);
    if (phase === "gone") return null;
    const hide = phase === "fading";
    return (
        <div aria-hidden="true" data-testid="splash-screen" className={`fixed inset-0 z-[200] flex items-center justify-center bg-[var(--brand-black)] transition-opacity duration-300 ${hide ? "opacity-0 pointer-events-none" : "opacity-100"}`}>
            <div className="absolute inset-0 grain-overlay opacity-30"></div>
            <div className="absolute top-1/4 left-1/4 w-72 h-72 bg-[var(--primary)]/20 rounded-full blur-3xl motion-safe:animate-pulse"></div>
            <div className="absolute bottom-1/4 right-1/4 w-96 h-96 bg-[var(--lime)]/10 rounded-full blur-3xl motion-safe:animate-pulse" style={{ animationDelay: "0.6s" }}></div>
            <div className="relative flex flex-col items-center gap-5">
                <div className="relative">
                    <div className="absolute inset-0 bg-[var(--primary)]/40 rounded-full blur-2xl scale-110 motion-safe:animate-pulse"></div>
                    <div className="relative motion-safe:animate-fade-up drop-shadow-2xl"><ShaaryMark size={160} /></div>
                </div>
                <div className="text-center motion-safe:animate-fade-up" style={{ animationDelay: "0.3s" }}>
                    <div className="flex items-baseline justify-center gap-2">
                        <span className="font-arabic font-black text-3xl sm:text-4xl text-[var(--on-media)] tracking-tight">{tr("شاري")}</span>
                        <span className="font-arabic font-bold text-base sm:text-lg text-[var(--primary-text)]">{".net"}</span>
                    </div>
                    <p className="text-[var(--on-media)] font-arabic font-bold text-sm sm:text-base mt-2">{tr("بنقرب البايع بالشاري")}</p>
                    <p className="text-[var(--on-media)]/70 font-arabic-body text-xs sm:text-sm mt-1">{tr("عندنا البايع والشاري")}</p>
                </div>
                <div className="w-44 h-0.5 bg-[var(--media-overlay)] rounded-full overflow-hidden motion-safe:animate-fade-up" style={{ animationDelay: "0.6s" }}>
                    <div className="h-full bg-[var(--lime)] rounded-full" style={{ animation: "splashLoad 1.4s ease-out forwards" }}></div>
                </div>
            </div>
            <style>{`
                @keyframes splashLoad { from { width: 0% } to { width: 100% } }
                @media (prefers-reduced-motion: reduce) { @keyframes splashLoad { from { width: 100% } to { width: 100% } } }
            `}</style>
        </div>
    );
}
