export function rowsOfMine(payload) {
    const rows = Array.isArray(payload) ? payload
        : Array.isArray(payload?.items) ? payload.items : [];
    return rows
        .map((r) => (r && typeof r === "object" ? r.listing || r : r))
        .filter((r) => r?.id);
}
