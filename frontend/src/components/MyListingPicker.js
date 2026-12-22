import { useEffect, useState } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { rowsOfMine } from "@/lib/myListingPicker";

// Picker for the seller's own listings — replaces manual listing_id
// entry in the seller-tool hubs. Manual entry stays available for
// tools that also accept another seller's listing.
export default function MyListingPicker({ value, onChange, countryCode }) {
    const [mine, setMine] = useState([]);
    // Only a real ISO-style code may reach the query string; an
    // object/array prop would serialise as "[object Object]".
    const cleanCountry = typeof countryCode === "string"
        && /^[A-Za-z]{2}$/.test(countryCode.trim())
        ? countryCode.trim() : "";
    // A <select> value is a string; a malformed object/array value
    // prop must select the placeholder, not "[object Object]".
    const cleanValue = typeof value === "string" ? value
        : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
    useEffect(() => {
        let alive = true;
        api.get("/listings/me/mine", {
            params: cleanCountry ? { country_code: cleanCountry } : {},
        }).then(({ data }) => { if (alive) setMine(rowsOfMine(data)); })
            .catch(() => { if (alive) setMine([]); });
        return () => { alive = false; };
    }, [cleanCountry]);
    if (!mine.length) return null;
    return (
        <select aria-label={tr("اختر من إعلاناتك")}
            data-testid="my-listing-picker" value={cleanValue}
            onChange={(e) => { if (typeof onChange === "function") onChange(e.target.value); }}
            className="px-3 py-2 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] text-sm text-[var(--text)] w-full min-h-11">
            <option value="">{tr("اختر من إعلاناتك")}</option>
            {mine.map((l) => (
                <option key={l.id} value={l.id}>
                    {l.title || l.id}{l.status ? ` · ${l.status}` : ""}
                </option>
            ))}
        </select>
    );
}
