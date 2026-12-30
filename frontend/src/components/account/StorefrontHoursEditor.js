import { tr } from "@/contexts/I18nContext";
import { STORE_DAYS } from "@/lib/storeHours";

// U-005 unified per-day store hours editor (web). State shape and
// serialization live in lib/storeHours.js — the same schema the
// Workers/backend validators enforce and mobile edits.
const field = "bg-[var(--surface-elevated)] rounded-xl border border-[var(--border)] px-2 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--focus-ring)] min-h-12";
const ghost = "rounded-full px-3 py-1.5 text-xs font-arabic font-bold border border-[var(--border)] text-[var(--text-muted)] disabled:opacity-50 min-h-12 inline-flex items-center justify-center";

export default function StorefrontHoursEditor({ value, onChange }) {
    const days = value && value.days ? value.days : {};
    const setDay = (key, patch) => {
        const current = days[key] || {
            configured: false, closed: false, open: "09:00", close: "22:00",
        };
        onChange({
            ...value,
            days: { ...days, [key]: { ...current, ...patch, configured: true } },
        });
    };
    const copyToAll = (key) => {
        const src = days[key];
        if (!src) return;
        const next = {};
        for (const { key: k } of STORE_DAYS) {
            next[k] = { ...src, configured: true };
        }
        onChange({ ...value, days: next });
    };
    return (
        <fieldset data-testid="storefront-hours-editor" className="space-y-2">
            <legend className="text-xs font-arabic font-bold text-[var(--text)]">
                {tr("ساعات العمل")}
            </legend>
            {STORE_DAYS.map(({ key, label }) => {
                const day = days[key] || {
                    configured: false, closed: false,
                    open: "09:00", close: "22:00",
                };
                const closed = day.configured && day.closed;
                return (
                    <div key={key} data-testid={`storefront-day-${key}`}
                        className="flex flex-wrap items-center gap-2">
                        <span className="w-20 text-sm font-arabic text-[var(--text)]">
                            {tr(label)}
                        </span>
                        <label className="flex items-center gap-1 text-xs font-arabic-body text-[var(--text-muted)] min-h-12">
                            <input type="checkbox" checked={Boolean(closed)}
                                data-testid={`storefront-day-${key}-closed`}
                                onChange={(e) => setDay(key, { closed: e.target.checked })}
                                className="w-5 h-5 accent-[var(--primary)]" />
                            {tr("مغلق")}
                        </label>
                        <input type="time" dir="ltr" disabled={Boolean(closed)}
                            aria-label={`${tr(label)} ${tr("من")}`}
                            data-testid={`storefront-day-${key}-open`}
                            value={day.open || "09:00"}
                            onChange={(e) => setDay(key, { open: e.target.value, closed: false })}
                            className={`${field} disabled:opacity-40`} />
                        <span className="text-xs text-[var(--text-muted)]">{tr("إلى")}</span>
                        <input type="time" dir="ltr" disabled={Boolean(closed)}
                            aria-label={`${tr(label)} ${tr("إلى")}`}
                            data-testid={`storefront-day-${key}-close`}
                            value={day.close || "22:00"}
                            onChange={(e) => setDay(key, { close: e.target.value, closed: false })}
                            className={`${field} disabled:opacity-40`} />
                        <button type="button" className={ghost}
                            data-testid={`storefront-day-${key}-copy`}
                            onClick={() => copyToAll(key)}>
                            {tr("نسخ إلى كل الأيام")}
                        </button>
                    </div>
                );
            })}
            <input aria-label={tr("ملاحظة ساعات العمل")}
                placeholder={tr("ملاحظة ساعات العمل")}
                data-testid="storefront-hours-note"
                value={value?.note || ""} maxLength={200}
                onChange={(e) => onChange({ ...value, note: e.target.value.slice(0, 200) })}
                className={`${field} w-full`} />
        </fieldset>
    );
}
