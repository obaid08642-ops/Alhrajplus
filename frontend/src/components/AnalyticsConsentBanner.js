import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { getAnalyticsConsent, setAnalyticsConsent } from "@/lib/analytics";
import { tr } from "@/contexts/I18nContext";

// S25 U-068: shown once until the visitor chooses. Analytics stays
// fully off (no ids, no events) while this banner is undecided or
// denied; see lib/analytics.js consent gate.
export default function AnalyticsConsentBanner() {
    const [choice, setChoice] = useState(() => getAnalyticsConsent());
    useEffect(() => {
        const onChange = () => setChoice(getAnalyticsConsent());
        window.addEventListener("hp-analytics-consent", onChange);
        return () => window.removeEventListener("hp-analytics-consent", onChange);
    }, []);
    if (choice !== null) return null;
    const choose = (granted) => {
        setAnalyticsConsent(granted);
        setChoice(granted ? "granted" : "denied");
    };
    return (
        <div
            role="region"
            aria-label={tr("موافقة التحليلات")}
            data-testid="analytics-consent-banner"
            className="fixed bottom-[calc(124px+env(safe-area-inset-bottom))] lg:bottom-4 inset-x-3 sm:inset-x-auto sm:end-4 z-50 max-w-md rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-xl"
        >
            <p className="text-sm font-arabic-body text-[var(--text)]">
                {tr("نستخدم تحليلات (داخلية، وPostHog وGoogle Analytics إن فُعّلا) لفهم استخدام المنصة وتحسينها، دون تسجيل جلسات ودون مشاركة إعلانية. لا يُحمَّل أي تتبع قبل موافقتك.")}{" "}
                <Link to="/privacy" className="font-bold text-[var(--primary-text)] underline">
                    {tr("سياسة الخصوصية")}
                </Link>
            </p>
            <div className="mt-3 flex gap-2">
                <button
                    type="button"
                    data-testid="analytics-consent-grant"
                    onClick={() => choose(true)}
                    className="min-h-[48px] flex-1 rounded-full bg-[var(--primary)] px-4 py-2 text-sm font-bold text-[var(--primary-fg)]"
                >
                    {tr("أوافق")}
                </button>
                <button
                    type="button"
                    data-testid="analytics-consent-deny"
                    onClick={() => choose(false)}
                    className="min-h-[48px] flex-1 rounded-full border border-[var(--border)] px-4 py-2 text-sm font-bold text-[var(--text)]"
                >
                    {tr("أرفض")}
                </button>
            </div>
        </div>
    );
}
