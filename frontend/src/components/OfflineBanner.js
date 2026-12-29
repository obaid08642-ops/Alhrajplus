import { useEffect, useState } from "react";
import { WifiOff } from "lucide-react";
import { tr } from "@/contexts/I18nContext";

// Web twin of mobile/src/components/OfflineBanner.js: shows only on a
// known offline state (navigator.onLine === false, or an `offline`
// event) and hides again on `online`. Until now the web app gave no
// global offline signal at all — a lost connection looked like empty
// results / server errors everywhere except the chat outbox.
export default function OfflineBanner() {
    const [offline, setOffline] = useState(
        () => typeof navigator !== "undefined" && navigator.onLine === false
    );
    useEffect(() => {
        if (typeof window === "undefined") return undefined;
        const goOffline = () => setOffline(true);
        const goOnline = () => setOffline(false);
        window.addEventListener("offline", goOffline);
        window.addEventListener("online", goOnline);
        // Re-sync once on mount: the connection may have dropped
        // between first render and listener registration.
        if (typeof navigator !== "undefined") setOffline(navigator.onLine === false);
        return () => {
            window.removeEventListener("offline", goOffline);
            window.removeEventListener("online", goOnline);
        };
    }, []);
    if (!offline) return null;
    const label = tr("لا يوجد اتصال بالإنترنت — ستُستأنف المزامنة عند عودة الاتصال");
    return (
        <div data-testid="offline-banner" role="alert" aria-label={label}
            className="flex items-center gap-2 bg-amber-700 px-4 py-2.5 text-white">
            <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
            <p className="flex-1 text-xs font-bold font-arabic-body">{label}</p>
        </div>
    );
}
