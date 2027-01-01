import { useEffect, useRef, useState } from "react";
import { tr } from "@/contexts/I18nContext";
import { cropRect } from "@/lib/storeHours";
import useFocusTrap from "@/hooks/useFocusTrap";

// U-005 store logo/cover cropper (web): pick -> frame (drag to pan,
// slider to zoom) -> canvas re-encode at the spec size (EXIF-free)
// -> caller uploads via the signed flow (scope "store"). The preview
// uses the exact cropRect math the export uses, so what the seller
// frames is what gets stored.
const btn = "bg-[var(--primary)] text-[var(--primary-fg)] rounded-full px-4 py-2 text-xs font-arabic font-bold disabled:opacity-50 min-h-12 inline-flex items-center justify-center";
const ghost = "rounded-full px-3 py-1.5 text-xs font-arabic font-bold border border-[var(--border)] text-[var(--text-muted)] disabled:opacity-50 min-h-12 inline-flex items-center justify-center";

export default function StoreImageCropper({ file, spec, title, onCancel, onDone }) {
    const [src, setSrc] = useState("");
    const [natural, setNatural] = useState(null);
    const [zoom, setZoom] = useState(1);
    const [pan, setPan] = useState({ x: 0.5, y: 0.5 });
    const [busy, setBusy] = useState(false);
    const dragRef = useRef(null);
    const boxRef = useRef(null);
    const trapRef = useFocusTrap(
        typeof onCancel === "function" ? onCancel : undefined,
        Boolean(file && spec));

    useEffect(() => {
        if (!file) return undefined;
        const url = URL.createObjectURL(file);
        setSrc(url);
        setNatural(null);
        setZoom(1);
        setPan({ x: 0.5, y: 0.5 });
        return () => URL.revokeObjectURL(url);
    }, [file]);

    if (!file || !spec) return null;
    const rect = natural
        ? cropRect(natural.w, natural.h, spec.aspect, zoom, pan.x, pan.y)
        : null;

    const onPointerDown = (e) => {
        dragRef.current = { x: e.clientX, y: e.clientY, pan };
        e.currentTarget.setPointerCapture?.(e.pointerId);
    };
    const onPointerMove = (e) => {
        const drag = dragRef.current;
        const box = boxRef.current;
        if (!drag || !box || !rect || !natural) return;
        const bounds = box.getBoundingClientRect();
        if (!bounds.width || !bounds.height) return;
        // Dragging the image right moves the focal point left.
        const dx = ((e.clientX - drag.x) / bounds.width) * (rect.sw / natural.w);
        const dy = ((e.clientY - drag.y) / bounds.height) * (rect.sh / natural.h);
        setPan({
            x: Math.min(1, Math.max(0, drag.pan.x - dx)),
            y: Math.min(1, Math.max(0, drag.pan.y - dy)),
        });
    };
    const endDrag = () => { dragRef.current = null; };

    const apply = async () => {
        if (!rect || !src || busy) return;
        setBusy(true);
        try {
            const img = new Image();
            await new Promise((resolve, reject) => {
                img.onload = resolve;
                img.onerror = reject;
                img.src = src;
            });
            const canvas = document.createElement("canvas");
            canvas.width = spec.outWidth;
            canvas.height = spec.outHeight;
            const ctx = canvas.getContext("2d");
            ctx.drawImage(img, rect.sx, rect.sy, rect.sw, rect.sh,
                0, 0, spec.outWidth, spec.outHeight);
            const blob = await new Promise((resolve) =>
                canvas.toBlob(resolve, "image/jpeg", 0.9));
            if (!blob) throw new Error("crop_failed");
            onDone(new File([blob], "store-image.jpg",
                { type: "image/jpeg" }), spec);
        } catch (_) {
            onDone(null, spec);
        } finally { setBusy(false); }
    };

    return (
        <div ref={trapRef} role="dialog" aria-modal="true" aria-label={title}
            data-testid="store-image-cropper"
            className="fixed inset-0 z-[80] flex items-center justify-center bg-[var(--overlay)] p-4">
            <div className="w-full max-w-lg rounded-[20px] bg-[var(--surface)] border border-[var(--border)] p-5 space-y-4">
                <h3 className="font-arabic font-black text-base text-[var(--text)]">
                    {title}
                </h3>
                <div ref={boxRef} data-testid="store-crop-box"
                    className="relative w-full overflow-hidden rounded-2xl bg-[var(--surface-elevated)] touch-none cursor-move select-none"
                    style={{ aspectRatio: String(spec.aspect) }}
                    onPointerDown={onPointerDown}
                    onPointerMove={onPointerMove}
                    onPointerUp={endDrag} onPointerCancel={endDrag}>
                    {src && (
                        <img src={src} alt="" draggable={false}
                            onLoad={(e) => setNatural({
                                w: e.currentTarget.naturalWidth,
                                h: e.currentTarget.naturalHeight,
                            })}
                            className="absolute max-w-none pointer-events-none"
                            style={rect && natural ? {
                                width: `${(natural.w / rect.sw) * 100}%`,
                                height: `${(natural.h / rect.sh) * 100}%`,
                                left: `${-(rect.sx / rect.sw) * 100}%`,
                                top: `${-(rect.sy / rect.sh) * 100}%`,
                            } : { inset: 0, width: "100%", height: "100%", objectFit: "cover" }} />
                    )}
                </div>
                <p className="text-xs text-[var(--text-muted)] font-arabic-body">
                    {tr("اسحب لتحريك الصورة")}
                </p>
                <label className="flex items-center gap-3 text-xs font-arabic text-[var(--text)]">
                    {tr("تكبير")}
                    <input type="range" min="1" max="3" step="0.05" value={zoom}
                        data-testid="store-crop-zoom"
                        aria-label={tr("تكبير")}
                        onChange={(e) => setZoom(Number(e.target.value) || 1)}
                        className="flex-1 accent-[var(--primary)] min-h-12" />
                </label>
                <div className="flex gap-2">
                    <button type="button" className={btn} disabled={!rect || busy}
                        data-testid="store-crop-apply" onClick={apply}>
                        {busy ? tr("جاري التحميل...") : tr("تطبيق القص")}
                    </button>
                    <button type="button" className={ghost} disabled={busy}
                        data-testid="store-crop-cancel" onClick={onCancel}>
                        {tr("إلغاء")}
                    </button>
                </div>
            </div>
        </div>
    );
}
