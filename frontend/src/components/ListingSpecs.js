import { tr } from "@/contexts/I18nContext";
import {
    buildSpecRows, buildSpecSections, groupTitleKey,
} from "@/lib/listingDetailFacts";

/**
 * Listing spec sections (Phase 1 slice 1H, grouped per-type templates).
 * Row building lives in lib/listingDetailFacts (pure, shared with the
 * quick-facts strip); this renderer is lazy-loaded by the detail page
 * below the description. Re-exported for existing importers.
 */
export { buildSpecRows };

export default function ListingSpecs({ category, subcategory, customFields, lang, title, countryCode }) {
    const rows = buildSpecRows(category, subcategory, customFields, lang);
    if (!rows.length) return null;
    // Grouped per-type sections (identity -> specs -> condition ->
    // commerce -> logistics -> compliance); empty groups never render.
    // A single group needs no sub-heading beyond the section title.
    const sections = buildSpecSections(rows);
    const categoryKey = category?.key;
    return (
        <div className="bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--border)]" data-testid="listing-specs">
            <h2 className="font-arabic font-bold text-lg text-[var(--text)] mb-3">{title}</h2>
            {sections.map((section) => (
                <div key={section.key} data-testid={`spec-section-${section.key}`} className="mb-4 last:mb-0">
                    {sections.length > 1 && (
                        <h3 className="font-arabic font-bold text-sm text-[var(--text-muted)] mb-2">
                            {tr(groupTitleKey(categoryKey, section.key, countryCode))}
                        </h3>
                    )}
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 font-arabic-body">
                        {section.rows.map((row) => (
                            <div key={row.key} className="bg-[var(--surface-elevated)] rounded-xl p-3 border border-[var(--border)]">
                                <div className="text-xs text-[var(--text-muted)] mb-1">{row.label}</div>
                                <div className="text-sm font-bold text-[var(--text)]">{row.value}</div>
                            </div>
                        ))}
                    </div>
                </div>
            ))}
        </div>
    );
}
