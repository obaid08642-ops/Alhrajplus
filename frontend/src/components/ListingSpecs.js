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

const CONTROL_OR_BIDI = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const safeDisplay = (v, cap) => {
    if (typeof v !== "string" && !(typeof v === "number" && Number.isFinite(v))) return "";
    return String(v).replace(CONTROL_OR_BIDI, " ").replace(/\s+/g, " ").trim().slice(0, cap).trim();
};

export default function ListingSpecs({ category, subcategory, customFields, lang, title, countryCode }) {
    const rows = buildSpecRows(category, subcategory, customFields, lang);
    if (!rows.length) return null;
    // Grouped per-type sections (identity -> specs -> condition ->
    // commerce -> logistics -> compliance); empty groups never render.
    // A single group needs no sub-heading beyond the section title.
    const sections = buildSpecSections(rows);
    const categoryKey = category && typeof category === "object" ? category.key : undefined;
    const safeTitle = safeDisplay(title, 200);
    return (
        <div className="bg-[var(--surface)] rounded-[20px] p-4 sm:p-6 border border-[var(--border)]" data-testid="listing-specs">
            {safeTitle ? <h2 className="font-heading font-bold text-[19px] text-[var(--text)] mb-3 break-words">{safeTitle}</h2> : null}
            {sections.map((section) => (
                <div key={section.key} data-testid={`spec-section-${section.key}`} className="mb-4 last:mb-0">
                    {sections.length > 1 && (
                        <h3 className="font-arabic font-bold text-sm text-[var(--text-muted)] mb-2">
                            {tr(groupTitleKey(categoryKey, section.key, countryCode))}
                        </h3>
                    )}
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 font-arabic-body">
                        {section.rows.map((row) => (
                            <div key={row.key} className="bg-[var(--surface-sunken)] rounded-[20px] p-3 border border-[var(--border)]">
                                <div className="text-xs text-[var(--text-muted)] mb-1 break-words">{safeDisplay(row.label, 120)}</div>
                                <div className="text-sm font-bold text-[var(--text)] break-words">{safeDisplay(row.value, 500)}</div>
                            </div>
                        ))}
                    </div>
                </div>
            ))}
        </div>
    );
}
