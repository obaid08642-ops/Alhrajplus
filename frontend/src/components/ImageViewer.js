import { useState, useEffect, useRef } from "react";
import { X, ZoomIn, ZoomOut, ChevronLeft, ChevronRight } from "lucide-react";
import { tr, useI18n } from "@/contexts/I18nContext";
import useFocusTrap from "../hooks/useFocusTrap";

const MAX_ZOOM = 5;
const clampZoom = (z, max = MAX_ZOOM) => (Number.isFinite(z) ? Math.min(Math.max(z, 1), max) : 1);
const finiteOr0 = (n) => (Number.isFinite(n) ? n : 0);

// Same mount contract as CountryPicker: useFocusTrap captures its root
// on mount, so the dialog subtree must mount only when there is an
// image to show (a viewer mounted empty, then filled, would otherwise
// never trap focus).
export default function ImageViewer(props) {
    const images = props && Array.isArray(props.images) ? props.images : [];
    if (!images.some((src) => typeof src === "string" && src.trim())) return null;
    return <ImageViewerDialog {...props} />;
}

function ImageViewerDialog({ images = [], initialIndex = 0, onClose, alt = "" }) {
    // Malformed-prop guards: a non-array images (string/object from a bad
    // API payload) crashed on the thumbnail map, object/blank entries
    // rendered src="[object Object]"/broken thumbs, a fractional
    // initialIndex made the current src undefined with a fractional
    // counter, an object alt printed "[object Object]", and a
    // non-function onClose threw on Escape. Healthy string arrays pass
    // through unchanged (duplicates kept, order kept).
    const safeImages = Array.isArray(images)
        ? images.filter((src) => typeof src === "string" && src.trim())
        : [];
    const safeAlt = typeof alt === "string" ? alt.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").slice(0, 200) : "";
    const safeOnClose = typeof onClose === "function" ? onClose : undefined;
    const [idx, setIdx] = useState(initialIndex);
    const [zoom, setZoom] = useState(1);
    const [offset, setOffset] = useState({ x: 0, y: 0 });
    const dragRef = useRef({ active: false, sx: 0, sy: 0, ox: 0, oy: 0 });
    const swipeRef = useRef({ sx: 0, sy: 0, time: 0, started: false });
    const pinchRef = useRef({ dist: 0, startZoom: 1 });
    const lastTapRef = useRef(0);
    const dialogRef = useFocusTrap();
    const { isRTL } = useI18n();

    const next = () => { if (safeImages.length) setIdx((i) => (Math.floor(finiteOr0(i)) + 1) % safeImages.length); };
    const prev = () => { if (safeImages.length) setIdx((i) => (Math.floor(finiteOr0(i)) - 1 + safeImages.length) % safeImages.length); };
    // Clamp for render: initialIndex may be out of range / NaN, or images may
    // shrink while open — images[idx] would be undefined and counter wrong.
    const safeIdx = safeImages.length ? Math.min(Math.max(Math.floor(finiteOr0(idx)), 0), safeImages.length - 1) : 0;
    const safeZoom = clampZoom(zoom);
    // Bound pan so a long drag cannot lose the image entirely off-screen.
    const panLimit = 1200 * Math.max(0, safeZoom - 1);
    const safeOffset = {
        x: Math.min(Math.max(finiteOr0(offset?.x), -panLimit), panLimit),
        y: Math.min(Math.max(finiteOr0(offset?.y), -panLimit), panLimit),
    };

    useEffect(() => {
        const onKey = (e) => {
            if (e.key === "Escape") safeOnClose?.();
            // Forward is left in RTL, right in LTR (defect-hunt
            // 2026-12-31: LTR users got reversed arrow keys).
            if (e.key === "ArrowLeft") { if (isRTL) next(); else prev(); }
            if (e.key === "ArrowRight") { if (isRTL) prev(); else next(); }
            if (e.key === "+" || e.key === "=") setZoom((z) => clampZoom(clampZoom(z) + 0.5));
            if (e.key === "-") setZoom((z) => clampZoom(clampZoom(z) - 0.5));
        };
        window.addEventListener("keydown", onKey);
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = prevOverflow; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [safeImages.length, safeOnClose, isRTL]);

    useEffect(() => { setZoom(1); setOffset({ x: 0, y: 0 }); }, [idx]);

    const onWheel = (e) => {
        e.preventDefault();
        if (!Number.isFinite(e.deltaY)) return;
        const delta = e.deltaY > 0 ? -0.2 : 0.2;
        setZoom((z) => clampZoom(clampZoom(z) + delta));
    };

    // ----- Mouse drag (when zoomed) -----
    const onMouseDown = (e) => {
        if (safeZoom > 1) {
            dragRef.current = { active: true, sx: e.clientX, sy: e.clientY, ox: offset.x, oy: offset.y };
        }
    };
    const onMouseMove = (e) => {
        if (dragRef.current.active) {
            if (Number.isFinite(e.clientX) && Number.isFinite(e.clientY))
                setOffset({ x: dragRef.current.ox + (e.clientX - dragRef.current.sx), y: dragRef.current.oy + (e.clientY - dragRef.current.sy) });
        }
    };
    const onMouseUp = () => { dragRef.current.active = false; };

    // ----- Touch swipe + pinch + double-tap zoom -----
    const onTouchStart = (e) => {
        // Pinch zoom: 2 fingers
        if (e.touches.length === 2) {
            const dx = e.touches[0].clientX - e.touches[1].clientX;
            const dy = e.touches[0].clientY - e.touches[1].clientY;
            pinchRef.current = { dist: Math.hypot(dx, dy), startZoom: zoom };
            swipeRef.current.started = false;
            return;
        }
        const t = e.touches[0];
        // Double-tap detection
        const now = Date.now();
        if (lastTapRef.current && now - lastTapRef.current < 300) {
            setZoom((z) => (clampZoom(z) > 1 ? 1 : 2.5));
            setOffset({ x: 0, y: 0 });
            lastTapRef.current = 0;
            swipeRef.current.started = false;
            return;
        }
        lastTapRef.current = now;
        if (safeZoom > 1) {
            dragRef.current = { active: true, sx: t.clientX, sy: t.clientY, ox: offset.x, oy: offset.y };
            return;
        }
        swipeRef.current = { sx: t.clientX, sy: t.clientY, time: Date.now(), started: true };
    };
    const onTouchMove = (e) => {
        // Pinch-zoom move
        if (e.touches.length === 2 && pinchRef.current.dist) {
            const dx = e.touches[0].clientX - e.touches[1].clientX;
            const dy = e.touches[0].clientY - e.touches[1].clientY;
            const newDist = Math.hypot(dx, dy);
            const scale = newDist / pinchRef.current.dist;
            setZoom(() => clampZoom(pinchRef.current.startZoom * scale));
            return;
        }
        const t = e.touches[0];
        if (safeZoom > 1 && dragRef.current.active) {
            if (Number.isFinite(t.clientX) && Number.isFinite(t.clientY))
                setOffset({ x: dragRef.current.ox + (t.clientX - dragRef.current.sx), y: dragRef.current.oy + (t.clientY - dragRef.current.sy) });
        }
    };
    const onTouchEnd = (e) => {
        dragRef.current.active = false;
        pinchRef.current = { dist: 0, startZoom: 1 };
        if (safeZoom > 1) return;
        if (!swipeRef.current.started) return;
        const t = e.changedTouches[0];
        const dx = t.clientX - swipeRef.current.sx;
        const dy = Math.abs(t.clientY - swipeRef.current.sy);
        const dt = Date.now() - swipeRef.current.time;
        swipeRef.current.started = false;
        // Horizontal swipe with min distance and not too vertical, fast enough
        if (Math.abs(dx) > 50 && dy < 80 && dt < 800) {
            // Right swipe in RTL = previous; Left swipe = next
            // For both LTR/RTL we use natural: dx>0 means swipe right -> previous image
            if (dx > 0) prev();
            else next();
        }
    };

    if (!safeImages.length) return null;
    const showNav = safeImages.length > 1;

    return (
        <div ref={dialogRef} className="fixed inset-0 z-[100] bg-[var(--media-overlay)] flex items-center justify-center" data-testid="image-viewer-overlay" role="dialog" aria-modal="true" aria-label={tr("عارض الصور")}>
            <button type="button" data-testid="iv-close" onClick={safeOnClose} aria-label={tr("إغلاق")} className="absolute top-3 end-3 w-14 h-14 rounded-full bg-[var(--danger)]/95 hover:bg-[var(--danger)] shadow-2xl text-[var(--on-danger)] flex items-center justify-center z-[110] border-2 border-[var(--border-strong)]"><X className="w-7 h-7" /></button>

            <div className="absolute top-5 start-4 bg-[var(--media-overlay)] backdrop-blur text-[var(--on-media)] rounded-full px-4 py-1.5 text-sm font-bold font-arabic-body shadow-lg z-[105]">
                {safeIdx + 1} / {safeImages.length}
            </div>

            <div className="absolute bottom-5 left-1/2 -translate-x-1/2 flex gap-2 items-center bg-[var(--media-overlay)] backdrop-blur rounded-full p-1.5 z-[105] shadow-lg">
                <button type="button" data-testid="iv-zoom-out" aria-label={tr("تصغير الصورة")} disabled={safeZoom <= 1} onClick={() => setZoom((z) => clampZoom(clampZoom(z) - 0.5))} className="w-12 h-12 rounded-full text-[var(--on-media)] hover:bg-[var(--media-overlay)] disabled:opacity-40 flex items-center justify-center"><ZoomOut className="w-5 h-5" /></button>
                <span className="text-[var(--on-media)] text-xs font-bold font-mono px-2 min-w-[3em] text-center">{Math.round(safeZoom * 100)}%</span>
                <button type="button" data-testid="iv-zoom-in" aria-label={tr("تكبير الصورة")} disabled={safeZoom >= MAX_ZOOM} onClick={() => setZoom((z) => clampZoom(clampZoom(z) + 0.5))} className="w-12 h-12 rounded-full text-[var(--on-media)] hover:bg-[var(--media-overlay)] disabled:opacity-40 flex items-center justify-center"><ZoomIn className="w-5 h-5" /></button>
            </div>

            {showNav && (
                <>
                    {/* Prev/next sides match the listing gallery
                        (defect-hunt 2026-12-31: they were swapped, so
                        opening the viewer flipped the controls). */}
                    <button type="button" data-testid="iv-prev" onClick={prev} aria-label={tr("السابق")} className="absolute start-3 top-1/2 -translate-y-1/2 w-12 h-12 rounded-full bg-[var(--media-overlay)] hover:bg-[var(--media-overlay)] active:bg-[var(--media-overlay)] backdrop-blur text-[var(--on-media)] flex items-center justify-center shadow-lg z-[105] mt-7"><ChevronRight className="w-6 h-6 rtl:rotate-0 ltr:rotate-180" /></button>
                    <button type="button" data-testid="iv-next" onClick={next} aria-label={tr("التالي")} className="absolute end-3 top-1/2 -translate-y-1/2 w-12 h-12 rounded-full bg-[var(--media-overlay)] hover:bg-[var(--media-overlay)] active:bg-[var(--media-overlay)] backdrop-blur text-[var(--on-media)] flex items-center justify-center shadow-lg z-[105] mt-7"><ChevronLeft className="w-6 h-6 rtl:rotate-0 ltr:rotate-180" /></button>
                </>
            )}

            {/* Thumbnail strip at bottom */}
            {showNav && (
                <div className="absolute bottom-20 left-1/2 -translate-x-1/2 flex gap-1.5 max-w-[92vw] overflow-x-auto px-2 py-1 z-[105]">
                    {safeImages.map((src, i) => (
                        <button type="button"
                            key={i}
                            data-testid={`iv-thumb-${i}`}
                            onClick={() => setIdx(i)}
                            aria-label={safeAlt ? `${safeAlt} ${i + 1}` : `${tr("صورة")} ${i + 1}`}
                            className={`shrink-0 w-12 h-12 rounded-lg overflow-hidden border-2 transition-all ${i === safeIdx ? "border-[var(--primary)] scale-110" : "border-[var(--border-strong)] opacity-60 hover:opacity-100"}`}
                        >
                            <img src={src} alt="" loading="lazy" decoding="async" width={48} height={48} className="w-full h-full object-cover" />
                        </button>
                    ))}
                </div>
            )}

            {/* Pan/zoom surface: keyboard alternative is the zoom and
                prev/next buttons above; the img keeps its own alt. */}
            <div role="presentation"
                className="w-full h-full flex items-center justify-center overflow-hidden touch-pan-y"
                onWheel={onWheel}
                onMouseDown={onMouseDown}
                onMouseMove={onMouseMove}
                onMouseUp={onMouseUp}
                onMouseLeave={onMouseUp}
                onTouchStart={onTouchStart}
                onTouchMove={onTouchMove}
                onTouchEnd={onTouchEnd}
            >
                <img
                    src={safeImages[safeIdx]}
                    alt={safeAlt}
                    loading="eager"
                    decoding="async"
                    className="max-w-full max-h-full object-contain transition-transform select-none"
                    style={{ transform: `scale(${safeZoom}) translate(${safeOffset.x / safeZoom}px, ${safeOffset.y / safeZoom}px)`, cursor: safeZoom > 1 ? "grab" : "default" }}
                    draggable={false}
                />
            </div>
        </div>
    );
}
