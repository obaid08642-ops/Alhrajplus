import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Icon } from "../../components/ui";
import api from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { tr, useI18n } from "@/contexts/I18nContext";

// S32b (U-083): category meetup/inspection checklist + suggested
// public meeting-point types. Suggested types only — not verified
// places, and no protection is claimed (disclaimer from server).
export default function MeetupChecklist({ listing }) {
    const { user } = useAuth();
    const { lang } = useI18n();
    const [data, setData] = useState(null);
    const [checked, setChecked] = useState({});
    const listingId = listing?.id;
    const cc = listing?.country_code;

    useEffect(() => {
        if (!user || !listingId) return undefined;
        let active = true;
        api.get(`/listings/${encodeURIComponent(listingId)}/meetup-checklist`,
            { params: cc ? { country_code: cc } : {} })
            .then(({ data: d }) => { if (active) setData(d); })
            .catch(() => { if (active) setData(null); });
        return () => { active = false; };
    }, [user, listingId, cc]);

    if (!user || !data) return null;
    const items = data.checklist?.items || [];
    const points = data.meeting_points?.points || [];
    const disclaimer = lang === "ar"
        ? data.meeting_points?.disclaimer_ar
        : data.meeting_points?.disclaimer_en;
    return (
        <section data-testid="meetup-checklist"
            className="mt-4 bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-4">
            <h3 className="font-arabic font-black text-[var(--text)] flex items-center gap-1.5">
                <Icon name="shield" className="w-4 h-4 text-[var(--primary-text)]" />
                {tr("قائمة فحص عند اللقاء والمعاينة")}
            </h3>
            <ul className="mt-2 space-y-1">
                {items.map((item) => (
                    <li key={item.key}>
                        <label className="flex gap-2 text-sm font-arabic-body text-[var(--text)] min-h-12 items-center">
                            <input type="checkbox" className="w-5 h-5 shrink-0"
                                checked={Boolean(checked[item.key])}
                                onChange={(e) => setChecked(
                                    { ...checked, [item.key]: e.target.checked })} />
                            {lang === "ar" ? item.label_ar : item.label_en}
                        </label>
                    </li>
                ))}
            </ul>
            <h4 className="font-arabic font-black text-[var(--text)] mt-3">
                {tr("أنواع أماكن لقاء عامة مقترحة")}
            </h4>
            <ul className="mt-1 space-y-1">
                {points.map((p) => (
                    <li key={p.code} className="text-sm font-arabic-body text-[var(--text)]">
                        <span className="font-bold">{lang === "ar" ? p.label_ar : p.label_en}</span>
                        {" — "}{lang === "ar" ? p.tip_ar : p.tip_en}
                    </li>
                ))}
            </ul>
            {disclaimer && (
                <p data-testid="meeting-disclaimer" role="note"
                    className="mt-3 text-xs leading-5 font-arabic-body font-bold text-[var(--warning)]">
                    {disclaimer}
                </p>
            )}
            <Link to="/safety" className="inline-block mt-2 text-xs font-arabic font-bold text-[var(--primary-text)] underline underline-offset-2">
                {tr("مركز السلامة")}
            </Link>
        </section>
    );
}
