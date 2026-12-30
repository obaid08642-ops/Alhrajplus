import { useEffect, useState } from "react";
import api from "@/lib/api";
import { Sparkles } from "lucide-react";

const COLORS = {
    emerald: "bg-[var(--success)]/15 border-[var(--success)]/40 text-[var(--success)]",
    blue: "bg-[var(--primary)]/15 border-[var(--primary-text)]/40 text-[var(--primary-text)]",
    amber: "bg-[var(--warning)]/15 border-[var(--warning)]/40 text-[var(--warning)]",
};

// The badge payload is server-controlled and listingId comes from route
// params: a malformed value must never take the card/detail page down or
// smuggle control/bidi text into the request URL, the data-testid or the
// rendered copy. Ids/codes: string or finite number, trimmed, <=128 chars,
// no whitespace/control/bidi. Copy: bounded, control/bidi stripped.
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
const safeToken = (v) => {
    const s = typeof v === "string" ? v.trim()
        : typeof v === "number" && Number.isFinite(v) ? String(v) : "";
    return s && s.length <= 128 && !/\s/.test(s) && !UNSAFE_CHARS.test(s) ? s : "";
};
const safeCopy = (v, max) => (typeof v === "string"
    ? v.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").trim().slice(0, max)
    : "");

/**
 * Compact version: used in listing cards (small chip).
 * Full version: used in listing detail (card with icon + label + sub).
 */
export default function PriceBadge({ listingId, variant = "full" }) {
    // Key the result by listingId: without this, navigating to another
    // listing keeps showing the previous listing's badge until (and
    // unless) the new request succeeds with a badge of its own.
    const [result, setResult] = useState(null);

    const cleanId = safeToken(listingId);
    useEffect(() => {
        if (!cleanId) return;
        let cancelled = false;
        try {
            const req = api.get(`/ai/price-badge/${encodeURIComponent(cleanId)}`);
            if (!req || typeof req.then !== "function") return;
            req.then((res) => {
                if (!cancelled) setResult({ listingId: cleanId, data: res && typeof res === "object" ? res.data : null });
                })
                .catch(() => { if (!cancelled) setResult({ listingId: cleanId, data: null }); });
        } catch { /* a synchronous api failure must not break the page */ }
        return () => { cancelled = true; };
    }, [cleanId]);

    const badge = result && result.listingId === cleanId ? result.data : null;
    if (!badge || typeof badge !== "object" || Array.isArray(badge)) return null;
    const code = safeToken(badge.badge);
    const label = safeCopy(badge.label, 120);
    if (!code || !label) return null;
    const icon = safeCopy(badge.icon, 32);
    const sub = safeCopy(badge.sub, 300);
    const color = typeof badge.color === "string" && Object.hasOwn(COLORS, badge.color) ? COLORS[badge.color] : COLORS.blue;

    if (variant === "chip") {
        return (
            <span data-testid={`price-chip-${code}`} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-arabic font-black border ${color}`}>
                <span aria-hidden="true">{icon}</span>{label}
            </span>
        );
    }

    return (
        <div data-testid={`price-badge-${code}`} className={`rounded-2xl border p-3 flex items-start gap-3 ${color}`}>
            <div aria-hidden="true" className="text-2xl leading-none">{icon}</div>
            <div className="flex-1 min-w-0">
                <div className="font-arabic font-black text-sm flex items-center gap-1.5">
                    {label}
                    <Sparkles aria-hidden="true" className="w-3 h-3 opacity-80" />
                </div>
                <p className="text-[11px] opacity-80 font-arabic-body mt-0.5">
                    {sub}
                </p>
            </div>
        </div>
    );
}
