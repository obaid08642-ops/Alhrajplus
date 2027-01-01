import { useEffect, useState } from "react";
import { X, RotateCw, Box } from "lucide-react";
import { tr } from "@/contexts/I18nContext";
import useFocusTrap from "@/hooks/useFocusTrap";

// src/onClose come from listing payloads and callers; a malformed value
// must not break the modal: an object src rendered src="[object Object]"
// and spun forever, and a non-function onClose threw on the close tap.
// Only a non-blank string src mounts the viewer (anything else shows the
// existing load-failed copy), and close is a no-op unless it is callable.
const safeSrc = (v) => {
    if (typeof v !== "string") return "";
    const url = v.trim();
    if (!url || url.length > 2048 || /[\u0000-\u0020\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\\]/.test(url)) return "";
    if (url.startsWith("/") && !url.startsWith("//")) return url;
    try {
        const parsed = new URL(url);
        return (parsed.protocol === "http:" || parsed.protocol === "https:") && !parsed.username && !parsed.password ? url : "";
    } catch { return ""; }
};
const safeOnClose = (v) => (typeof v === "function" ? v : () => {});

export default function Model3DViewer({ src, onClose }) {
    const modelSrc = safeSrc(src);
    const close = safeOnClose(onClose);
    const trapRef = useFocusTrap(close);
    const [ready, setReady] = useState(false);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        let mounted = true;
        import("@google/model-viewer").then(() => mounted && setReady(true)).catch(() => mounted && setFailed(true));
        return () => { mounted = false; };
    }, []);
    // A new model gets a fresh verdict: without this, one failed file
    // kept the error copy (or a stale ready state) for the next listing.
    useEffect(() => { setFailed(false); }, [modelSrc]);
    useEffect(() => {
        const onKey = (e) => { if (e.key === "Escape") close(); };
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        window.addEventListener("keydown", onKey);
        return () => {
            window.removeEventListener("keydown", onKey);
            document.body.style.overflow = prevOverflow;
        };
    }, [close]);
    const showViewer = ready && !failed && modelSrc;
    return <div ref={trapRef} role="dialog" aria-modal="true" aria-label={tr("عارض النموذج ثلاثي الأبعاد")} className="fixed inset-0 z-[110] bg-[var(--media-overlay)] flex items-center justify-center p-3" data-testid="model-3d-modal">
        <button type="button" onClick={close} className="absolute top-4 end-4 w-12 h-12 min-w-[48px] min-h-[48px] rounded-full bg-[var(--media-overlay)] text-[var(--on-media)] flex items-center justify-center z-10" aria-label={tr("إغلاق")}><X className="w-5 h-5" aria-hidden="true" /></button>
        {!showViewer ? <div className="text-center text-[var(--on-media)] font-arabic space-y-3"><Box className="w-10 h-10 mx-auto text-[var(--primary-text)]" aria-hidden="true" />{failed || !modelSrc ? <p>{tr("تعذر تحميل عارض 3D لهذا الملف")}</p> : <p>{tr("جاري تحميل العارض...")}</p>}</div> : <div className="w-full max-w-5xl h-[80vh] rounded-3xl overflow-hidden bg-[var(--primary)]   border border-[var(--border-strong)]"><model-viewer src={modelSrc} alt={tr("نموذج ثلاثي الأبعاد للإعلان")} camera-controls auto-rotate shadow-intensity="1" exposure="1" style={{ width: "100%", height: "100%" }} onError={() => setFailed(true)}><div slot="progress-bar" className="h-1 bg-[var(--primary)]" /></model-viewer></div>}
        <div className="absolute bottom-5 left-1/2 -translate-x-1/2 text-[var(--on-media)] text-xs font-arabic-body bg-[var(--media-overlay)] backdrop-blur px-4 py-2 rounded-full flex items-center gap-2"><RotateCw className="w-4 h-4" aria-hidden="true" />{tr("اسحب للتدوير، واستخدم إصبعين للتكبير")}</div>
    </div>;
}
